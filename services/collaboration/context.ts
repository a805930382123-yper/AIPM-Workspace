import { createHash } from 'node:crypto';
import { memoryCustomerClues } from '../memory/customer.ts';
import { fingerprint } from '../memory/context.ts';
import { StorageError } from '../storage/files.ts';
import { draftBasisMessages, readWorkspace } from '../workspaces/record.ts';
import {
  createSourceReader,
  spaceRefKey,
  workspaceSourceFingerprint,
  type SpaceSourceDependencies,
} from '../workspaces/sources.ts';
import type { WorkspaceStore } from '../workspaces/store.ts';
import type { CollaborationContext, CollaborationInput } from './types.ts';
import { conflict, forbidden } from './validation.ts';

const customerKey = (name: string) => createHash('sha256').update(name).digest('hex');

function collectCustomers(texts: string[], found: Set<string>) {
  for (const text of texts) {
    const clues = memoryCustomerClues(text);
    if (clues.uncertain) throw forbidden();
    for (const name of clues.names) found.add(customerKey(name));
  }
  if (found.size > 1) throw forbidden();
  return [...found][0] ?? null;
}

export function checkCustomer(texts: string[], customer: string | null) {
  const discovered = collectCustomers(texts, new Set());
  if (discovered && discovered !== customer) throw forbidden();
}

export function createCollaborationContext(
  root: string,
  spaces: Pick<WorkspaceStore, 'get'>,
  deps: SpaceSourceDependencies,
) {
  const readSources = createSourceReader(deps, true);

  async function snapshot(spaceId: string) {
    const view = await spaces.get(spaceId);
    if (view.blocked) throw forbidden();
    const stored = await readWorkspace(root, spaceId);
    if (!stored || stored.revision !== view.revision) throw conflict();
    const assistants = stored.messages.filter((message) => message.role === 'assistant');
    const refs = new Map(stored.refs.map((ref) => [spaceRefKey(ref), ref]));
    const all = new Map(refs);
    for (const { refs } of assistants) for (const ref of refs) all.set(spaceRefKey(ref), ref);
    const found = await readSources([...all.values()]).catch((error: unknown) => {
      if (error instanceof StorageError && error.code === 'SPACE_SOURCE_CONFLICT') throw forbidden();
      throw error;
    });
    if (found.some(({ source, uncertainCustomer }) => source.unavailable || uncertainCustomer)) throw forbidden();
    const byRef = new Map(found.map((entry) => [spaceRefKey(entry.source.ref), entry]));
    for (const message of assistants) {
      if (!message.lineage) throw forbidden();
      for (const { ref, customer, dependencies } of message.lineage.sources) {
        const current = byRef.get(spaceRefKey(ref));
        if (
          !current?.source.sendable ||
          customer !== (current.customers[0] ? customerKey(current.customers[0]) : undefined) ||
          fingerprint(dependencies.map(spaceRefKey).sort()) !==
            fingerprint(current.dependencies.map(spaceRefKey).sort())
        ) {
          throw forbidden();
        }
      }
    }

    // As in P4, classify full material and older lineage together. History is only a scope guard.
    const ownNotes = stored.messages.flatMap((message, index) =>
      message.role === 'user' && stored.messages[index + 1]?.role !== 'assistant' ? [message.text] : [],
    );
    const known = new Set(
      found
        .filter(({ source }) => source.sendable)
        .flatMap(({ customers, fullCustomers }) => [...customers, ...fullCustomers].map(customerKey)),
    );
    for (const { lineage } of assistants) if (lineage?.customer) known.add(lineage.customer);
    const customer = collectCustomers(
      [stored.title ?? '', stored.draft.body, stored.draft.questions, ...ownNotes],
      known,
    );
    if (
      found.some(
        ({ source, customers }) => !source.sendable && customers.some((name) => customerKey(name) !== customer),
      )
    ) {
      throw forbidden();
    }
    const scopeVersion = fingerprint([
      stored.revision,
      customer,
      found.map(({ source, fingerprint, dependencies }) => [
        spaceRefKey(source.ref),
        source.sendable,
        fingerprint,
        dependencies,
      ]),
    ]);
    return { view, stored, refs, byRef, customer, scopeVersion, lastNote: ownNotes.at(-1) };
  }

  function select(current: Awaited<ReturnType<typeof snapshot>>, input: CollaborationInput, checkAdopted: boolean) {
    const { stored, refs, byRef, lastNote } = current;
    const customer = collectCustomers([input.text], new Set(current.customer ? [current.customer] : []));
    const selected = input.refs.map((ref) => {
      const key = spaceRefKey(ref);
      const entry = byRef.get(key);
      if (!refs.has(key) || !entry?.source.sendable) throw forbidden();
      return entry;
    });
    if (checkAdopted && (input.useDraft || input.useQuestions)) {
      const choices = new Set(input.refs.map(spaceRefKey));
      for (const assistant of draftBasisMessages(stored, input.useDraft)) {
        if (!assistant.refs.length) continue;
        const lineage = assistant.lineage!;
        const basis = workspaceSourceFingerprint(
          lineage.customer ? [lineage.customer] : [],
          assistant.refs.map((ref) => {
            const key = spaceRefKey(ref);
            if (!choices.has(key)) throw forbidden();
            return byRef.get(key)!;
          }),
        );
        if (basis !== assistant.sourceFingerprint) {
          throw new StorageError(
            'COLLABORATION_ADOPTED_BASIS_CHANGED',
            '已采纳手稿的原始依据已变化或缺少完整核验记录。请基于当前资料重新生成，或手工填写已核实的本轮输入。',
            403,
          );
        }
      }
    }
    const context: CollaborationContext = {
      input: input.text,
      perspectives: input.perspectives,
      ...(input.useLastNote && lastNote !== undefined ? { lastNote } : {}),
      ...(input.useDraft ? { draft: stored.draft.body } : {}),
      ...(input.useQuestions ? { questions: stored.draft.questions } : {}),
      materials: selected.map(({ source: { ref, title, excerpt } }) => ({ ref, title, excerpt })),
    };
    const sourceDigest = fingerprint(
      selected.map(({ source, fingerprint: version, dependencies }) => [
        source.ref,
        source.title,
        source.excerpt,
        version,
        dependencies.map(spaceRefKey),
      ]),
    );
    const inputDigest = fingerprint([context.input, context.lastNote, context.draft, context.questions]);
    return { context, inputDigest, sourceDigest, customer };
  }

  return { snapshot, select };
}
