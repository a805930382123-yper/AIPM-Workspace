import { randomUUID } from 'node:crypto';
import { normalizeScopeText } from '../search/knowledge-retrieval.ts';
import { SerialQueue, StorageError } from '../storage/files.ts';
import { spaceRefKey, type SpaceSourceDependencies } from '../workspaces/sources.ts';
import type { WorkspaceStore } from '../workspaces/store.ts';
import { memoryCandidates } from './candidates.ts';
import { createMemoryContext, fingerprint, isExperienceTextAllowed, sameScope, type MemorySpace } from './context.ts';
import { experienceLimit, readMemory, writeMemory, type MemoryRecord, type StoredExperience } from './record.ts';
import type { MemoryCandidate, MemoryExperience, MemoryView } from './types.ts';
import { isPersonalText, memorySpaceId, readMemoryRequest } from './validation.ts';

function forbidden(): never {
  throw new StorageError('MEMORY_FORBIDDEN', '记忆条目或依据已变化、受限，或不属于当前工作范围。', 403);
}

function candidates(record: MemoryRecord, space: MemorySpace): MemoryCandidate[] {
  if (record.paused || space.blocked) return [];
  return memoryCandidates(space.notes).filter(
    ({ id, text }) =>
      !record.dismissed.includes(id) &&
      !record.preferences.some(
        (entry) => entry.candidateId === id || normalizeScopeText(entry.text) === normalizeScopeText(text),
      ),
  );
}

function inSpace(entry: StoredExperience, space: MemorySpace): boolean {
  return entry.originId === space.id || sameScope(space.scope, entry.scope);
}

export class MemoryStore {
  private readonly queue = new SerialQueue();
  private readonly context: ReturnType<typeof createMemoryContext>;

  constructor(
    private readonly root: string,
    spaces: Pick<WorkspaceStore, 'get'>,
    sources: SpaceSourceDependencies,
  ) {
    this.context = createMemoryContext(root, spaces, sources);
  }

  private lookup(record: MemoryRecord) {
    const spaces = new Map<string, Promise<MemorySpace>>();
    const evidence = new Map<string, ReturnType<typeof this.context.evidence>>();
    const load = (id: string) => {
      const current = spaces.get(id);
      if (current) return current;
      const lookup = this.context.resolveSpace(id, record);
      spaces.set(id, lookup);
      return lookup;
    };
    const proof = async (entry: StoredExperience, target: MemorySpace) => {
      if (!target.scope || !sameScope(target.scope, entry.scope) || !isExperienceTextAllowed(entry.text, target.scope))
        return undefined;
      const origin = await load(entry.originId).catch(() => undefined);
      if (!origin || !sameScope(origin.scope, entry.scope)) return undefined;
      const ref = spaceRefKey(entry.ref);
      const base = origin.sources.find(({ source }) => spaceRefKey(source.ref) === ref);
      if (!base) return undefined;
      const key = JSON.stringify([origin.id, ref]);
      let reading = evidence.get(key);
      if (!reading) {
        reading = this.context.evidence(base, target.scope);
        evidence.set(key, reading);
      }
      const verified = await reading;
      return verified?.fingerprint === entry.fingerprint ? verified.source : undefined;
    };
    return { load, proof };
  }

  private async project(record: MemoryRecord, spaceId?: string): Promise<MemoryView> {
    const view: MemoryView = {
      revision: record.revision,
      paused: record.paused,
      preferences: record.preferences
        .filter(({ text }) => isPersonalText(text))
        .map(({ id, text, paused, origin }) => ({ id, text, paused, origin })),
    };
    if (!spaceId) return view;

    const { load, proof } = this.lookup(record);
    const space = await load(spaceId);
    const scope = space.scope ? { kind: space.scope.kind, label: space.scope.label } : null;
    const experiences: MemoryExperience[] = [];
    for (const entry of record.experiences) {
      if (!inSpace(entry, space)) continue;
      const source = scope ? await proof(entry, space) : undefined;
      if (!source || !scope) {
        experiences.push({ id: entry.id, status: 'unavailable' });
        continue;
      }
      const common = { id: entry.id, text: entry.text, scope, confirmedAt: entry.confirmedAt };
      experiences.push(
        record.paused || entry.paused
          ? { ...common, status: 'paused', ownPaused: entry.paused, source: { title: source.title } }
          : { ...common, status: 'active', source },
      );
    }
    view.space = {
      id: spaceId,
      scope,
      canSetProduct: !space.blocked && scope?.kind !== 'customer',
      sourceRefs: space.sources.map(({ source }) => source.ref),
      experiences,
      candidates: candidates(record, space),
    };
    return view;
  }

  async get(spaceId?: unknown): Promise<MemoryView> {
    const id = spaceId === undefined ? undefined : memorySpaceId(spaceId);
    return this.project(await readMemory(this.root), id);
  }

  async command(value: unknown): Promise<MemoryView> {
    const { revision, operationId, command, spaceId } = readMemoryRequest(value);
    const digest = fingerprint([revision, spaceId, command]);
    return this.queue.run(async () => {
      const record = await readMemory(this.root);
      const receipt = record.operations.find(({ id }) => id === operationId);
      if (receipt) {
        if (receipt.digest !== digest)
          throw new StorageError('MEMORY_CONFLICT', '此操作 ID 已用于另一项记忆请求。', 409);
        return this.project(record, spaceId);
      }
      if (record.revision !== revision)
        throw new StorageError('MEMORY_CONFLICT', '记忆已更新，请刷新后重试并保留输入。', 409);

      const { load, proof } = this.lookup(record);
      const space = spaceId ? await load(spaceId) : undefined;
      switch (command.type) {
        case 'set-paused':
          record.paused = command.paused;
          break;
        case 'add-preference':
        case 'edit-preference': {
          const normalized = normalizeScopeText(command.text);
          if (space?.customers.some((name) => name.length >= 2 && normalized.includes(normalizeScopeText(name))))
            throw new StorageError('MEMORY_INVALID_REQUEST', '个人记忆只保存通用工作偏好，请去掉客户详情。', 400);
          if (command.type === 'add-preference') {
            record.preferences.unshift({ id: randomUUID(), text: command.text, paused: false, origin: 'explicit' });
          } else {
            const preference = record.preferences.find(({ id }) => id === command.id);
            if (!preference) forbidden();
            preference.text = command.text;
          }
          break;
        }
        case 'pause-preference':
        case 'delete-preference': {
          const index = record.preferences.findIndex(({ id }) => id === command.id);
          const preference = record.preferences[index];
          if (!preference) forbidden();
          if (command.type === 'pause-preference') preference.paused = command.paused;
          else {
            if (preference.candidateId && !record.dismissed.includes(preference.candidateId))
              record.dismissed.push(preference.candidateId);
            record.preferences.splice(index, 1);
          }
          break;
        }
        case 'accept-candidate':
        case 'reject-candidate': {
          if (!space) forbidden();
          const candidate = candidates(record, space).find(({ id }) => id === command.id);
          if (!candidate) forbidden();
          if (command.type === 'accept-candidate') {
            record.preferences.unshift({
              id: randomUUID(),
              text: candidate.text,
              origin: 'accepted',
              paused: false,
              candidateId: candidate.id,
            });
          } else record.dismissed.push(candidate.id);
          break;
        }
        case 'set-product-scope':
          if (!space || space.blocked || (command.product !== null && space.scope?.kind === 'customer')) forbidden();
          record.products = record.products.filter((entry) => entry.spaceId !== space.id);
          if (command.product !== null) record.products.push({ spaceId: space.id, label: command.product });
          break;
        case 'add-experience': {
          if (!space?.scope || !isExperienceTextAllowed(command.text, space.scope)) forbidden();
          if (record.experiences.length >= experienceLimit)
            throw new StorageError('MEMORY_CAPACITY', '已达到经验条目上限，请清理后重试。', 409);
          const key = spaceRefKey(command.ref);
          const chosen = space.sources.find(({ source }) => spaceRefKey(source.ref) === key);
          const verified = chosen && (await this.context.evidence(chosen, space.scope));
          if (!verified) forbidden();
          record.experiences.unshift({
            id: randomUUID(),
            text: command.text,
            scope: { kind: space.scope.kind, key: space.scope.key },
            originId: space.id,
            ref: verified.source.ref,
            fingerprint: verified.fingerprint,
            confirmedAt: new Date().toISOString(),
            paused: false,
          });
          break;
        }
        case 'edit-experience':
        case 'pause-experience':
        case 'delete-experience': {
          if (!space) forbidden();
          const index = record.experiences.findIndex((entry) => entry.id === command.id && inSpace(entry, space));
          const entry = record.experiences[index];
          if (!entry) forbidden();
          if (command.type === 'delete-experience') {
            record.experiences.splice(index, 1);
            break;
          }
          if (!space.scope || !(await proof(entry, space))) forbidden();
          if (command.type === 'pause-experience') entry.paused = command.paused;
          else {
            if (!isExperienceTextAllowed(command.text, space.scope)) forbidden();
            entry.text = command.text;
            entry.confirmedAt = new Date().toISOString();
          }
          break;
        }
      }

      record.revision = randomUUID();
      record.operations.push({ id: operationId, digest });
      await writeMemory(this.root, record);
      return this.project(record, spaceId);
    });
  }
}
