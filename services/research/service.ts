import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { assertFormalWriteAllowed } from '../automation/context.ts';
import { shanghaiDate } from '../news/service.ts';
import { JSON_SCAN_BUDGET, readJsonRecord, SerialQueue, StorageError, writeJsonAtomic } from '../storage/files.ts';
import type { WorkspaceStore } from '../workspaces/store.ts';
import { refKey } from '../workspaces/validation.ts';
import {
  buildEvent,
  catalogue,
  groupEvents,
  rankEvents,
  windowDates,
  type Evidence,
  type GroupedEvent,
  type NewsReader,
} from './catalog.ts';
import { prepareResearch, researchMarkdown, researchTitle } from './compose.ts';
import {
  fingerprint,
  initialRevision,
  isResearchRecord,
  researchFile,
  type ReducedEvent,
  type ResearchRecord,
  type StoredDraft,
} from './record.ts';
import type {
  ResearchCommandInput,
  ResearchDraft,
  ResearchDraftSummary,
  ResearchEvent,
  ResearchHeadline,
  ResearchHeadlines,
  ResearchPreview,
  ResearchPreviewRequest,
  ResearchView,
} from './types.ts';

export type ResearchDependencies = {
  root: string;
  news: NewsReader;
  spaces: Pick<WorkspaceStore, 'get'>;
  clock?: () => Date;
};
const headline = ({ id, title, date }: ResearchHeadline): ResearchHeadline => ({ id, title, date });
const publicEvent = ({
  id,
  title,
  date,
  themes,
  citations,
  independentSources,
  workMatch,
}: GroupedEvent): ResearchEvent => ({
  id,
  title,
  date,
  themes,
  citations,
  independentSources,
  ...(workMatch ? { workMatch } : {}),
});
const reducedMatch = (event: GroupedEvent, reduced: ReducedEvent) =>
  event.id === reduced.id ||
  reduced.signatures.some(
    (signature) =>
      event.signatures.includes(signature) &&
      (signature.startsWith('u') || Math.abs(Date.parse(event.date) - Date.parse(reduced.date)) <= 3 * 86_400_000),
  );
const conflict = (message: string) => new StorageError('RESEARCH_CONFLICT', message, 409);

function restoreGroups(draft: StoredDraft, index: Map<string, Evidence>): GroupedEvent[] | undefined {
  const groups: GroupedEvent[] = [];
  for (const group of draft.groups) {
    const entries: Evidence[] = [];
    for (const source of group.sources) {
      const entry = index.get(refKey(source.ref));
      if (entry?.fingerprint !== source.fingerprint) return undefined;
      entries.push(entry);
    }
    groups.push(buildEvent(group.id, entries));
  }
  return groups;
}

export class ResearchService {
  private readonly queue = new SerialQueue();
  private readonly file: string;
  private readonly clock: () => Date;

  constructor(private readonly deps: ResearchDependencies) {
    this.file = path.join(deps.root, researchFile);
    this.clock = deps.clock ?? (() => new Date());
  }

  today(): string {
    return shanghaiDate(this.clock());
  }

  private async read(): Promise<ResearchRecord> {
    return (
      (await readJsonRecord(this.deps.root, this.file, isResearchRecord)) ?? {
        schemaVersion: 1,
        revision: initialRevision,
        followedThemes: [],
        reduced: [],
        drafts: [],
        operations: [],
      }
    );
  }

  private async workText(spaceId?: string): Promise<string | undefined> {
    if (!spaceId) return undefined;
    const work = await this.deps.spaces.get(spaceId);
    // A space's displayed title can come directly from an attached source.
    if (work.blocked || work.sources.some((source) => !source.sendable || source.unavailable)) return undefined;
    return `${work.title}\n${work.draft.body}\n${work.draft.questions}`;
  }

  private async project(record: ResearchRecord, date: string, workText?: string): Promise<ResearchView> {
    const dates = windowDates(date);
    const primary = await catalogue(this.deps.news, dates);
    const draftDates = [
      ...new Set(
        record.drafts.flatMap((draft) => draft.groups.flatMap((group) => group.sources.map(({ ref }) => ref.date))),
      ),
    ].filter((value) => !dates.includes(value));
    const extra = await catalogue(this.deps.news, draftDates);
    const evidence = new Map([...primary.evidence, ...extra.evidence]);
    const events = rankEvents(groupEvents(primary), record.followedThemes, workText);
    const drafts: ResearchDraftSummary[] = record.drafts.map((draft) => {
      const { id, savedAt } = draft;
      const groups = restoreGroups(draft, evidence);
      if (!groups) return { id, status: 'unavailable' };
      return {
        id,
        status: 'ready',
        savedAt,
        kind: draft.request.kind,
        title: researchTitle(draft.request, groups[0].title, groups.length),
      };
    });
    return {
      date,
      startDate: dates.at(-1)!,
      revision: record.revision,
      followedThemes: record.followedThemes,
      events: events.filter((event) => !record.reduced.some((item) => reducedMatch(event, item))).map(publicEvent),
      reducedEvents: record.reduced.map((item) => {
        const live = events.find((event) => reducedMatch(event, item));
        return { id: item.id, title: live?.title ?? '已减少的资讯', date: live?.date ?? item.date };
      }),
      drafts,
      issues: primary.issues,
    };
  }

  async get(date: string, spaceId?: string): Promise<ResearchView> {
    const [record, workText] = await Promise.all([this.read(), this.workText(spaceId)]);
    return this.project(record, date, workText);
  }

  async headlines(date: string): Promise<ResearchHeadlines> {
    const [record, current] = await Promise.all([this.read(), catalogue(this.deps.news, windowDates(date))]);
    const recommendations = rankEvents(groupEvents(current), record.followedThemes).filter(
      (event) => !record.reduced.some((item) => reducedMatch(event, item)),
    );
    return { date, headlines: recommendations.slice(0, 3).map(headline) };
  }

  private async prepare(request: ResearchPreviewRequest) {
    const dates = windowDates(request.date);
    const primary = await catalogue(this.deps.news, dates);
    const start = dates.at(-1)!;
    if (request.kind === 'weekly') {
      for (const [key, entry] of primary.evidence) {
        const { publishedDay, publishedMonth } = entry;
        if (
          (publishedDay && (publishedDay < start || publishedDay > request.date)) ||
          (publishedMonth && (publishedMonth < start.slice(0, 7) || publishedMonth > request.date.slice(0, 7)))
        )
          primary.evidence.delete(key);
      }
    }
    const events = rankEvents(groupEvents(primary), []);
    const selected =
      request.kind === 'deep'
        ? request.eventIds.flatMap((id) => {
            const event = events.find((item) => item.id === id);
            return event ? [event] : [];
          })
        : events;
    if (request.kind === 'deep' && selected.length !== request.eventIds.length)
      throw conflict('所选资讯已经变化，请刷新并重新选择。');
    if (!selected.length) throw conflict('本期还没有可用于研究的公开资讯。');
    return prepareResearch(request, selected, primary.issues);
  }

  async preview(request: ResearchPreviewRequest): Promise<ResearchPreview> {
    return (await this.prepare(request)).preview;
  }

  async command(input: ResearchCommandInput): Promise<ResearchView> {
    assertFormalWriteAllowed();
    const { revision, operationId, date, spaceId, command } = input;
    const digest = fingerprint([revision, date, spaceId ?? null, command]);
    const workText = await this.workText(spaceId);
    const updated = await this.queue.run(async () => {
      const record = await this.read();
      const existing = record.operations.find((entry) => entry.id === operationId);
      if (existing) {
        if (existing.digest !== digest) throw conflict('此操作 ID 已用于其他请求。');
        return record;
      }
      if (revision !== record.revision) throw conflict('资讯研究记录已经更新，请刷新后重试。');
      switch (command.type) {
        case 'follow':
          if (!record.followedThemes.includes(command.theme)) record.followedThemes.push(command.theme);
          break;
        case 'unfollow':
          record.followedThemes = record.followedThemes.filter((theme) => theme !== command.theme);
          break;
        case 'reduce': {
          const events = groupEvents(await catalogue(this.deps.news, windowDates(date)));
          const event = events.find((item) => item.id === command.eventId);
          if (!event) throw conflict('该资讯已经变化，请刷新后重试。');
          if (!record.reduced.some((item) => reducedMatch(event, item)))
            record.reduced.push({ id: event.id, date: event.date, signatures: event.signatures });
          break;
        }
        case 'restore': {
          record.reduced = record.reduced.filter((item) => item.id !== command.eventId);
          break;
        }
        case 'save': {
          if (command.request.date !== date) throw conflict('资讯期次已变化，请重新预览。');
          const { preview, snapshot } = await this.prepare(command.request);
          if (preview.proof !== command.proof) throw conflict('引用内容已变化，请重新预览后保存。');
          record.drafts.unshift({ ...snapshot, id: operationId, savedAt: this.clock().toISOString() });
          break;
        }
        case 'delete': {
          record.drafts = record.drafts.filter((item) => item.id !== command.draftId);
          break;
        }
      }
      record.revision = randomUUID();
      record.operations.push({ id: operationId, digest });
      if (Buffer.byteLength(`${JSON.stringify(record, null, 2)}\n`) > JSON_SCAN_BUDGET.fileBytes)
        throw new StorageError('RESEARCH_STORAGE_LIMIT', '资讯研究记录已达存储上限。请删除不需要的草稿。', 409);
      await writeJsonAtomic(this.file, record);
      return record;
    });
    return this.project(updated, date, workText);
  }

  async draft(id: string): Promise<ResearchDraft> {
    const record = await this.read();
    const stored = record.drafts.find((draft) => draft.id === id);
    if (!stored) throw new StorageError('RESEARCH_NOT_FOUND', '没有找到这份研究草稿。', 404);
    const sourceCatalogue = await catalogue(this.deps.news, windowDates(stored.request.date));
    const groups = restoreGroups(stored, sourceCatalogue.evidence);
    if (!groups) throw conflict('原始引用已变化或无法读取，无法查看或导出这份草稿。');
    return {
      id,
      savedAt: stored.savedAt,
      preview: prepareResearch(stored.request, groups, sourceCatalogue.issues).preview,
    };
  }

  async markdown(id: string): Promise<string> {
    return researchMarkdown((await this.draft(id)).preview);
  }
}
