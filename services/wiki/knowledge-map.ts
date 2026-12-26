import path from 'node:path';
import { assertRawNotMeeting } from '../meeting/source-policy.ts';
import type { RawRecord, RawStore } from '../raw/store.ts';
import { StorageError, writeJsonAtomic } from '../storage/files.ts';
import {
  businessDomains,
  defaultCategory,
  domainForCategory,
  isBusinessDomainId,
  isLegacyCategoryId,
  readWikiTaxonomy,
  scopeForCategory,
  wikiSubtopicMaxLength,
  wikiTaxonomyFile,
  wikiTaxonomyQueue,
  type BusinessDomainId,
  type LegacyCategoryId,
  type WikiPlacement,
  type WikiScopeHint,
} from './category-taxonomy.ts';
import { wikiLinkTitles } from './link-titles.ts';
import { assertWikiSourcesAllowed, knowledgeRoots } from './source-lineage.ts';
import { WikiError, type WikiRecord, type WikiStore } from './store.ts';

export type WikiMapFilters = {
  domainId?: BusinessDomainId;
  legacyCategory?: string;
  subtopic?: string;
  q?: string;
};
export type WikiMapPageRef = Pick<WikiRecord, 'id' | 'title'> & {
  domainId: BusinessDomainId;
  legacyCategory: string;
};
export type WikiMapPage = WikiMapPageRef &
  Pick<WikiRecord, 'type' | 'revision' | 'updated'> & {
    legacyCategoryLabel: string;
    domainLabel: string;
    subtopic: string | null;
    scopeHint: WikiScopeHint | null;
    sourceCount: number;
  };
export type WikiMapDomainInfo = {
  id: BusinessDomainId;
  label: string;
  description: string;
  legacyCategoryIds: readonly LegacyCategoryId[];
};
export type WikiMapSubtopic = { label: string; count: number; sourceCount: number; pageIds: string[] };
export type WikiMapDomain = WikiMapDomainInfo & {
  count: number;
  sourceCount: number;
  subtopics: WikiMapSubtopic[];
  pages: WikiMapPage[];
};
export type WikiMapLegacyCategory = {
  id: LegacyCategoryId;
  label: string;
  domainId: BusinessDomainId;
  count: number;
};
export type WikiMapSummary = {
  totalWikiCount: number;
  activeDomainCount: number;
  totalRawCount: number;
  coveredRawCount: number;
  uncoveredRawCount: number;
  unclassifiedCount: number;
  linkCount: number;
  gapSuggestionCount: number;
};
export type WikiMapOutgoingLink = {
  text: string;
  status: 'found' | 'ambiguous' | 'missing';
  targets: WikiMapPageRef[];
};
export type WikiMapBacklink = WikiMapPageRef & { linkText: string };
export type WikiMapSource = Pick<RawRecord, 'id' | 'title' | 'sourceType' | 'importedAt'>;
export type WikiMapSharedSourcePage = Pick<WikiMapPageRef, 'id' | 'title'> & {
  sharedRawIds: string[];
  sharedRawCount: number;
};
export type WikiMapEdge =
  | { kind: 'link'; sourceId: string; targetId: string; linkText: string }
  | { kind: 'shared_source'; sourceId: string; targetId: string; sharedRawIds: string[]; sharedRawCount: number };

const suggestion = {
  isSuggestion: true,
  label: '建议',
  disclaimer: '以下为基于当前资料与链接生成的知识缺口建议，并非已确认的业务事实，也不会自动写入正式 Wiki。',
} as const;
export type WikiMapGap = typeof suggestion & {
  gapId: string;
  kind: 'suggestion';
  type: 'missing_link_target' | 'single_source_topic' | 'uncovered_raw' | 'unclassified_pages' | 'empty_domain';
  title: string;
  reason: string;
  pageIds: string[];
  sourceRawIds: string[];
  domainId?: BusinessDomainId;
  linkText?: string;
};
export type WikiMapCluster = Omit<typeof suggestion, 'label'> & {
  clusterId: string;
  label: string;
  domainId: BusinessDomainId;
  pageIds: string[];
  pages: WikiMapPageRef[];
  sourceRawIds: string[];
  sourceCount: number;
  reason: string;
  kind: 'topic_cluster' | 'merge_suggestion';
};
export type KnowledgeMapSnapshot = {
  generatedAt: string;
  summary: WikiMapSummary;
  domains: WikiMapDomain[];
  legacyCategories: WikiMapLegacyCategory[];
  clusters: WikiMapCluster[];
  gaps: WikiMapGap[];
  edges: WikiMapEdge[];
};
export type WikiMapPageDetail = {
  page: WikiMapPage;
  domain: WikiMapDomainInfo;
  subtopic: string | null;
  outgoingLinks: WikiMapOutgoingLink[];
  backlinks: WikiMapBacklink[];
  sharedSourcePages: WikiMapSharedSourcePage[];
  sources: WikiMapSource[];
  relatedGaps: WikiMapGap[];
};
export type WikiMapMoveInput = {
  baseRevision: number;
  category?: string;
  domainId?: BusinessDomainId;
  subtopic?: string | null;
};
export type WikiMapMoveResult = { page: WikiMapPage; placement: WikiPlacement | null; mapSummary: WikiMapSummary };

const normalize = (text: string) => text.normalize('NFKC').toLocaleLowerCase('zh-CN').trim().replace(/\s+/gu, ' ');
const pageRef = ({ id, title, domainId, legacyCategory }: WikiMapPage): WikiMapPageRef => ({
  id,
  title,
  domainId,
  legacyCategory,
});
const unavailable = () => new WikiError('WIKI_MAP_PAGE_UNAVAILABLE', '此 Wiki 页面的来源不可用。', 403);
const notFound = () => new WikiError('NOT_FOUND', '没有找到这条 Wiki。', 404);

type MapEntry = {
  record: WikiRecord;
  page: WikiMapPage;
  sources: WikiMapSource[];
  outgoingLinks: WikiMapOutgoingLink[];
  backlinks: WikiMapBacklink[];
  sharedSourcePages: WikiMapSharedSourcePage[];
};
const genericTopics = new Set(
  [
    '快消',
    'fmcg',
    '其他',
    '知识',
    '资料',
    '行业',
    '业务',
    '笔记',
    '通用',
    '基础',
    '概览',
    '综合',
    ...businessDomains.map(({ label }) => label),
  ].map(normalize),
);

function deriveSubtopics(entries: MapEntry[]) {
  const candidates = new Map<MapEntry, Map<string, { label: string; priority: number }>>();
  const counts = new Map<string, number>();
  for (const entry of entries) {
    const { page, record } = entry;
    if (page.domainId === 'unclassified') continue;
    const topics = new Map<string, { label: string; priority: number }>();
    const add = (label: string, priority: number) => {
      const name = normalize(label);
      if (name.length < 2 || name.length > wikiSubtopicMaxLength || genericTopics.has(name) || topics.has(name)) return;
      topics.set(name, { label, priority });
      const key = page.domainId + ':' + name;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    };
    if (page.subtopic) add(page.subtopic, 3);
    for (const tag of record.tags) add(tag.trim(), 3);
    for (const alias of record.aliases) add(alias.trim(), 2);
    const stem = page.title.split(/[\s:：—–/｜|（(·【「]/u, 1)[0];
    if (stem !== page.title) add(stem, 2);
    const hanPrefix = stem.match(/^\p{Script=Han}{3,8}/u)?.[0] ?? '';
    for (let length = hanPrefix.length; length >= 3; length--) add(hanPrefix.slice(0, length), 1);
    candidates.set(entry, topics);
  }
  const labels = new Map<string, string>();
  for (const { page } of entries)
    if (page.subtopic) labels.set(page.domainId + ':' + normalize(page.subtopic), page.subtopic);
  for (const [entry, topics] of candidates) {
    const { page, record } = entry;
    if (page.subtopic) continue;
    if (
      page.domainId === 'channel_sales' &&
      (page.legacyCategory === 'distributor' || [page.title, ...record.tags].some((value) => value.includes('经销商')))
    ) {
      page.subtopic = '经销商';
      continue;
    }
    const count = (name: string) => counts.get(page.domainId + ':' + name) ?? 0;
    const best = [...topics]
      .filter(([name]) => count(name) >= 2)
      .sort(
        ([a, left], [b, right]) =>
          right.priority - left.priority || count(b) - count(a) || b.length - a.length || a.localeCompare(b, 'zh-CN'),
      )[0];
    if (best) {
      const key = page.domainId + ':' + best[0];
      const label = labels.get(key) ?? best[1].label;
      labels.set(key, label);
      page.subtopic = label;
    } else if (page.domainId === 'channel_sales') {
      if (page.legacyCategory === 'channel') page.subtopic = '渠道';
      if (page.legacyCategory === 'sales') page.subtopic = '销售';
    }
  }
}

function uniqueSources(entries: MapEntry[]) {
  return [...new Set(entries.flatMap(({ sources }) => sources.map(({ id }) => id)))].sort();
}

function buildClusters(entries: MapEntry[], edges: WikiMapEdge[]): WikiMapCluster[] {
  const clusters: WikiMapCluster[] = [];
  const byId = new Map(entries.map((entry) => [entry.page.id, entry]));
  const neighbors = new Map<string, Set<string>>();
  const shared = new Set<string>();
  for (const { kind, sourceId, targetId } of edges) {
    const source = byId.get(sourceId)!.page;
    const target = byId.get(targetId)!.page;
    if (source.domainId !== target.domainId || !source.subtopic || source.subtopic !== target.subtopic) continue;
    for (const [from, to] of [
      [sourceId, targetId],
      [targetId, sourceId],
    ]) {
      const adjacent = neighbors.get(from) ?? new Set<string>();
      adjacent.add(to);
      neighbors.set(from, adjacent);
      if (kind === 'shared_source') shared.add(from);
    }
  }
  const visited = new Set<string>();
  for (const { page } of entries) {
    if (visited.has(page.id)) continue;
    visited.add(page.id);
    const ids = [page.id];
    for (const id of ids) {
      for (const neighbor of neighbors.get(id) ?? []) {
        if (visited.has(neighbor)) continue;
        visited.add(neighbor);
        ids.push(neighbor);
      }
    }
    const group = ids.sort().map((id) => byId.get(id)!);
    const sourceRawIds = uniqueSources(group);
    if (group.length === 1 && sourceRawIds.length < 2) continue;
    const merge = ids.some((id) => shared.has(id));
    clusters.push({
      ...suggestion,
      clusterId: 'topic:' + ids.join(','),
      label: page.subtopic ?? page.title,
      domainId: page.domainId,
      pageIds: ids,
      pages: group.map(({ page }) => pageRef(page)),
      sourceRawIds,
      sourceCount: sourceRawIds.length,
      reason: merge
        ? '同一子主题的页面引用了共同来源，可核对后整理。'
        : group.length > 1
          ? '同一子主题的页面通过 Wiki 链接相连。'
          : '此主题页汇集了多份原始资料。',
      kind: merge ? 'merge_suggestion' : 'topic_cluster',
    });
  }
  return clusters;
}

export class KnowledgeMapService {
  private readonly queue: ReturnType<typeof wikiTaxonomyQueue>;

  constructor(
    private readonly root: string,
    private readonly wiki: WikiStore,
    private readonly raws: RawStore,
  ) {
    this.queue = wikiTaxonomyQueue(root);
  }

  private async requireAllowed(id: string) {
    const page = await this.wiki.get(id).catch(() => {
      throw unavailable();
    });
    if (!page) throw notFound();
    await assertWikiSourcesAllowed(this.wiki, this.raws, page).catch(() => {
      throw unavailable();
    });
    return page;
  }

  private async build(filters: WikiMapFilters = {}) {
    return this.wiki.withLock(async () => {
      const [taxonomy, schema, rawRecords, visible] = await Promise.all([
        readWikiTaxonomy(this.root),
        this.wiki.schema(),
        this.raws.list(),
        this.wiki.allVisibleRecords(),
      ]);
      const sources = new Map<string, WikiMapSource>();
      const deniedNames = new Set<string>();
      for (const raw of rawRecords) {
        try {
          assertRawNotMeeting(raw);
          const { id, title, sourceType, importedAt } = raw;
          sources.set(id, { id, title, sourceType, importedAt });
        } catch {
          if (raw) for (const name of [raw.id, raw.title]) deniedNames.add(normalize(name));
        }
      }
      const verified = await Promise.all(
        visible.map((page) =>
          assertWikiSourcesAllowed(this.wiki, this.raws, page).then(
            () => {
              const rawIds = knowledgeRoots(page).rawIds;
              return rawIds.every((id) => sources.has(id)) ? { page, rawIds } : undefined;
            },
            () => undefined,
          ),
        ),
      );
      const labels = new Map(schema.categories.map(({ id, label }) => [id, label]));
      const domainsById = new Map<BusinessDomainId, WikiMapDomainInfo>(businessDomains.map((d) => [d.id, d]));
      const entries = new Map<string, MapEntry>();
      const nameIndex = new Map<string, Map<string, WikiMapPageRef>>();
      for (const result of verified) {
        if (!result) continue;
        const { page: record, rawIds } = result;
        const { id, title, type, revision, updated, category } = record;
        const placement = taxonomy?.placements[id];
        const canonicalDomain = domainForCategory(category);
        const domainId =
          canonicalDomain === 'unclassified' ? (placement?.domainId ?? canonicalDomain) : canonicalDomain;
        const page: WikiMapPage = {
          id,
          title,
          type,
          revision,
          updated,
          domainId,
          legacyCategory: category,
          legacyCategoryLabel: labels.get(category) ?? category,
          domainLabel: domainsById.get(domainId)!.label,
          subtopic: placement?.subtopic ?? null,
          scopeHint: scopeForCategory(category),
          sourceCount: rawIds.length,
        };
        entries.set(id, {
          record,
          page,
          sources: rawIds.map((rawId) => sources.get(rawId)!),
          outgoingLinks: [],
          backlinks: [],
          sharedSourcePages: [],
        });
        const ref = pageRef(page);
        for (const name of [title, ...record.aliases]) {
          const key = normalize(name);
          const matches = nameIndex.get(key) ?? new Map<string, WikiMapPageRef>();
          matches.set(id, ref);
          nameIndex.set(key, matches);
        }
      }

      const all = [...entries.values()];
      const parsedLinks = all.map((entry) => [entry, wikiLinkTitles(entry.record.body)] as const);
      if (parsedLinks.some(([, links]) => links.size)) {
        // Excluded names are only used to suppress link text. They never enter the resolver or response.
        for (const page of await this.wiki.allRecords()) {
          if (!entries.has(page.id))
            for (const name of [page.id, page.title, ...(page.aliases ?? [])]) deniedNames.add(normalize(name));
        }
      }
      deriveSubtopics(all);
      const edges: WikiMapEdge[] = [];
      const gaps: WikiMapGap[] = [];
      const missing = new Map<string, { text: string; pageIds: Set<string> }>();
      for (const [entry, texts] of parsedLinks) {
        const linked = new Set<string>();
        for (const text of texts) {
          const key = normalize(text);
          const parts = key.split(/[#|]/u).map((part) => part.trim());
          if (deniedNames.has(key) || parts.some((part) => deniedNames.has(part))) continue;
          const targets = [...(nameIndex.get(key) ?? nameIndex.get(parts[0]) ?? []).values()];
          const status = targets.length === 1 ? 'found' : targets.length ? 'ambiguous' : 'missing';
          entry.outgoingLinks.push({ text, targets, status });
          if (status === 'missing') {
            const link = missing.get(key) ?? { text, pageIds: new Set<string>() };
            link.pageIds.add(entry.page.id);
            missing.set(key, link);
          } else if (status === 'found' && targets[0].id !== entry.page.id) {
            const targetId = targets[0].id;
            entries.get(targetId)!.backlinks.push({ ...pageRef(entry.page), linkText: text });
            if (linked.has(targetId)) continue;
            edges.push({ kind: 'link', sourceId: entry.page.id, targetId, linkText: text });
            linked.add(targetId);
          }
        }
      }
      for (const [key, { text, pageIds }] of missing) {
        gaps.push({
          ...suggestion,
          kind: 'suggestion',
          type: 'missing_link_target',
          gapId: 'missing:' + key,
          title: text,
          linkText: text,
          reason: '可见 Wiki 引用了这个主题，可核对链接或补充主题页。',
          pageIds: [...pageIds],
          sourceRawIds: [],
        });
      }

      const sourceUsers = new Map<string, string[]>();
      for (const { page, sources } of all) {
        for (const { id } of sources) {
          const users = sourceUsers.get(id) ?? [];
          users.push(page.id);
          sourceUsers.set(id, users);
        }
        if (page.type !== 'source' && sources.length <= 1) {
          gaps.push({
            ...suggestion,
            kind: 'suggestion',
            type: 'single_source_topic',
            gapId: 'weak:' + page.id,
            title: page.title,
            domainId: page.domainId,
            reason: '可查找更多独立资料交叉核对这个主题。',
            pageIds: [page.id],
            sourceRawIds: sources.map(({ id }) => id),
          });
        }
      }
      const sharedPairs = new Map<string, Map<string, string[]>>();
      for (const [rawId, users] of sourceUsers) {
        const ids = users.sort();
        for (const [index, sourceId] of ids.entries()) {
          for (const targetId of ids.slice(index + 1)) {
            const targets = sharedPairs.get(sourceId) ?? new Map<string, string[]>();
            const sharedRawIds = targets.get(targetId) ?? [];
            sharedRawIds.push(rawId);
            targets.set(targetId, sharedRawIds);
            sharedPairs.set(sourceId, targets);
          }
        }
      }
      const linkCount = edges.length;
      for (const [sourceId, targets] of sharedPairs) {
        for (const [targetId, ids] of targets) {
          const sharedRawIds = ids.sort();
          const sharedRawCount = sharedRawIds.length;
          edges.push({ kind: 'shared_source', sourceId, targetId, sharedRawIds, sharedRawCount });
          const left = entries.get(sourceId)!;
          const right = entries.get(targetId)!;
          left.sharedSourcePages.push({ id: targetId, title: right.page.title, sharedRawIds, sharedRawCount });
          right.sharedSourcePages.push({ id: sourceId, title: left.page.title, sharedRawIds, sharedRawCount });
        }
      }
      for (const { id, title } of sources.values()) {
        if (sourceUsers.has(id)) continue;
        gaps.push({
          ...suggestion,
          kind: 'suggestion',
          type: 'uncovered_raw',
          gapId: 'raw:' + id,
          title,
          reason: '这份原始资料还未被可见 Wiki 引用，可阅读后决定是否整理。',
          pageIds: [],
          sourceRawIds: [id],
        });
      }

      const unclassified = all.filter(({ page }) => page.domainId === 'unclassified').map(({ page }) => page.id);
      if (unclassified.length) {
        gaps.push({
          ...suggestion,
          kind: 'suggestion',
          type: 'unclassified_pages',
          gapId: 'domain:unclassified',
          title: '待分类页面',
          reason: '业务归属明确后，可手动调整这些页面的目录。',
          pageIds: unclassified,
          sourceRawIds: [],
          domainId: 'unclassified',
        });
      }
      const activeDomains = new Set(all.map(({ page }) => page.domainId));
      for (const domain of businessDomains) {
        if (domain.id === 'unclassified' || activeDomains.has(domain.id)) continue;
        gaps.push({
          ...suggestion,
          kind: 'suggestion',
          type: 'empty_domain',
          gapId: 'domain:' + domain.id,
          title: domain.label,
          reason: '此目录暂无可见 Wiki，可按业务需要补充。',
          pageIds: [],
          sourceRawIds: [],
          domainId: domain.id,
        });
      }
      const summary: WikiMapSummary = {
        totalWikiCount: all.length,
        activeDomainCount: activeDomains.size - Number(unclassified.length > 0),
        totalRawCount: sources.size,
        coveredRawCount: sourceUsers.size,
        uncoveredRawCount: sources.size - sourceUsers.size,
        unclassifiedCount: unclassified.length,
        linkCount,
        gapSuggestionCount: gaps.length,
      };
      const terms = normalize(filters.q ?? '')
        .split(' ')
        .filter(Boolean);
      const selected = all.filter(({ page, record }) => {
        if (filters.domainId && filters.domainId !== page.domainId) return false;
        if (filters.legacyCategory && filters.legacyCategory !== page.legacyCategory) return false;
        if (filters.subtopic && normalize(filters.subtopic) !== normalize(page.subtopic ?? '')) return false;
        if (!terms.length) return true;
        const fields = [
          page.title,
          page.legacyCategory,
          page.legacyCategoryLabel,
          page.domainLabel,
          page.subtopic ?? '',
          ...record.aliases,
          ...record.tags,
        ].map(normalize);
        return terms.every((term) => fields.some((field) => field.includes(term)));
      });
      const selectedIds = new Set(selected.map(({ page }) => page.id));
      const domains: WikiMapDomain[] = businessDomains.map((domain) => {
        const group = selected.filter(({ page }) => page.domainId === domain.id);
        const buckets = new Map<string, MapEntry[]>();
        for (const entry of group) {
          if (!entry.page.subtopic) continue;
          const members = buckets.get(entry.page.subtopic) ?? [];
          members.push(entry);
          buckets.set(entry.page.subtopic, members);
        }
        return {
          ...domain,
          count: group.length,
          sourceCount: uniqueSources(group).length,
          subtopics: [...buckets]
            .map(([label, members]) => ({
              label,
              count: members.length,
              sourceCount: uniqueSources(members).length,
              pageIds: members.map(({ page }) => page.id),
            }))
            .sort((a, b) => a.label.localeCompare(b.label, 'zh-CN')),
          pages: group.map(({ page }) => page),
        };
      });
      const legacyCategories: WikiMapLegacyCategory[] = schema.categories
        .filter((category): category is { id: LegacyCategoryId; label: string } => isLegacyCategoryId(category.id))
        .map(({ id, label }) => ({
          id,
          label,
          domainId: domainForCategory(id),
          count: all.filter(({ page }) => page.legacyCategory === id).length,
        }));
      const snapshot: KnowledgeMapSnapshot = {
        generatedAt: new Date().toISOString(),
        summary,
        domains,
        legacyCategories,
        clusters: buildClusters(all, edges),
        gaps,
        edges: edges.filter(({ sourceId, targetId }) => selectedIds.has(sourceId) && selectedIds.has(targetId)),
      };
      return { snapshot, entries, domainsById };
    });
  }

  async snapshot(filters: WikiMapFilters = {}): Promise<KnowledgeMapSnapshot> {
    return this.queue.run(async () => (await this.build(filters)).snapshot);
  }

  async pageDetail(id: string): Promise<WikiMapPageDetail> {
    return this.queue.run(async () => {
      const { snapshot, entries, domainsById } = await this.build();
      const entry = entries.get(id);
      if (!entry) {
        await this.requireAllowed(id);
        throw notFound();
      }
      const { page, outgoingLinks, backlinks, sharedSourcePages, sources } = entry;
      return {
        page,
        domain: domainsById.get(page.domainId)!,
        subtopic: page.subtopic,
        outgoingLinks,
        backlinks,
        sharedSourcePages,
        sources,
        relatedGaps: snapshot.gaps.filter(({ pageIds }) => pageIds.includes(id)),
      };
    });
  }

  async movePagePlacement(id: string, input: WikiMapMoveInput): Promise<WikiMapMoveResult> {
    return this.queue.run(async () => {
      const { baseRevision, category, domainId, subtopic } = input;
      const page = await this.requireAllowed(id);
      if (page.revision !== baseRevision)
        throw new WikiError('REVISION_CONFLICT', '页面已经被修改，请刷新后重新编辑。', 409, {
          currentRevision: page.revision,
        });
      if (category !== undefined && !isLegacyCategoryId(category))
        throw new WikiError('INVALID_CATEGORY', 'Wiki 分类无效。');
      if (domainId !== undefined && !isBusinessDomainId(domainId))
        throw new WikiError('INVALID_DOMAIN', '业务目录无效。');
      if (category && domainId && domainForCategory(category) !== domainId)
        throw new WikiError('INVALID_PLACEMENT', 'Wiki 分类与业务目录不匹配。');
      if (typeof subtopic === 'string' && subtopic.trim().length > wikiSubtopicMaxLength)
        throw new WikiError('INVALID_SUBTOPIC', '子主题最多 120 个字符。');

      const targetCategory =
        category ??
        (domainId && domainForCategory(page.category) !== domainId ? defaultCategory(domainId) : page.category);
      const taxonomy = await readWikiTaxonomy(this.root);
      const previous = taxonomy?.placements[id];
      const nextSubtopic = subtopic === undefined ? previous?.subtopic : subtopic?.trim() || undefined;
      const nextDomain = category || domainId ? undefined : previous?.domainId;
      const changed = previous?.subtopic !== nextSubtopic || previous?.domainId !== nextDomain;
      const categoryChanged = targetCategory !== page.category;
      const updated = categoryChanged
        ? await this.wiki.update(id, baseRevision, { ...page, category: targetCategory })
        : page;

      let placement = previous ?? null;
      if (changed) {
        await this.wiki.withLock(async () => {
          const current = await this.requireAllowed(id);
          if (current.revision !== updated.revision)
            throw new WikiError('REVISION_CONFLICT', '页面已经被修改，请刷新后重新编辑。', 409, {
              currentRevision: current.revision,
            });
          const updatedAt = new Date().toISOString();
          const placements = { ...taxonomy?.placements };
          placement = nextSubtopic || nextDomain ? { domainId: nextDomain, subtopic: nextSubtopic, updatedAt } : null;
          if (placement) placements[id] = placement;
          else delete placements[id];
          await writeJsonAtomic(path.join(this.root, wikiTaxonomyFile), { version: 1, updatedAt, placements }).catch(
            () => {
              throw new StorageError('WIKI_TAXONOMY_WRITE_FAILED', '子主题归属保存失败，请刷新页面后重试。', 500, {
                categoryCommitted: categoryChanged,
              });
            },
          );
        });
      }
      const { snapshot, entries } = await this.build();
      const entry = entries.get(id);
      if (!entry) throw unavailable();
      return { page: entry.page, placement, mapSummary: snapshot.summary };
    });
  }
}
