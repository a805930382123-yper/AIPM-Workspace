import { assertRawNotMeeting, isMeetingRestricted } from '../meeting/source-policy.ts';
import type { ProductBlueprintStore } from '../product-blueprints/store.ts';
import type { Blueprint } from '../product-blueprints/types.ts';
import type { RawStore } from '../raw/store.ts';
import type { WikiStore, WikiRecord } from '../wiki/store.ts';
import type { WorkItemStore } from '../work-items/store.ts';
import type { MeetingStore } from '../meeting/store.ts';
import type { PromptStore } from '../prompt/store.ts';
import { StorageError } from '../storage/files.ts';
import type { WeeklyTask } from '../weekly-plans/types.ts';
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

  function lineage() {
    let restricted = false;
    const rawPolicy = (record: unknown) => {
      if (isMeetingRestricted(record)) restricted = true;
      else assertRawNotMeeting(record);
    };
    const raw = async (id: string) => rawPolicy(await stores.raws.get(id));
    const wiki = async (page: WikiRecord) => {
      // Continue traversing after a verified restriction so missing and malformed roots still fail integrity checks.
      await assertWikiSourcesAllowed(
        stores.wiki,
        {
          async get(id) {
            const record = await stores.raws.get(id);
            if (!record) return;
            rawPolicy(record);
            return { ...record, origin: undefined };
          },
        },
        page,
      );
    };
    const wikiId = async (id: string) => {
      const page = await stores.wiki.get(id);
      if (!page) throw new Error('Wiki source unavailable');
      await wiki(page);
    };
    const work = async (ids: string[]) => {
      for (const id of new Set(ids)) await raw(id);
    };
    const links = async (refs: Blueprint['links']) => {
      for (const id of new Set(refs.rawIds)) await raw(id);
      for (const id of new Set(refs.wikiIds)) await wikiId(id);
      for (const id of new Set(refs.workItemIds)) await work((await stores.work.get(id)).rawIds);
    };
    const check = () => restricted;
    return { rawPolicy, wiki, wikiId, work, links, check };
  }

  return {
    raw: (id: string) =>
      inspect(
        () => stores.raws.get(id),
        async (record) => {
          const check = lineage();
          check.rawPolicy(record);
          return check.check();
        },
      ),
    wiki: (id: string) =>
      inspect(
        () => stores.wiki.get(id),
        async (page) => {
          const check = lineage();
          await check.wiki(page);
          return check.check();
        },
      ),
    work: (id: string) =>
      inspect(
        () => stores.work.get(id),
        async ({ rawIds }) => {
          const check = lineage();
          await check.work(rawIds);
          return check.check();
        },
      ),
    blueprint: (id: string) => {
      const check = lineage();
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
            rawIds: [...b.links.rawIds, ...b.pains.flatMap(({ evidence }) => (evidence ? [evidence.rawId] : []))],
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
