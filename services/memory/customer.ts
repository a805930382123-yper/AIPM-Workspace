import { explicitCustomerClues, normalizeScopeText } from '../search/knowledge-retrieval.ts';

const customerField =
  /(?:(?:客户|合作方|合作伙伴|经销商)[ \t]*(?:名称|名|编号|名单|列表)?|\b(?:customers?|clients?|partners?|distributors?)(?:[ \t]+(?:names?|ids?))?)[ \t]*[:=]|(?<![^\r\n,，;；。])[ \t]*(?:客户|合作方|合作伙伴|经销商)[ \t]*(?:名称|名|编号|名单|列表)(?=[ \t]|$)|(?:客户|合作方|合作伙伴|经销商)[ \t]*(?=["'“”‘’「」『』])/gimu;
const fieldEnd = /[\r\n,，;；。！？!?]/u;
const quotedName = /^(?:"([^"]+)"|'([^']+)'|“([^”]+)”|‘([^’]+)’|「([^」]+)」|『([^』]+)』)$/u;
const pluralField = /(?:名单|列表|\b(?:customers|clients|partners|distributors|names|ids))\s*[:=]?$/iu;
const unclearLegacyName =
  /(?:客户|经销商)[ \t]*(?:[甲乙丙丁戊己庚辛壬癸](?=\p{L})|(?:[a-z][a-z0-9_-]*|[甲乙丙丁戊己庚辛壬癸]|[0-9]+)[ \t]*(?=[([、/]|[ \t]+[a-z][a-z -]*(?:[,.!?;\r\n]|$)))|(?<![a-z0-9_-])(?:[a-z][a-z0-9_-]{0,24}|[甲乙丙丁戊己庚辛壬癸]|[0-9]+)[ \t]*(?:客户|经销商)[ \t]*(?=[([、/])/iu;
const afterFieldDetail =
  /^(?:(?:客户|合作方|合作伙伴|经销商)[ \t]*(?:名称|名|编号|名单|列表)?[ \t]*[:=]|(?:底价|净价|报价|内部信息|复盘|核对范围|备注|floor price|net price|notes?)(?=[\s\d:;,，；。！？!?]|$))/iu;

export function customerIdentity(value: string): string | undefined {
  const name = value.normalize('NFKC').trim();
  // A single value may contain spaces and a parenthesized qualifier. List punctuation,
  // unpaired parentheses and truncated or overlong values do not establish an identity.
  if (
    name.length > 60 ||
    !/^[\p{L}\p{N}][\p{L}\p{N} _.-]*(?:\([\p{L}\p{N}][\p{L}\p{N} _.-]*\)[\p{L}\p{N} _.-]*)*$/u.test(name) ||
    /(?:\.{2,}|\b(?:and|or)\b|[甲乙丙丁戊己庚辛壬癸]\s*[和与及或]\s*[甲乙丙丁戊己庚辛壬癸])/iu.test(name)
  )
    return undefined;
  return normalizeScopeText(name);
}

export function memoryCustomerClues(text: string) {
  const normalized = text.normalize('NFKC');
  const names = new Set<string>();
  let outsideFields = '';
  let end = 0;
  for (const field of normalized.matchAll(customerField)) {
    if (field.index < end) return { names, uncertain: true };
    outsideFields += normalized.slice(end, field.index) + ' ';
    const offset = field.index + field[0].length;
    const remaining = normalized.slice(offset);
    const boundary = remaining.search(fieldEnd);
    end = boundary < 0 ? normalized.length : offset + boundary;
    const value = normalized.slice(offset, end).trim();
    const quoted = value
      .match(quotedName)
      ?.slice(1)
      .find((group) => group !== undefined);
    const name = customerIdentity(quoted ?? value);
    if (
      !name ||
      pluralField.test(field[0]) ||
      (/[,，]/u.test(normalized[end] ?? '') && !afterFieldDetail.test(normalized.slice(end + 1).trimStart()))
    ) {
      return { names, uncertain: true };
    }
    names.add(name);
  }
  outsideFields += normalized.slice(end);
  if (unclearLegacyName.test(outsideFields)) return { names, uncertain: true };
  for (const label of explicitCustomerClues(outsideFields)) {
    const name = customerIdentity(label);
    if (!name) return { names, uncertain: true };
    names.add(name);
  }
  return { names, uncertain: names.size > 1 };
}
