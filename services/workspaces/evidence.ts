import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { isRecord } from '../storage/record-validators.ts';
import { rankEvidence } from './evidence-match.ts';
import {
  createEvidenceSources,
  evidenceCustomerClues,
  evidenceDigest,
  type EvidenceSources,
} from './evidence-sources.ts';
import type { EvidenceDoc, EvidenceItem, EvidenceRequest, EvidenceResult } from './evidence-types.ts';
import { readWorkspace } from './record.ts';
import { spaceRefKey } from './sources.ts';
import type { WorkspaceStore } from './store.ts';
import { emptyQuestionText, type SpaceMessage } from './types.ts';
import { invalid, spaceUuid } from './validation.ts';

const opaque = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/u.test(value);

function evidenceRequest(value: unknown): EvidenceRequest {
  if (!isRecord(value)) invalid('查找依据的请求无效。');
  const { step, proof, key } = value;
  const revision = spaceUuid(value.revision);
  const turnId = spaceUuid(value.turnId);
  const fields = Object.keys(value);
  const extra = fields.filter((field) => !['step', 'revision', 'turnId'].includes(field));
  if ((step === 'hint' || step === 'manual') && !extra.length) return { step, revision, turnId };
  if ((step === 'open' || step === 'follow') && extra.length === 1 && extra[0] === 'proof' && opaque(proof))
    return { step, revision, turnId, proof };
  if (step === 'resume' && extra.length === 1 && extra[0] === 'key' && opaque(key))
    return { step, revision, turnId, key };
  return invalid('查找依据的请求无效。');
}

function ordinaryTurns(messages: SpaceMessage[]) {
  return messages.filter((message, index): message is Extract<SpaceMessage, { role: 'user' }> => {
    if (
      message.role !== 'user' ||
      !message.text.trim() ||
      message.text === emptyQuestionText ||
      (message.localMode && message.localMode !== 'fit')
    )
      return false;
    const reply = messages[index + 1];
    return reply?.role !== 'assistant' || (reply.mode === 'discuss' && !reply.selection && !reply.recapIds);
  });
}

export function createWorkspaceEvidence(root: string, spaces: Pick<WorkspaceStore, 'get'>, deps: EvidenceSources) {
  const sources = createEvidenceSources(deps);
  const secret = randomBytes(32);
  type Reading = Awaited<ReturnType<typeof sources.read>>;

  return async function workspaceEvidence(spaceId: string, value: unknown): Promise<EvidenceResult> {
    const id = spaceUuid(spaceId);
    const request = evidenceRequest(value);
    const checking = request.step === 'open' || request.step === 'follow';
    const unavailable = (kind: 'empty' | 'failed' | 'link' = 'empty'): EvidenceResult => ({
      kind: checking ? 'changed' : request.step === 'manual' ? kind : 'empty',
    });
    try {
      const record = await readWorkspace(root, id);
      if (!record || record.revision !== request.revision) return { kind: 'changed' };
      const ordinary = ordinaryTurns(record.messages);
      if (ordinary.at(-1)?.id !== request.turnId) return { kind: 'changed' };
      const view = await spaces.get(id);
      if (view.revision !== record.revision) return { kind: 'changed' };
      if (view.blocked) {
        if (request.step !== 'manual') return unavailable();
        const states = await Promise.all(record.refs.map((ref) => sources.read(ref, true)));
        return unavailable(states.some(({ status }) => status === 'failed') ? 'failed' : 'empty');
      }

      const currentRefs = new Map(record.refs.map((ref) => [spaceRefKey(ref), { ref, attached: true }]));
      const guards = record.messages.flatMap((message) =>
        message.role === 'assistant' && message.lineage ? [message.lineage] : [],
      );
      for (const guard of guards) {
        for (const { ref } of guard.sources) {
          const key = spaceRefKey(ref);
          if (!currentRefs.has(key)) currentRefs.set(key, { ref, attached: false });
        }
      }
      const current = new Map<string, Reading>();
      for (const [key, { ref, attached }] of currentRefs) {
        current.set(key, await sources.read(ref, attached));
      }
      const fixedNames = new Set<string>();
      let uncertainDiscussion = false;
      let unconfirmedDiscussion = false;
      for (const { text } of ordinary) {
        const clues = evidenceCustomerClues(text);
        uncertainDiscussion ||= clues.uncertain;
        unconfirmedDiscussion ||= clues.unconfirmed;
        for (const name of clues.names) fixedNames.add(name);
      }
      const nameKey = (name: string) => createHash('sha256').update(name).digest('hex');
      const known = new Set([...fixedNames].map(nameKey));
      const historic = new Set(guards.flatMap(({ customer }) => (customer ? [customer] : [])));
      const confirmed = new Set(fixedNames);
      const observed = new Set(fixedNames);
      const readableNames = new Set(fixedNames);
      let failed = false;
      let link = false;
      let uncertainScope = uncertainDiscussion || unconfirmedDiscussion;
      for (const state of current.values()) {
        failed ||= state.status === 'failed';
        link ||= state.status === 'link';
        if (state.status !== 'read' && state.status !== 'link') {
          uncertainScope = true;
          continue;
        }
        uncertainScope ||= state.uncertain || state.unconfirmed;
        for (const name of state.names) {
          observed.add(name);
          if (state.status === 'read') readableNames.add(name);
        }
        for (const name of state.confirmed) confirmed.add(name);
      }
      const [customer] = confirmed;
      const scopes = new Set([...observed].map(nameKey));
      for (const key of historic) scopes.add(key);
      const historyCustomer = !uncertainScope && scopes.size === 1 && confirmed.size === 1 ? customer : undefined;
      for (const key of historic) known.add(key);
      const allowed = (state: Extract<Reading, { status: 'read' }>) => {
        if (state.uncertain) return false;
        if (!state.names.size) return true;
        if (uncertainDiscussion || known.size > 1 || (!known.size && readableNames.size > 1)) return false;
        return !known.size || [...state.names].every((name) => known.has(nameKey(name)));
      };
      const docs: EvidenceDoc[] = [];
      for (const [key, state] of current) {
        if (currentRefs.get(key)?.attached && state.status === 'read' && allowed(state)) docs.push(...state.docs);
      }
      if (historyCustomer) {
        const catalog = await sources.historyRefs();
        failed ||= catalog.failed;
        const refs = catalog.refs.filter((ref) => !currentRefs.has(spaceRefKey(ref)));
        for (let index = 0; index < refs.length; index += 4) {
          const candidates = await Promise.all(refs.slice(index, index + 4).map((ref) => sources.read(ref, false)));
          for (const state of candidates) {
            if (state.status === 'read' && state.historyCustomer === historyCustomer) docs.push(...state.docs);
          }
        }
      }

      const turns = ordinary.slice(-4).map(({ text }) => text);
      const match = rankEvidence(turns, docs);
      if (!match?.hits.length) return unavailable(failed ? 'failed' : link ? 'link' : 'empty');
      const seen = new Set<string>();
      const hits = match.hits
        .filter(({ index }) => {
          const doc = docs[index];
          if (doc.roots.some((root) => seen.has(root))) return false;
          doc.roots.forEach((root) => seen.add(root));
          return true;
        })
        .slice(0, 3);
      const first = hits[0];
      const core = docs[first.index];
      const coreQuote = core.body.slice(first.start, first.end);
      const guide = match.guide && {
        hint: match.guide.hint,
        impact: match.guide.impact,
        question: match.guide.question,
        resolved: match.guide.resolved,
      };
      const topic = match.guide?.topic ?? '';
      const key = evidenceDigest([id, topic, coreQuote.normalize('NFKC').replace(/\s+/gu, ' ').trim()]);
      const soleDerivedWiki = core.ref.kind === 'wiki' && !core.roots.includes(spaceRefKey(core.ref));
      const canHint = Boolean(guide?.hint?.trim()) && !guide?.resolved && !soleDerivedWiki;
      const resume = request.step === 'resume' && request.key === key && guide;
      const asHint = request.step === 'hint' || (request.step === 'resume' && !resume);
      if (asHint && !canHint) return { kind: 'empty' };
      if (request.step === 'follow' && !guide) return { kind: 'changed' };

      const latestView = await spaces.get(id);
      if (latestView.blocked || latestView.revision !== record.revision) return { kind: 'changed' };
      const selected = new Map(currentRefs);
      for (const { index } of hits) {
        const { ref, attached } = docs[index];
        selected.set(spaceRefKey(ref), { ref, attached });
      }
      for (const [sourceKey, { ref, attached }] of selected) {
        const previous = current.get(sourceKey);
        const expected =
          previous && 'fingerprint' in previous
            ? previous.fingerprint
            : hits.map(({ index }) => docs[index]).find((doc) => spaceRefKey(doc.ref) === sourceKey)?.fingerprint;
        const latest = await sources.read(ref, attached);
        const fingerprint = 'fingerprint' in latest ? latest.fingerprint : undefined;
        if (latest.status !== (previous?.status ?? 'read') || fingerprint !== expected) return { kind: 'changed' };
      }
      if ((await readWorkspace(root, id))?.revision !== record.revision) return { kind: 'changed' };

      const proof = createHmac('sha256', secret)
        .update(
          JSON.stringify([
            id,
            record.revision,
            request.turnId,
            turns,
            historyCustomer,
            key,
            match.guide,
            [...current].map(([key, state]) => [key, state.status, 'fingerprint' in state ? state.fingerprint : null]),
            hits.map(({ index, start, end }) => {
              const doc = docs[index];
              return [spaceRefKey(doc.ref), doc.attached, doc.fingerprint, start, end];
            }),
          ]),
        )
        .digest('hex');
      if (
        (request.step === 'open' || request.step === 'follow') &&
        !timingSafeEqual(Buffer.from(proof, 'hex'), Buffer.from(request.proof, 'hex'))
      )
        return { kind: 'changed' };
      if (asHint && guide) return { kind: 'hint', key, proof, hint: guide.hint };
      const items = hits.map(({ index, start, end }): EvidenceItem => {
        const { ref, title, label, date, version, attached, body } = docs[index];
        return {
          ref,
          title,
          label,
          date,
          version,
          attached,
          quote: body.slice(start, end),
          before: body.slice(Math.max(0, start - 120), start).replace(/^[\uDC00-\uDFFF]/u, ''),
          after: body.slice(end, end + 120).replace(/[\uD800-\uDBFF]$/u, ''),
        };
      });
      return {
        kind: 'details',
        key,
        proof,
        scope: items.every(({ attached }) => attached) ? 'current' : 'customer',
        items,
        ...(guide ? { guide } : {}),
      };
    } catch {
      return unavailable('failed');
    }
  };
}
