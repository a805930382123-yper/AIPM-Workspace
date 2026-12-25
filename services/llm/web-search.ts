import { lookup } from 'node:dns/promises';
import http, { type IncomingHttpHeaders } from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';
import type { Readable } from 'node:stream';
import { JSDOM } from 'jsdom';
import { assertNoKnownSecret } from './provider.ts';

export type ExternalCitation = {
  id: string;
  url: string;
  title: string;
  snippet: string;
  retrievedAt: string;
  domain: string;
};
export type ExternalSearchTrace = {
  query: string;
  sanitizedQuery: string;
  status: 'completed' | 'partial' | 'failed' | 'unavailable' | 'skipped';
  retrievedAt: string;
  sources: Array<{ url: string; title: string; status: 'completed' | 'failed'; error?: string; fetchedAt?: string }>;
  disclosure?: string;
};
type Address = { address: string; family: number };
type Transport = (
  url: URL,
  address: Address,
  signal: AbortSignal,
  accept: string,
) => Promise<{ status: number; headers: IncomingHttpHeaders; body: Readable }>;
export type WebSearchOptions = {
  endpoint?: string;
  resolve?: (hostname: string) => Promise<Address[]>;
  searchTransport?: Transport;
  fetchTransport?: Transport;
  /** Only permits an explicitly configured loopback origin for local fixtures. */
  allowLoopbackForTest?: boolean;
};

// Deliberately project onto public FMCG topics. Free-form names and paraphrased excerpts
// cannot reliably be identified from question text, so they are never sent to search.
const publicTopics =
  /快消(?:品)?|经销商|订货|库存|渠道|供应链|预测|零售|门店|动销|补货|指标|最佳实践|市场趋势|人工智能|\b(?:DMS|FMCG|ERP|AI|SKU|retail|inventory|forecasting|distribution|supply chain|order management|public research)\b/giu;
function publicQuery(question: string, privateTerms: readonly string[]) {
  let input = question.normalize('NFKC');
  for (const value of privateTerms) {
    if (!value) continue;
    const term = value.normalize('NFKC').replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    input = input.replace(new RegExp(term.replace(/\s+/gu, '\\s*'), 'giu'), ' ');
  }
  input = input.replace(
    /[“「『"`][^”」』"`]*[”」』"`]|[“「『"`][^\r\n]*|(?:[a-z]:[\\/]|\\\\|\/)[^\s，。；！？]+|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}|(?:客户|项目|品牌|customer|project)[ \t]*[:：#-]?[ \t]*[a-z\d_-]+/giu,
    ' ',
  );
  return [...new Set((input.match(publicTopics) ?? []).map((term) => term.toLowerCase()))]
    .join(' ')
    .split(/\s/u)
    .reduce((query, term) => (query.length + term.length < 160 ? [query, term].filter(Boolean).join(' ') : query), '');
}

// Same public-IP policy as the Raw URL reader. This reader additionally permits one
// explicit loopback origin in tests and shares a deadline across the search and all pages.
const nonPublic = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const)
  nonPublic.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
] as const)
  nonPublic.addSubnet(address, prefix, 'ipv6');
const globalIpv6 = new BlockList();
globalIpv6.addSubnet('2000::', 3, 'ipv6');
const loopback = new Set(['127.0.0.1', '::1']);
const host = (url: URL) => url.hostname.replace(/^\[|\]$|\.$/gu, '');
const directHttp = new http.Agent();
const directHttps = new https.Agent();
const requestPinned: Transport = (url, address, signal, accept) =>
  new Promise((resolve, reject) => {
    const secure = url.protocol === 'https:';
    const request = (secure ? https : http).request(
      {
        hostname: host(url),
        port: url.port || undefined,
        path: url.pathname + url.search,
        agent: secure ? directHttps : directHttp,
        signal,
        family: address.family,
        lookup: (_name, _options, callback) => callback(null, address.address, address.family),
        headers: { Host: url.host, Accept: accept, 'Accept-Encoding': 'identity' },
      },
      (body) => resolve({ status: body.statusCode ?? 0, headers: body.headers, body }),
    );
    request.on('error', reject);
    request.end();
  });

const webError = (code: string) => Object.assign(new Error(code), { code });
const errorCode = (error: unknown) => {
  const code = (error as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' && /^URL_[A-Z_]+$/u.test(code) ? code : 'URL_FETCH_FAILED';
};
function checkedUrl(value: string, testOrigin?: string, base?: URL) {
  const url = URL.parse(value, base);
  if (
    !url ||
    value.length > 2048 ||
    url.href.length > 2048 ||
    !['https:', 'http:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    (url.port && url.origin !== testOrigin)
  )
    throw webError('URL_FETCH_BLOCKED');
  url.hash = '';
  return url;
}
async function readWeb(
  initial: URL,
  transport: Transport,
  isSearch: boolean,
  options: WebSearchOptions,
  total: AbortSignal,
  testOrigin?: string,
) {
  const signal = AbortSignal.any([total, AbortSignal.timeout(8_000)]);
  const visited = new Set<string>();
  let url = initial;
  const read = async () => {
    for (let hop = 0; ; hop++) {
      signal.throwIfAborted();
      if (visited.has(url.href)) throw webError('URL_REDIRECT_LIMIT');
      visited.add(url.href);
      const name = host(url);
      const family = isIP(name);
      const addresses = family
        ? [{ address: name, family }]
        : await (options.resolve ?? ((name) => lookup(name, { all: true })))(name);
      signal.throwIfAborted();
      if (
        !addresses.length ||
        addresses.some(
          ({ address, family }) =>
            isIP(address) !== family ||
            ((url.origin !== testOrigin || !loopback.has(address)) &&
              (family === 4
                ? nonPublic.check(address, 'ipv4')
                : !globalIpv6.check(address, 'ipv6') || nonPublic.check(address, 'ipv6'))),
        )
      )
        throw webError('URL_FETCH_BLOCKED');
      const response = await transport(
        new URL(url),
        addresses[0],
        signal,
        isSearch ? 'application/json' : 'text/html, text/plain',
      );
      const cancelBody = () => response.body.destroy();
      signal.addEventListener('abort', cancelBody, { once: true });
      try {
        signal.throwIfAborted();
        if ([301, 302, 303, 307, 308].includes(response.status)) {
          if (hop === 4 || !response.headers.location) throw webError('URL_REDIRECT_LIMIT');
          url = checkedUrl(response.headers.location, testOrigin, url);
          continue;
        }
        if (response.status < 200 || response.status >= 300 || response.status === 206)
          throw webError('URL_FETCH_FAILED');
        const mime = response.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
        const encoding = response.headers['content-encoding']?.trim().toLowerCase();
        if (
          (isSearch ? mime !== 'application/json' : mime !== 'text/html' && mime !== 'text/plain') ||
          (encoding && encoding !== 'identity')
        )
          throw webError('URL_CONTENT_UNSUPPORTED');
        const cap = 512 * 1024;
        if (Number(response.headers['content-length']) > cap) throw webError('URL_RESPONSE_TOO_LARGE');
        let size = 0;
        const chunks: Buffer[] = [];
        for await (const chunk of response.body) {
          signal.throwIfAborted();
          const buffer = Buffer.from(chunk);
          size += buffer.length;
          if (size > cap) throw webError('URL_RESPONSE_TOO_LARGE');
          chunks.push(buffer);
        }
        return { url, mime, text: Buffer.concat(chunks, size).toString('utf8') };
      } finally {
        signal.removeEventListener('abort', cancelBody);
        cancelBody();
      }
    }
  };
  let abort: () => void = () => {};
  try {
    const deadline = new Promise<never>((_resolve, reject) => {
      abort = () => reject(webError('URL_FETCH_TIMEOUT'));
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
    });
    return await Promise.race([read(), deadline]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

export async function searchPublicWeb(
  question: string,
  privateTerms: readonly string[],
  secrets: readonly string[],
  options: WebSearchOptions = {},
  authorizeQuery?: (query: string) => Promise<void>,
): Promise<{ trace: ExternalSearchTrace; citations: ExternalCitation[] }> {
  const sanitizedQuery = publicQuery(question, [...privateTerms, ...secrets]);
  // Both trace fields intentionally retain only the public projection.
  const trace: ExternalSearchTrace = {
    query: sanitizedQuery,
    sanitizedQuery,
    status: 'unavailable',
    retrievedAt: new Date().toISOString(),
    sources: [],
  };
  const citations: ExternalCitation[] = [];
  const endpoint = options.endpoint ?? process.env.FMCG_WEB_SEARCH_ENDPOINT;
  if (!endpoint) trace.disclosure = '公开搜索未配置，继续使用本地知识库。';
  else if (!sanitizedQuery) {
    trace.status = 'skipped';
    trace.disclosure = '问题没有可安全发送的公开检索词，继续使用本地知识库。';
  } else {
    try {
      const total = AbortSignal.timeout(15_000);
      assertNoKnownSecret(sanitizedQuery, secrets);
      await authorizeQuery?.(sanitizedQuery);
      const configured = URL.parse(endpoint);
      const testOrigin =
        options.allowLoopbackForTest && configured && loopback.has(host(configured)) ? configured.origin : undefined;
      const searchUrl = checkedUrl(endpoint, testOrigin);
      searchUrl.searchParams.set('q', sanitizedQuery);
      const response = await readWeb(
        searchUrl,
        options.searchTransport ?? requestPinned,
        true,
        options,
        total,
        testOrigin,
      );
      const results: unknown = JSON.parse(response.text).results;
      if (!Array.isArray(results)) throw webError('URL_CONTENT_UNSUPPORTED');
      const seen = new Set<string>();
      const pages = results.slice(0, 5).map(async (result, index) => {
        let url = '';
        let title = '公开搜索结果';
        try {
          if (!result || typeof result.url !== 'string') throw webError('URL_CONTENT_UNSUPPORTED');
          assertNoKnownSecret(result.url, secrets);
          const target = checkedUrl(result.url, testOrigin);
          if (seen.has(target.href)) return;
          seen.add(target.href);
          url = target.href;
          const page = await readWeb(
            target,
            options.fetchTransport ?? requestPinned,
            false,
            options,
            total,
            testOrigin,
          );
          let snippet = page.text;
          if (page.mime === 'text/html') {
            const dom = new JSDOM(page.text);
            try {
              const doc = dom.window.document;
              doc.querySelectorAll('script,style,template,noscript').forEach((element) => element.remove());
              title = doc.title.trim().slice(0, 300) || page.url.hostname;
              snippet = doc.body.textContent ?? '';
            } finally {
              dom.window.close();
            }
          } else title = page.url.hostname;
          snippet = snippet.replace(/\s+/gu, ' ').trim().slice(0, 1800);
          if (!snippet) throw webError('URL_CONTENT_UNSUPPORTED');
          assertNoKnownSecret([title, snippet, page.url.href], secrets);
          const fetchedAt = new Date().toISOString();
          return {
            citation: {
              id: 'external-' + index,
              url: page.url.href,
              title,
              snippet,
              retrievedAt: fetchedAt,
              domain: page.url.hostname,
            },
            source: { url: page.url.href, title, status: 'completed' as const, fetchedAt },
          };
        } catch (error) {
          const code = errorCode(error);
          return {
            source: {
              url: code === 'URL_FETCH_BLOCKED' ? '' : url,
              title: '公开搜索结果',
              status: 'failed' as const,
              error: code,
            },
          };
        }
      });
      for (const page of await Promise.all(pages)) {
        if (!page) continue;
        trace.sources.push(page.source);
        if (page.citation) citations.push(page.citation);
      }
      const failed = trace.sources.some((source) => source.status === 'failed');
      trace.status = failed ? (citations.length ? 'partial' : 'failed') : 'completed';
      if (failed) trace.disclosure = '部分或全部公开网页未能安全读取，缺失结果未用于回答。';
      else if (!citations.length) trace.disclosure = '公开搜索没有返回可用网页。';
    } catch (error) {
      trace.status = 'failed';
      trace.disclosure = '公开搜索未完成，继续使用本地知识库。';
      trace.sources.push({ url: '', title: '公开搜索服务', status: 'failed', error: errorCode(error) });
    }
  }
  return { trace, citations };
}
