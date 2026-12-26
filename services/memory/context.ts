import { createHash } from 'node:crypto';
import { normalizeScopeText } from '../search/knowledge-retrieval.ts';
import { StorageError } from '../storage/files.ts';
import { readWorkspace } from '../workspaces/record.ts';
import { createSourceReader, spaceRefKey, type SpaceSourceDependencies } from '../workspaces/sources.ts';
import type { WorkspaceStore } from '../workspaces/store.ts';
import type { SpaceRef } from '../workspaces/types.ts';
import { customerIdentity, memoryCustomerClues } from './customer.ts';
import type { MemoryRecord, StoredExperience } from './record.ts';
import type { MemoryScope } from './types.ts';
import { isProductName } from './validation.ts';

type Source = Awaited<ReturnType<ReturnType<typeof createSourceReader>>>[number];
type Scope = MemoryScope & { key: string };
export type MemorySpace = {
  id: string;
  blocked: boolean;
  scope: Scope | null;
  sources: Source[];
  notes: string[];
  customers: string[];
};

const unavailableSpace = (id: string): MemorySpace => ({
  id,
  blocked: true,
  scope: null,
  sources: [],
  notes: [],
  customers: [],
});
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export const fingerprint = (value: unknown) => hash(JSON.stringify(value));
const customerKey = (label: string) => hash(normalizeScopeText(label));

export function sameScope(current: Scope | null, stored: StoredExperience['scope']) {
  return current?.kind === stored.kind && current.key === stored.key;
}

export function isExperienceTextAllowed(text: string, scope: Scope) {
  const { names, uncertain } = memoryCustomerClues(text);
  return !uncertain && [...names].every((name) => scope.kind === 'customer' && scope.key === customerKey(name));
}

export function createMemoryContext(root: string, spaces: Pick<WorkspaceStore, 'get'>, deps: SpaceSourceDependencies) {
  const readSources = createSourceReader(deps);

  async function readMaterial({ kind, id }: SpaceRef) {
    // The callers supply only sendable sources and their lineage. Inspect the full materials
    // through the same visibility boundary before classifying text outside the P2 excerpt.
    switch (kind) {
      case 'raw': {
        const state = await deps.visibility.raw(id);
        if (state.status !== 'visible' || state.value.sourceType === 'meeting') return undefined;
        const { title, body, sourceName, tags, bodySha256, bodyRevision } = state.value;
        return { texts: [title, body, sourceName, ...tags], revision: [bodySha256, bodyRevision ?? 0] };
      }
      case 'wiki': {
        const state = await deps.visibility.wiki(id);
        if (state.status !== 'visible') return undefined;
        const { title, body, tags, aliases, revision } = state.value;
        return { texts: [title, body, ...tags, ...aliases], revision };
      }
      case 'work': {
        const state = await deps.visibility.work(id);
        if (state.status !== 'visible') return undefined;
        const { title, feedback, analysis, nextStep, revision } = state.value;
        return {
          texts: [title, feedback ?? '', ...Object.values(analysis ?? {}), nextStep ?? ''],
          revision,
        };
      }
      case 'blueprint': {
        const state = await deps.visibility.blueprint(id);
        if (state.status !== 'visible') return undefined;
        const { title, oneLiner, context, revision } = state.value;
        return { texts: [title, oneLiner, context.background, context.businessGoal], revision };
      }
      default:
        return { texts: [], revision: null };
    }
  }

  async function resolveSpace(id: string, record: MemoryRecord): Promise<MemorySpace> {
    const visible = await spaces.get(id);
    if (visible.blocked) return unavailableSpace(id);
    // The public workspace view deliberately strips lineage. Match it to that same checked revision.
    const stored = await readWorkspace(root, id);
    if (!stored || stored.revision !== visible.revision) return unavailableSpace(id);
    const guards = stored.messages.flatMap((message) =>
      message.role === 'assistant' && message.lineage ? [message.lineage] : [],
    );
    const refs = new Map(stored.refs.map((ref) => [spaceRefKey(ref), ref]));
    for (const guard of guards) {
      for (const { ref } of guard.sources) refs.set(spaceRefKey(ref), ref);
    }
    const found = await readSources([...refs.values()]).catch((error: unknown) => {
      if (error instanceof StorageError && error.code === 'SPACE_SOURCE_CONFLICT') return undefined;
      throw error;
    });
    if (!found || found.some(({ source }) => source.unavailable)) return unavailableSpace(id);

    // The context used by the workspace already verified the stored guards. Recheck the source
    // snapshot we will use here as well, because a source can change between those reads.
    const byRef = new Map(found.map((source) => [spaceRefKey(source.source.ref), source]));
    for (const guard of guards) {
      for (const { ref, customer, dependencies } of guard.sources) {
        const item = byRef.get(spaceRefKey(ref));
        if (
          !item?.source.sendable ||
          (item.customers[0] ? customerKey(item.customers[0]) : undefined) !== customer ||
          JSON.stringify(item.dependencies.map(spaceRefKey).sort()) !==
            JSON.stringify(dependencies.map(spaceRefKey).sort())
        )
          return unavailableSpace(id);
      }
    }
    const notes = stored.messages.flatMap((message) => (message.role === 'user' ? [message.text] : []));
    const names = new Set<string>();
    const materials = new Map<string, SpaceRef>();
    const texts = [stored.title ?? '', stored.draft.body, stored.draft.questions, ...notes];
    for (const { source, dependencies } of found) {
      if (!source.sendable) continue;
      texts.push(source.title, source.original?.text ?? '');
      for (const ref of [source.ref, ...dependencies]) materials.set(spaceRefKey(ref), ref);
    }
    for (const { source, customers } of found) {
      if (!source.sendable) continue;
      for (const label of customers) {
        const identity = customerIdentity(label);
        if (!identity) return unavailableSpace(id);
        names.add(identity);
      }
    }
    for (const material of await Promise.all([...materials.values()].map(readMaterial))) {
      if (!material) return unavailableSpace(id);
      texts.push(...material.texts);
    }
    for (const text of texts) {
      const clues = memoryCustomerClues(text);
      if (clues.uncertain) return unavailableSpace(id);
      for (const name of clues.names) names.add(name);
    }
    const known = new Map([...names].map((name) => [customerKey(name), name]));
    const keys = new Set([...known.keys(), ...guards.flatMap(({ customer }) => (customer ? [customer] : []))]);
    if (
      keys.size > 1 ||
      found.some(({ source, customers }) => !source.sendable && customers.some((name) => !keys.has(customerKey(name))))
    )
      return unavailableSpace(id);
    const [key] = keys;
    const product = record.products.find(({ spaceId }) => spaceId === id)?.label;
    const scope: Scope | null = key
      ? { kind: 'customer', key, label: known.get(key) ?? '当前合作方' }
      : isProductName(product)
        ? { kind: 'product', key: hash(normalizeScopeText(product)), label: product }
        : null;
    return {
      id,
      blocked: false,
      scope,
      sources: stored.refs.flatMap((ref) => {
        const line = byRef.get(spaceRefKey(ref));
        return line?.source.sendable ? [line] : [];
      }),
      notes,
      customers: [...names],
    };
  }

  async function evidence(base: Source, scope: Scope) {
    const current = await readSources([base.source.ref, ...base.dependencies]).catch((error: unknown) => {
      if (error instanceof StorageError && error.code === 'SPACE_SOURCE_CONFLICT') return [];
      throw error;
    });
    const [original] = current;
    if (!original || current.some(({ source }) => !source.sendable || source.unavailable)) return undefined;
    const basis = ({ source, customers, dependencies }: Source) => [
      spaceRefKey(source.ref),
      source.title,
      source.excerpt,
      source.original,
      customers,
      dependencies.map(spaceRefKey).sort(),
    ];
    if (fingerprint(basis(base)) !== fingerprint(basis(original))) return undefined;
    const materials = await Promise.all(current.map(({ source }) => readMaterial(source.ref)));
    for (const [index, { source, customers }] of current.entries()) {
      const material = materials[index];
      if (
        !material ||
        customers.some((label) => {
          const identity = customerIdentity(label);
          return !identity || scope.kind !== 'customer' || scope.key !== customerKey(identity);
        }) ||
        [source.title, source.original?.text ?? '', ...material.texts].some(
          (text) => !isExperienceTextAllowed(text, scope),
        )
      )
        return undefined;
    }
    return {
      source: { ref: original.source.ref, title: original.source.title },
      fingerprint: fingerprint(current.map((item, index) => [...basis(item), materials[index]?.revision])),
    };
  }

  return { resolveSpace, evidence };
}
