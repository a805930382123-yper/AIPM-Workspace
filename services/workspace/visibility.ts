import { assertRawNotMeeting, isMeetingRestricted } from '../meeting/source-policy.ts';
import type { ProductBlueprintStore } from '../product-blueprints/store.ts';
import { workItemAllRawIds, type WorkItem } from '../work-items/types.ts';
import { blueprintGuardRawIds, type Blueprint } from '../product-blueprints/types.ts';
import type { RawRecord, RawStore } from '../raw/store.ts';
import type { WikiStore, WikiRecord } from '../wiki/store.ts';
import type { WorkItemStore } from '../work-items/store.ts';
import type { MeetingStore } from '../meeting/store.ts';
import type { PromptStore } from '../prompt/store.ts';
import { StorageError } from '../storage/files.ts';
import { isUuid } from '../storage/record-validators.ts';
import type { WeeklyPlanSources, WeeklyTask } from '../weekly-plans/types.ts';
import { assertWikiSourcesAllowed } from '../wiki/source-lineage.ts';

type Visibility<T> = { status: 'visible'; value: T } | { status: 'missing' | 'restricted' | 'unavailable' };
type Stores = {
  raws: RawStore;
  wiki: WikiStore;
  work: WorkItemStore;
  blueprints: ProductBlueprintStore;
  meetings: MeetingStore;
  prompts: PromptStore;
};
export type VisibilityLineageObserver = {
  raw(record: RawRecord, root: string, id: string): Promise<void>;
  wiki(record: WikiRecord, id: string): void;
  work(record: WorkItem): void;
};

export function workspaceVisibility(stores: Stores) {
  async function inspect<T>(
    load: () => Promise<T | undefined>,
    check: (item: T) => Promise<boolean>,
  ): Promise<Visibility<T>> {
    let value;
    try {
      value = await load();
    } catch (error) {
      return { status: error instanceof StorageError && error.status === 404 ? 'missing' : 'unavailable' };
    }
    if (!value) return { status: 'missing' };
    try {
      return (await check(value)) ? { status: 'restricted' } : { status: 'visible', value };
    } catch {
      return { status: 'unavailable' };
    }
  }

  function lineage(observer?: VisibilityLineageObserver) {
    let restricted = false;
    const rawPolicy = (record: unknown) => {
      if (isMeetingRestricted(record)) restricted = true;
      else assertRawNotMeeting(record);
    };
    const checkRaw = async (record: RawRecord, id: string) => {
      rawPolicy(record);
      if (observer && !isMeetingRestricted(record)) await observer.raw(record, stores.raws.root, id);
    };
    const raw = async (id: string) => {
      const record = await stores.raws.get(id);
      if (!record) throw new Error('Raw source unavailable');
      await checkRaw(record, id);
    };
    const wiki = async (page: WikiRecord, id: string) => {
      observer?.wiki(page, id);
      // Continue traversing after a verified restriction so missing and malformed roots still fail integrity checks.
      await assertWikiSourcesAllowed(
        {
          async get(id) {
            const record = await stores.wiki.get(id);
            if (record) observer?.wiki(record, id);
            return record;
          },
        },
        {
          async get(id) {
            const record = await stores.raws.get(id);
            if (!record) return;
            await checkRaw(record, id);
            return { ...record, origin: undefined };
          },
        },
        page,
      );
    };
    const wikiId = async (id: string) => {
      const page = await stores.wiki.get(id);
      if (!page) throw new Error('Wiki source unavailable');
      await wiki(page, id);
    };
    const work = async (ids: string[]) => {
      for (const id of new Set(ids)) await raw(id);
    };
    const workItem = async (item: WorkItem) => {
      observer?.work(item);
      await work(workItemAllRawIds(item));
    };
    const links = async (refs: Blueprint['links']) => {
      for (const id of new Set(refs.rawIds)) await raw(id);
      for (const id of new Set(refs.wikiIds)) await wikiId(id);
      for (const id of new Set(refs.workItemIds)) await workItem(await stores.work.getStored(id));
    };
    const check = () => restricted;
    return { checkRaw, wiki, wikiId, workItem, links, check };
  }

  async function weeklySources() {
    const sources: WeeklyPlanSources = { blueprints: [], workItems: [], errors: [] };
    const restrictedWork = new Set<string>();
    const restrictedBlueprints = new Set<string>();
    const errors = new Map<string, WeeklyPlanSources['errors'][number]>();
    const [blueprints, work, rawCatalog] = await Promise.all([
      stores.blueprints.weeklySourceEntries().catch(() => undefined),
      stores.work.scanForReminders().catch(() => undefined),
      stores.raws.catalogSources().catch(() => undefined),
    ]);
    const wikiCatalog = await stores.wiki.visibleCatalog(true, true).catch(() => undefined);
    const visibleWikis = new Set(wikiCatalog?.map(({ fileName }) => fileName));
    const workById = new Map(work?.items.map((item) => [item.id, item]));

    // These promises live for this snapshot only. Rejections also memoize unavailable sources.
    function memoize<T>(load: (id: string) => Promise<T>) {
      const reads = new Map<string, Promise<T>>();
      return (id: string) => {
        const existing = reads.get(id);
        if (existing) return existing;
        const read = load(id);
        reads.set(id, read);
        return read;
      };
    }
    const rawRestricted = memoize(async (id) => {
      const record = rawCatalog?.get(id) ?? (await stores.raws.get(id));
      if (isMeetingRestricted(record)) return true;
      assertRawNotMeeting(record);
      return false;
    });
    const wikiReader = { get: memoize((id) => stores.wiki.get(id)) };
    const wikiRestricted = memoize(async (id) => {
      if (visibleWikis.has(id + '.md')) return false;
      const page = await wikiReader.get(id);
      if (!page) throw new Error('Wiki source unavailable');
      let restricted = false;
      await assertWikiSourcesAllowed(
        wikiReader,
        {
          async get(rawId) {
            restricted = (await rawRestricted(rawId)) || restricted;
            return {};
          },
        },
        page,
      );
      return restricted;
    });
    const workRestricted = memoize(async (id) => {
      const item = workById.get(id);
      if (!item) throw new Error('Work item source unavailable');
      let restricted = false;
      for (const rawId of new Set(item.rawIds)) restricted = (await rawRestricted(rawId)) || restricted;
      return restricted;
    });
    const addError = (id: string, message: string) => errors.set(id, { id, message });
    if (!blueprints) addError('blueprints', '产品来源读取失败，无法全面评估风险。');
    for (const id of blueprints?.issueIds ?? []) {
      if (isUuid(id)) addError(id, '产品关联来源读取失败。');
      else addError('blueprints', '产品来源读取失败，无法全面评估风险。');
    }
    if (!work || work.issues.length) addError('workItems', '工作事项来源读取失败，无法全面评估风险。');
    for (const b of blueprints?.entries ?? []) {
      try {
        let restricted = false;
        const links = [
          { rawIds: b.lineageRawIds, wikiIds: b.wikiIds, workItemIds: b.lineageWorkIds },
          ...(b.batchAdoptions ?? []).flatMap(({ sources }) => (sources ? [sources] : [])),
        ];
        for (const refs of links) {
          // A verified restriction must not mask a missing or damaged dependency.
          for (const id of refs.rawIds) restricted = (await rawRestricted(id)) || restricted;
          for (const id of refs.wikiIds) restricted = (await wikiRestricted(id)) || restricted;
          for (const id of refs.workItemIds) restricted = (await workRestricted(id)) || restricted;
        }
        if (restricted) restrictedBlueprints.add(b.id);
        else sources.blueprints.push(b.weekly);
      } catch {
        addError(b.id, '产品关联来源读取失败。');
      }
    }
    if (work && !work.issues.length) {
      for (const { id, title } of work.items.sort(
        (a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id),
      )) {
        try {
          if (await workRestricted(id)) restrictedWork.add(id);
          else sources.workItems.push({ id, title });
        } catch {
          addError(id, '工作事项关联来源读取失败。');
        }
      }
    }
    sources.errors = [...errors.values()];
    return { sources, restrictedWork, restrictedBlueprints };
  }

  return {
    weeklySources,
    raw: (id: string, observer?: VisibilityLineageObserver) =>
      inspect(
        () => stores.raws.get(id),
        async (record) => {
          const check = lineage(observer);
          await check.checkRaw(record, id);
          return check.check();
        },
      ),
    wiki: (id: string, observer?: VisibilityLineageObserver) =>
      inspect(
        () => stores.wiki.get(id),
        async (page) => {
          const check = lineage(observer);
          await check.wiki(page, id);
          return check.check();
        },
      ),
    work: (id: string, observer?: VisibilityLineageObserver) =>
      inspect(
        () => stores.work.getStored(id),
        async (item) => {
          const check = lineage(observer);
          await check.workItem(item);
          return check.check();
        },
      ),
    blueprint: (id: string, observer?: VisibilityLineageObserver) => {
      const check = lineage(observer);
      // Resolve the target before checking dependencies so a missing dependency cannot be mistaken for a missing target.
      return inspect(
        () =>
          stores.blueprints.getForAi(id, async (links) => {
            try {
              await check.links(links);
            } catch {
              throw new Error('Blueprint Studio source unavailable');
            }
          }),
        async (b) => {
          await check.links({
            rawIds: [
              ...b.links.rawIds,
              ...blueprintGuardRawIds(b),
              ...b.pains.flatMap(({ evidence }) => (evidence ? [evidence.rawId] : [])),
              ...(b.verifications ?? []).flatMap(({ decision }) => decision?.sourceRawIds ?? []),
            ],
            wikiIds: [...b.links.wikiIds, ...b.personas.flatMap(({ wikiId }) => (wikiId ? [wikiId] : []))],
            workItemIds: [...b.links.workItemIds, ...(b.verifications ?? []).map(({ workItemId }) => workItemId)],
          });
          return check.check();
        },
      );
    },
    meeting: (id: string) =>
      inspect(
        () => stores.meetings.get(id),
        async (meeting) => meeting.confidentiality === 'Restricted',
      ),
    prompt: (id: string) =>
      inspect(
        () => stores.prompts.get(id),
        async (prompt) => {
          const check = lineage();
          for (const wikiId of new Set(prompt.relatedWikiIds)) await check.wikiId(wikiId);
          return check.check();
        },
      ),
  };
}

export type WorkspaceVisibility = ReturnType<typeof workspaceVisibility>;

export function taskLinksPass(task: WeeklyTask, work: (id: string) => boolean, blueprint: (id: string) => boolean) {
  return (
    (!task.links.workItemId || work(task.links.workItemId)) &&
    (!task.links.blueprintId || blueprint(task.links.blueprintId)) &&
    (!task.aiSource || blueprint(task.aiSource.blueprintId))
  );
}
