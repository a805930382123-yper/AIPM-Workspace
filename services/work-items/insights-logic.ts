import type { RawRecord } from '../raw/store.ts';
import type { WorkItem } from './types.ts';

type WorkSource = Pick<WorkItem, 'id' | 'title' | 'rawIds' | 'customer' | 'feedback' | 'analysis'>;
type RawSource = Pick<RawRecord, 'id' | 'title' | 'tags'>;
export type CustomerFilter = 'all' | 'missing' | { keyword: string };

export function matchesInsightCustomer(item: Pick<WorkItem, 'customer'>, filter: CustomerFilter) {
  const customer = item.customer?.trim().toLowerCase() ?? '';
  if (filter === 'all') return true;
  if (filter === 'missing') return !customer;
  return customer.includes(filter.keyword.trim().toLowerCase());
}

export function computeInsightStats(
  visibleWorkItems: Pick<WorkItem, 'id' | 'rawIds'>[],
  visibleDirectRaws: Pick<RawRecord, 'id'>[],
  visibleRawIdSet: ReadonlySet<string>,
) {
  const directRawIds = [...new Set(visibleDirectRaws.map(({ id }) => id))];
  const direct = new Set(directRawIds);
  const indirectRawIds = [
    ...new Set(
      visibleWorkItems.flatMap(({ rawIds }) => rawIds.filter((id) => visibleRawIdSet.has(id) && !direct.has(id))),
    ),
  ];
  const uniqueRawIds = [...directRawIds, ...indirectRawIds];
  return {
    directRawIds,
    indirectRawIds,
    uniqueRawIds,
    uniqueWorkItemCount: new Set(visibleWorkItems.map(({ id }) => id)).size,
    uniqueRawCount: uniqueRawIds.length,
  };
}

const stopWords = new Set([
  '需要',
  '可以',
  '希望',
  '问题',
  '目前',
  '工作',
  '事项',
  '反馈',
  '客户',
  '产品',
  '我们',
  '没有',
  '这个',
  '进行',
  'th',
  'the',
  'and',
  'for',
  'with',
  'from',
  'this',
  'that',
  'are',
  'was',
  'have',
  'need',
  'issue',
  'customer',
]);

function keywords(text: string[]) {
  const words = new Set<string>();
  for (const content of text) {
    for (const word of content.toLowerCase().match(/\p{Script=Han}+|[a-z][a-z0-9_-]*/gu) ?? []) {
      if (/^[a-z]/.test(word)) {
        if (word.length >= 2 && !stopWords.has(word)) words.add(word);
        continue;
      }
      for (let start = 0; start < word.length - 1; start++) {
        for (let length = 2; length <= 4 && start + length <= word.length; length++) {
          const part = word.slice(start, start + length);
          if (!stopWords.has(part)) words.add(part);
        }
      }
    }
  }
  return words;
}

export function suggestInsightClusters(
  visibleWorkItems: WorkSource[],
  visibleDirectRaws: RawSource[],
  visibleRawMap: ReadonlyMap<string, RawSource>,
) {
  const groups = new Map<string, { workItemIds: Set<string>; directRawIds: Set<string> }>();
  const add = (id: string, kind: 'workItemIds' | 'directRawIds', terms: Set<string>) => {
    for (const term of terms) {
      let group = groups.get(term);
      if (!group) groups.set(term, (group = { workItemIds: new Set(), directRawIds: new Set() }));
      group[kind].add(id);
    }
  };
  for (const item of visibleWorkItems) {
    const texts = [item.title, item.feedback ?? '', item.analysis?.goal ?? ''];
    for (const id of item.rawIds) {
      const raw = visibleRawMap.get(id);
      if (raw) texts.push(raw.title, ...raw.tags);
    }
    add(item.id, 'workItemIds', keywords(texts));
  }
  for (const raw of visibleDirectRaws) add(raw.id, 'directRawIds', keywords([raw.title, ...raw.tags]));

  const rawIds = new Set(visibleRawMap.keys());
  const suggestions = new Map<
    string,
    {
      matchedKeywords: string[];
      workItemIds: string[];
      directRawIds: string[];
      uniqueWorkItemCount: number;
      uniqueRawCount: number;
    }
  >();
  for (const [keyword, group] of groups) {
    const workItemIds = [...group.workItemIds].sort();
    const directRawIds = [...group.directRawIds].sort();
    if (workItemIds.length + directRawIds.length < 2) continue;
    const key = JSON.stringify([workItemIds, directRawIds]);
    const existing = suggestions.get(key);
    if (existing) existing.matchedKeywords.push(keyword);
    else {
      const { uniqueWorkItemCount, uniqueRawCount } = computeInsightStats(
        visibleWorkItems.filter(({ id }) => group.workItemIds.has(id)),
        visibleDirectRaws.filter(({ id }) => group.directRawIds.has(id)),
        rawIds,
      );
      suggestions.set(key, {
        matchedKeywords: [keyword],
        workItemIds,
        directRawIds,
        uniqueWorkItemCount,
        uniqueRawCount,
      });
    }
  }
  return [...suggestions.values()]
    .map(({ matchedKeywords, ...group }) => {
      const terms = matchedKeywords.sort((a, b) => b.length - a.length || a.localeCompare(b, 'zh-CN'));
      return { ...group, suggestedTitle: terms[0].slice(0, 120), matchedKeywords: terms.slice(0, 8) };
    })
    .sort(
      (a, b) =>
        b.uniqueWorkItemCount - a.uniqueWorkItemCount ||
        b.uniqueRawCount - a.uniqueRawCount ||
        a.suggestedTitle.localeCompare(b.suggestedTitle, 'zh-CN'),
    );
}

export type InsightSuggestion = ReturnType<typeof suggestInsightClusters>[number];
