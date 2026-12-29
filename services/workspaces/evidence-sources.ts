import { createHash } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { listMeetingIds } from '../meeting/meeting-catalog.ts';
import { withMeetingMinuteItems } from '../meeting/meeting-minutes.ts';
import { capabilities } from '../meeting/policy.ts';
import { customerIdentity, memoryCustomerClues } from '../memory/customer.ts';
import { SOURCE_TYPES, type RawStore } from '../raw/store.ts';
import { storedScope } from '../search/knowledge-retrieval.ts';
import { isUuid } from '../storage/record-validators.ts';
import { knowledgeRoots } from '../wiki/source-lineage.ts';
import { wikiPageIdFromFilename } from '../wiki/store.ts';
import type { VisibilityLineageObserver } from '../workspace/visibility.ts';
import { workItemAllRawIds } from '../work-items/types.ts';
import type { EvidenceDoc } from './evidence-types.ts';
import { createSourceReader, spaceRefKey, type SpaceSourceDependencies } from './sources.ts';
import type { SpaceRef } from './types.ts';

export type EvidenceSources = SpaceSourceDependencies & { raws: Pick<RawStore, 'root' | 'scanIds'> };
type Part = {
  names: Set<string>;
  confirmed: Set<string>;
  uncertain: boolean;
  unconfirmed: boolean;
  roots: string[];
  fingerprint: string;
};
type ReadEvidence =
  | (Part & {
      status: 'read';
      docs: EvidenceDoc[];
      historyCustomer?: string;
    })
  | (Part & { status: 'link' })
  | { status: 'missing' | 'restricted' | 'failed' };

export const evidenceDigest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// Placeholder labels may occur in many unrelated records. They never establish a shared customer.
const unknownCustomers = new Set(
  (
    '待确认 未确认 待定 待核实 待填写 待补充 未知 无 未填 未填写 不详 未详 暂无 不明 匿名 未提供 未注明 未说明 未命名 未指定 暂缺 缺失 保密 脱敏 已脱敏 不适用 客户 其他客户 ' +
    'tbc unknown unspecified unassigned unnamed unavailable undisclosed anonymous anonymized anonymised redacted none null nil missing pending'
  ).split(' '),
);
const maskedCustomer =
  /^(?:某+(?:位|个|家)?(?:客户|合作方|合作伙伴|经销商|公司|企业|厂商|集团)|(?:(?:客户|合作方|经销商|公司)[ _.-]*)?[甲乙丙丁戊己庚辛壬癸]|(?:客户|合作方|经销商|公司)[ _.-]*[a-z]|x{2,}|t[. ]?b[. ]?d\.?|n[. ]?a\.?|not[ _.-]+(?:applicable|available|provided|known|specified|set|disclosed)|(?:customer|client|partner|distributor|company)(?:[ _.-]+(?:[a-z]|x{2,}))?|(?:a|some|unknown|anonymous)[ _.-]+(?:customer|client|partner|company))$/u;
const placeholderCustomer = (name: string) => unknownCustomers.has(name) || maskedCustomer.test(name);

export function evidenceCustomerClues(text: string) {
  const clues = memoryCustomerClues(text);
  const names = new Set([...clues.names].filter((name) => !placeholderCustomer(name)));
  return { names, uncertain: clues.uncertain, unconfirmed: names.size !== clues.names.size };
}

function part(
  value: unknown,
  roots: string[],
  body: readonly string[],
  metadata: readonly string[],
  customer?: string,
): Part {
  const confirmed = new Set<string>();
  let uncertain = false;
  let unconfirmed = false;
  for (const text of body) {
    const clues = evidenceCustomerClues(text);
    uncertain ||= clues.uncertain;
    unconfirmed ||= clues.unconfirmed;
    for (const name of clues.names) confirmed.add(name);
  }
  if (customer) {
    const name = customerIdentity(customer);
    if (!name) uncertain = true;
    else if (placeholderCustomer(name)) unconfirmed = true;
    else confirmed.add(name);
  }
  const names = new Set(confirmed);
  for (const text of metadata) {
    const clues = evidenceCustomerClues(text);
    uncertain ||= clues.uncertain;
    unconfirmed ||= clues.unconfirmed;
    for (const name of clues.names) names.add(name);
  }
  return { names, confirmed, uncertain, unconfirmed, roots, fingerprint: evidenceDigest(value) };
}

function visibleStatus(status: 'missing' | 'restricted' | 'unavailable'): ReadEvidence {
  return { status: status === 'unavailable' ? 'failed' : status };
}

export function createEvidenceSources(deps: EvidenceSources) {
  const { visibility, raws } = deps;
  const fallback = createSourceReader(deps, true);

  async function read(ref: SpaceRef, attached: boolean): Promise<ReadEvidence> {
    const key = spaceRefKey(ref);
    const { id, kind } = ref;
    const parts = new Map<string, Part>();
    const manualWikiIds = new Set<string>();
    let legacyMeeting = false;
    const observer: VisibilityLineageObserver = {
      async raw(raw, root, rawId) {
        if (
          raw.id !== rawId ||
          rawId !== rawId.toLowerCase() ||
          !isUuid(rawId) ||
          !SOURCE_TYPES.includes(raw.sourceType)
        )
          throw new Error('Invalid evidence Raw identity');
        if (raw.sourceType === 'meeting') {
          legacyMeeting = true;
          return;
        }
        const refKey = spaceRefKey({ kind: 'raw', id: rawId });
        if (parts.has(refKey)) return;
        const scope = await storedScope({ root }, rawId);
        const entity = scope?.scopeType === 'customer_project' ? scope.entityRef?.normalize('NFKC').trim() : undefined;
        const named = entity?.match(/^(?:客户|经销商)\s*:?\s*(.+)$/u)?.[1];
        const customer = scope?.confirmed && entity && !/^(?:项目|品牌)/u.test(entity) ? (named ?? entity) : undefined;
        parts.set(
          refKey,
          part(
            [raw, scope ?? null],
            [refKey],
            [raw.body],
            [raw.title, raw.sourceName, ...raw.tags, ...(named && !customer ? [`客户：${named}`] : [])],
            customer,
          ),
        );
      },
      wiki(page, pageId) {
        if (page.id !== pageId) throw new Error('Invalid evidence Wiki identity');
        const refKey = spaceRefKey({ kind: 'wiki', id: pageId });
        if (parts.has(refKey)) return;
        const { manualWikiIds: manual } = knowledgeRoots(page);
        manual.filter((id) => id !== pageId).forEach((id) => manualWikiIds.add(id));
        parts.set(
          refKey,
          part(page, manual.includes(pageId) ? [refKey] : [], [page.body], [page.title, ...page.tags, ...page.aliases]),
        );
      },
      work(work) {
        const refKey = spaceRefKey({ kind: 'work', id: work.id });
        if (parts.has(refKey)) return;
        const body = [
          work.feedback,
          ...Object.values(work.analysis ?? {}),
          work.nextStep,
          ...work.history.map(({ body }) => body),
          ...work.screenshots.map(({ note }) => note),
        ].filter((value): value is string => Boolean(value));
        parts.set(
          refKey,
          part(
            work,
            workItemAllRawIds(work).length ? [] : [refKey],
            body,
            [work.title, work.reportDraft ?? ''],
            work.customer,
          ),
        );
      },
    };
    const draft = (title: string, label: string, body: string, date: string | null | undefined, version = '') => ({
      ref,
      title,
      label,
      body,
      date: date ?? '',
      version,
      attached,
    });
    let docs: Omit<EvidenceDoc, 'roots' | 'fingerprint'>[] = [];
    try {
      switch (kind) {
        case 'raw': {
          const current = await visibility.raw(id, observer);
          if (current.status !== 'visible') return visibleStatus(current.status);
          if (legacyMeeting) return { status: 'restricted' };
          const { title, body, publishedAt, importedAt, bodyRevision } = current.value;
          docs = [
            draft(title, '原始资料', body, publishedAt ?? importedAt, bodyRevision ? `正文修订 ${bodyRevision}` : ''),
          ];
          break;
        }
        case 'wiki': {
          const current = await visibility.wiki(id, observer);
          if (current.status !== 'visible') return visibleStatus(current.status);
          const { title, body, updated, created, revision } = current.value;
          docs = [draft(title, 'Wiki 整理资料', body, updated ?? created, revision ? `版本 ${revision}` : '')];
          break;
        }
        case 'work': {
          const current = await visibility.work(id, observer);
          if (current.status !== 'visible') return visibleStatus(current.status);
          const { title, feedback, analysis, nextStep, updatedAt, revision } = current.value;
          const body = [feedback, ...Object.values(analysis ?? {}), nextStep].filter(Boolean).join('\n\n');
          docs = [draft(title, '工作事项', body, updatedAt, `版本 ${revision}`)];
          break;
        }
        case 'blueprint': {
          const current = await visibility.blueprint(id, observer);
          if (current.status !== 'visible') return visibleStatus(current.status);
          const b = current.value;
          const fields = [
            b.oneLiner,
            ...Object.values(b.context),
            b.seed?.brief,
            b.vision.northStar,
            b.vision.targetScope,
            b.vision.outOfScope,
            ...b.pains.map(({ text }) => text),
            ...b.features.flatMap(({ description, businessRules, acceptanceCriteria }) => [
              description,
              ...(businessRules ?? []),
              ...(acceptanceCriteria ?? []),
            ]),
            ...(b.decisions ?? []).flatMap(({ title, rationale }) => [title, rationale]),
          ].filter((value): value is string => Boolean(value));
          parts.set(key, part(b, [], fields, [b.title]));
          docs = [draft(b.title, '产品构想', fields.join('\n\n'), b.updatedAt, `版本 ${b.revision}`)];
          break;
        }
        case 'meeting': {
          const current = await visibility.meeting(id);
          if (current.status !== 'visible') return visibleStatus(current.status);
          const meeting = current.value;
          const hasLink = Boolean(meeting.minutes_url || meeting.recording_url);
          const metadata = [meeting.title, meeting.description ?? ''];
          const customer = meeting.customer ?? undefined;
          const basis = [
            meeting.revision,
            meeting.confidentiality,
            meeting.storage_mode,
            meeting.local_storage_authorized,
            metadata,
            customer,
          ];
          const link = (): ReadEvidence => {
            const scope = part(basis, [], [], metadata, customer);
            return { ...scope, status: 'link', unconfirmed: scope.unconfirmed || !customer };
          };
          if (!capabilities(meeting).canImportMinutes)
            return meeting.storage_mode === 'cloud_index' && hasLink ? link() : { status: 'restricted' };
          const record = withMeetingMinuteItems(meeting);
          const active = new Map(
            record.imports.filter((version) => !version.is_archived).map((version) => [version.import_id, version]),
          );
          const bodies: string[] = [];
          const minutes = [];
          for (const item of record.minute_items) {
            if (item.is_deleted) continue;
            const version = active.get(item.current_version_id);
            if (!version || version.item_id !== item.item_id) return { status: 'failed' };
            const body = version.editable_minutes;
            bodies.push(body);
            minutes.push([item, version.import_id, version.version_no, version.original_sha256, body]);
            const edited = body !== version.imported_minutes ? ' · 已编辑' : '';
            const label = `会议纪要工作副本 · ${item.label}${edited}`;
            docs.push(draft(meeting.title, label, body, meeting.meeting_date, `版本 ${version.version_no}`));
          }
          if (!docs.length && hasLink) return link();
          parts.set(key, part([basis, minutes], [key], bodies, metadata, customer));
          break;
        }
        default: {
          const [{ source, dependencies, fingerprint, fullCustomers, uncertainCustomer }] = await fallback([ref]);
          if (source.unavailable) return { status: 'failed' };
          if (!source.sendable) return { status: 'restricted' };
          for (const dependency of dependencies) {
            const state = await read(dependency, attached);
            if (state.status !== 'read') return state;
            parts.set(spaceRefKey(dependency), state);
          }
          const body = source.original?.text.split('\n').slice(1).join('\n') ?? '';
          const self = part(fingerprint, [], [body], [source.title]);
          for (const name of fullCustomers) {
            if (placeholderCustomer(name)) self.unconfirmed = true;
            else self.names.add(name);
          }
          self.uncertain ||= uncertainCustomer;
          parts.set(key, self);
          const label = kind === 'news' ? '本机资讯摘录' : kind === 'weekly' ? '周计划事项' : '日程';
          docs = [draft(source.title, label, body, kind === 'news' ? ref.date : undefined)];
        }
      }
      // Visibility follows derivation Wiki references. Also verify explicitly recorded manual roots.
      for (const manualId of manualWikiIds) {
        if (parts.has(spaceRefKey({ kind: 'wiki', id: manualId }))) continue;
        const current = await visibility.wiki(manualId, observer);
        if (current.status !== 'visible') return visibleStatus(current.status);
      }
      if (legacyMeeting) return { status: 'restricted' };
      if (!parts.has(key)) return { status: 'failed' };
      const names = new Set([...parts.values()].flatMap(({ names }) => [...names]));
      const confirmed = new Set([...parts.values()].flatMap(({ confirmed }) => [...confirmed]));
      const uncertain = names.size > 1 || [...parts.values()].some(({ uncertain }) => uncertain);
      const unconfirmed = [...parts.values()].some(({ unconfirmed }) => unconfirmed);
      const rootParts = [...parts.values()].filter(({ roots }) => roots.length);
      const roots = [...new Set(rootParts.flatMap(({ roots }) => roots))].sort();
      const [customer] = confirmed;
      const historyCustomer =
        !uncertain &&
        !unconfirmed &&
        customer &&
        rootParts.length &&
        rootParts.every(({ confirmed }) => confirmed.has(customer))
          ? customer
          : undefined;
      const fingerprint = evidenceDigest([...parts].map(([key, item]) => [key, item.fingerprint]).sort());
      return {
        status: 'read',
        names,
        confirmed,
        uncertain,
        unconfirmed,
        roots,
        fingerprint,
        historyCustomer,
        docs: docs
          .filter(({ body }) => body.trim())
          .map((doc) => ({ ...doc, roots: roots.length ? roots : [key], fingerprint })),
      };
    } catch {
      return { status: 'failed' };
    }
  }

  async function historyRefs() {
    const root = raws.root;
    const settled = await Promise.allSettled([
      raws.scanIds(),
      readdir(path.join(root, 'knowledge', 'wiki')).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
        return [] as string[];
      }),
      listMeetingIds({
        root,
        base: path.join(root, 'meetings'),
        records: path.join(root, 'meetings', 'records'),
        catalogFile: path.join(root, 'meetings', 'catalog.json'),
      }),
    ]);
    const [raw, wiki, meetings] = settled;
    const refs: SpaceRef[] = [
      ...(raw.status === 'fulfilled'
        ? raw.value.filter((id) => isUuid(id) && id === id.toLowerCase()).map((id) => ({ kind: 'raw' as const, id }))
        : []),
      ...(wiki.status === 'fulfilled'
        ? wiki.value.flatMap((name) => {
            const id = wikiPageIdFromFilename(name);
            return id && name === id + '.md' ? [{ kind: 'wiki' as const, id }] : [];
          })
        : []),
      ...(meetings.status === 'fulfilled' ? meetings.value.map((id) => ({ kind: 'meeting' as const, id })) : []),
    ];
    refs.sort((a, b) => spaceRefKey(a).localeCompare(spaceRefKey(b)));
    return { refs, failed: settled.some(({ status }) => status === 'rejected') };
  }

  return { read, historyRefs };
}
