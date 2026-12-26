import { capabilities } from '../meeting/policy.ts';
import type { NewsService } from '../news/service.ts';
import type { PlannerStore } from '../planner/store.ts';
import { SOURCE_TYPES } from '../raw/store.ts';
import { explicitCustomerClues, normalizeScopeText, storedScope } from '../search/knowledge-retrieval.ts';
import { StorageError } from '../storage/files.ts';
import { isUuid } from '../storage/record-validators.ts';
import type { WeeklyPlanStore } from '../weekly-plans/store.ts';
import { taskLinksPass, type VisibilityLineageObserver, type WorkspaceVisibility } from '../workspace/visibility.ts';
import type { SpaceRef, SpaceSource } from './types.ts';

export type SpaceSourceDependencies = {
  visibility: Pick<WorkspaceVisibility, 'raw' | 'wiki' | 'work' | 'blueprint' | 'meeting'>;
  news: Pick<NewsService, 'edition'>;
  planner: Pick<PlannerStore, 'getLocal'>;
  weeklyPlans: Pick<WeeklyPlanStore, 'readSnapshot'>;
};

export const spaceRefKey = (ref: SpaceRef) =>
  JSON.stringify(ref.kind === 'news' ? [ref.kind, ref.date, ref.section, ref.id] : [ref.kind, ref.id]);

const customerLabel = (name: string) => normalizeScopeText(name).replace(/^(?:客户|经销商)\s*:?\s*/u, '');

export function assertCompatibleCustomers(customers: ReadonlySet<string>) {
  if (customers.size > 1) {
    throw new StorageError('SPACE_SOURCE_CONFLICT', '这些内容涉及不同的明确客户范围，请为另一客户新建工作空间。', 403);
  }
}

export function excerptText(value: string, length = 1600) {
  return value
    .trim()
    .slice(0, length)
    .replace(/[\uD800-\uDBFF]$/u, '');
}

const weeklyStatuses = { todo: '待开始', doing: '进行中', done: '已完成', abandoned: '已放弃', split: '已拆分' };
const calendarDateTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  dateStyle: 'medium',
  timeStyle: 'short',
  hourCycle: 'h23',
});

export function createSourceReader({ visibility, news, planner, weeklyPlans }: SpaceSourceDependencies) {
  return async function readSources(refs: SpaceRef[]) {
    const weekly = refs.some(({ kind }) => kind === 'weekly')
      ? weeklyPlans
          .readSnapshot()
          .then(({ records }) => records.flatMap(({ tasks }) => tasks))
          .catch(() => [])
      : undefined;
    const items = await Promise.all(
      refs.map(async (ref) => {
        const unavailable: SpaceSource = {
          ref,
          title: '',
          excerpt: '',
          sendable: false,
          reason: '来源失效、受限或暂不可读。',
          unavailable: true,
        };
        const customers = new Set<string>();
        const dependencies = new Map<string, SpaceRef>();
        const collectDependency = (dependency: SpaceRef) => {
          const key = spaceRefKey(dependency);
          if (key !== spaceRefKey(ref)) dependencies.set(key, dependency);
        };
        const addLabel = (label: string) => {
          const customer = customerLabel(label);
          if (customer) customers.add(customer);
        };
        const collect = (text: string) => explicitCustomerClues(text).forEach((customer) => customers.add(customer));
        let legacyMeeting = false;
        const checkedRaw = new Set<string>();
        const observer: VisibilityLineageObserver = {
          async raw(raw, root, id) {
            if (raw.id !== id || !isUuid(id) || id !== id.toLowerCase() || !SOURCE_TYPES.includes(raw.sourceType)) {
              throw new Error('Invalid Raw source identity');
            }
            if (checkedRaw.has(id)) return;
            checkedRaw.add(id);
            collectDependency({ kind: 'raw', id });
            if (raw.sourceType === 'meeting') {
              collect(raw.title);
              legacyMeeting = true;
              return;
            }
            collect([raw.title, raw.sourceName, ...raw.tags, excerptText(raw.body)].join('\n'));
            const scope = await storedScope({ root }, id);
            if (scope?.scopeType === 'customer_project' && scope.entityRef) {
              const name = normalizeScopeText(scope.entityRef);
              if (/^(?:客户|经销商)/u.test(name) || (scope.confirmed && !/^(?:项目|品牌)/u.test(name))) {
                addLabel(name);
              }
            }
          },
          wiki(page, id) {
            if (page.id !== id) throw new Error('Invalid Wiki source identity');
            collectDependency({ kind: 'wiki', id });
            collect([page.title, ...page.tags, ...page.aliases, excerptText(page.body)].join('\n'));
          },
          work(work) {
            collectDependency({ kind: 'work', id: work.id });
            if (work.customer) addLabel(work.customer);
            collect([work.title, excerptText(work.feedback ?? work.analysis?.goal ?? '')].join('\n'));
          },
        };
        const visible = (
          title: string,
          body: string,
          reason?: string,
          original?: SpaceSource['original'],
        ): SpaceSource => {
          if ((legacyMeeting && ref.kind !== 'raw') || typeof title !== 'string' || !title.trim()) return unavailable;
          const excerpt = excerptText(body);
          if (!reason) collect(`${title}\n${excerpt}`);
          return {
            ref,
            title,
            excerpt,
            sendable: !reason,
            ...(reason ? { reason } : {}),
            ...(original ? { original } : {}),
          };
        };

        let source = unavailable;
        const { id, kind } = ref;
        try {
          switch (kind) {
            case 'raw': {
              const raw = await visibility.raw(id, observer);
              if (raw.status === 'visible' && raw.value.id === id) {
                source = legacyMeeting
                  ? visible(raw.value.title, raw.value.publishedAt ?? '', '会议资料仅限本机查看。')
                  : visible(raw.value.title, raw.value.body);
              }
              break;
            }
            case 'wiki': {
              const page = await visibility.wiki(id, observer);
              if (page.status === 'visible' && page.value.id === id)
                source = visible(page.value.title, page.value.body);
              break;
            }
            case 'work': {
              const item = await visibility.work(id, observer);
              if (item.status === 'visible' && item.value.id === id) {
                const { title, feedback, analysis, nextStep } = item.value;
                source = visible(title, [feedback ?? analysis?.goal, nextStep].filter(Boolean).join('\n'));
              }
              break;
            }
            case 'blueprint': {
              const item = await visibility.blueprint(id, observer);
              if (item.status === 'visible' && item.value.id === id) {
                const { title, oneLiner, context } = item.value;
                source = visible(
                  title,
                  [oneLiner, context.background, context.businessGoal].filter(Boolean).join('\n'),
                );
              }
              break;
            }
            case 'meeting': {
              const result = await visibility.meeting(id);
              if (result.status === 'visible' && result.value.meeting_id === id) {
                const meeting = result.value;
                if (meeting.customer) addLabel(meeting.customer);
                collect(meeting.title);
                source = visible(meeting.title, meeting.meeting_date, capabilities(meeting).aiReason);
              }
              break;
            }
            case 'local': {
              const item = await planner.getLocal(id);
              if (item) {
                collect(item.title);
                const header = [item.title, `日期：${item.date ?? '未安排'}`];
                if (item.kind === 'meeting') {
                  source = visible(item.title, item.date ?? '', '会议安排仅限本机查看。', { text: header.join('\n') });
                } else {
                  const status = item.completedAt ? '已完成' : '待完成';
                  const original = [
                    ...header,
                    `时间：${item.time ?? '未指定'}`,
                    `状态：${status}`,
                    ...(item.completedAt
                      ? [`完成时间：${calendarDateTime.format(new Date(item.completedAt))}（上海时间）`]
                      : []),
                  ];
                  source = visible(item.title, [item.date, item.time, status].filter(Boolean).join(' '), undefined, {
                    text: original.join('\n'),
                  });
                }
              }
              break;
            }
            case 'weekly': {
              const task = (await weekly)?.find((entry) => entry.id === id);
              if (!task) break;
              const { workItemId, blueprintId } = task.links;
              const blueprintIds = new Set([blueprintId, task.aiSource?.blueprintId].filter((id) => id !== undefined));
              const [work, plans] = await Promise.all([
                workItemId ? visibility.work(workItemId, observer) : undefined,
                Promise.all(
                  [...blueprintIds].map(
                    async (link) => [link, (await visibility.blueprint(link, observer)).status] as const,
                  ),
                ),
              ]);
              const allowed = taskLinksPass(
                task,
                () => work?.status === 'visible',
                (link) => plans.some(([id, status]) => id === link && status === 'visible'),
              );
              if (allowed) {
                for (const linkedId of blueprintIds) collectDependency({ kind: 'blueprint', id: linkedId });
                const status = `${task.scheduledWeek} · ${weeklyStatuses[task.status]}`;
                source = visible(
                  task.title,
                  [status, task.expectedOutput, task.actualOutput].filter(Boolean).join('\n'),
                  undefined,
                  {
                    text: [
                      task.title,
                      `所在周：${task.scheduledWeek}`,
                      `状态：${weeklyStatuses[task.status]}`,
                      `预计投入：${task.estimateDays} 天`,
                      `预期成果：${task.expectedOutput || '未记录'}`,
                      `实际成果：${task.actualOutput || '未记录'}`,
                    ].join('\n'),
                  },
                );
              }
              break;
            }
            case 'news': {
              const edition = await news.edition(ref.date);
              const section = edition?.sections[ref.section];
              const legacy = ref.section === 'fmcg' ? edition?.legacyFmcg : undefined;
              const item =
                section?.items.find((entry) => entry.id === id) ??
                (ref.section === 'ai' ? section?.sourceItems?.find((entry) => entry.id === id) : undefined) ??
                (legacy && ['ready', 'source_only'].includes(legacy.status)
                  ? legacy.items.find((entry) => entry.id === id)
                  : undefined);
              if (item) {
                const evidence = item.evidenceKind === 'article_excerpt' ? '来源正文摘录' : '来源摘要';
                const link = URL.parse(item.url);
                const url =
                  link && ['http:', 'https:'].includes(link.protocol) && !link.username && !link.password
                    ? link.href
                    : undefined;
                const text = [
                  item.title,
                  `期次：${ref.date}`,
                  `栏目：${ref.section === 'ai' ? 'AI 前沿' : '快消研报'}`,
                  `来源：${item.sourceName}`,
                  ...(item.publishedAt ? [`发布日期：${item.publishedAt}`] : []),
                  '',
                  evidence,
                  item.excerpt,
                ].join('\n');
                source = visible(
                  item.title,
                  `${ref.date} · ${item.sourceName}\n${evidence}\n${item.excerpt}`,
                  undefined,
                  {
                    text,
                    ...(url ? { url } : {}),
                  },
                );
              }
              break;
            }
          }
        } catch {
          source = unavailable;
        }
        return {
          source,
          customers: source.unavailable ? [] : [...customers].sort(),
          dependencies: source.unavailable ? [] : [...dependencies.keys()].sort().map((key) => dependencies.get(key)!),
        };
      }),
    );
    assertCompatibleCustomers(new Set(items.flatMap(({ customers }) => customers)));
    return items;
  };
}
