import { randomUUID } from 'node:crypto';
import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { assertRawNotMeeting, SourcePolicyError } from '../meeting/source-policy.ts';
import { mediaForEvidence } from '../raw/media-context.ts';
import type { RawRecord, RawStore } from '../raw/store.ts';
import { readJsonFile, SerialQueue, writeJsonAtomic } from '../storage/files.ts';
import { questionHash } from '../wiki/question-input.ts';
import { chunkRaw, type RawChunk } from './raw-chunking.ts';
import { decodeEmbedding, type SearchDatabase } from './sqlite-store.ts';
import { buildFtsQuery, tokenizeForFts } from './tokenizer.ts';
import { embeddingInput, type EmbeddingProvider } from './embedding-provider.ts';

export type KnowledgeScope = {
  scopeType: 'industry' | 'company' | 'customer_project' | 'personal' | 'unclassified';
  entityRef?: string;
  confirmed: boolean;
  sourceBasis?: string;
};
export const defaultKnowledgeScope: KnowledgeScope = { scopeType: 'unclassified', confirmed: false };
const scopeTypes = ['industry', 'company', 'customer_project', 'personal', 'unclassified'];
export type RawIndexStatus = {
  rawId: string;
  bodySha256: string;
  bodyRevision: number;
  ftsStatus: 'pending' | 'ready' | 'empty_body' | 'failed';
  vectorStatus: 'disabled' | 'not_authorized' | 'ready' | 'failed';
  chunkCount: number;
  vectorChunkCount: number;
  unlocatedPages: number[];
  updatedAt: string;
  error?: { code: string; message: string };
};
export type UnifiedRetrievalHit = RawChunk & {
  sourceKind: 'raw' | 'raw_media' | 'wiki';
  recordId: string;
  mediaId?: string;
  textSha256?: string;
  rootRawIds: string[];
  rootBodySha256Map: Record<string, string>;
  scope: KnowledgeScope;
  hitSource: 'fts' | 'vector' | 'both' | 'relation';
  score: number;
};
type Permission = {
  rawId: string;
  bodySha256: string;
  providerIdentity: string;
  key: string;
};
type IndexedDoc = { raw_id: string; fingerprint: string; status_json: string; scope_json: string };
type Snapshot = { raw: RawRecord; fingerprint: string; scope: KnowledgeScope };
type VectorRow = { chunk_id: string; permission_key: string; dimensions: number; vector: Buffer };

// The cache is an index projection. No document vector is retained across a lookup or database replacement.
class RawVectorCache {
  rank(db: SearchDatabase, permissions: Map<string, Permission>, query: Float32Array) {
    const queryNorm = Math.hypot(...query);
    if (!queryNorm) return [];
    return db
      .prepare<[string], VectorRow>(
        `SELECT * FROM raw_vectors WHERE permission_key IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify([...permissions.values()].map((permission) => permission.key)))
      .flatMap((row) => {
        if (row.dimensions !== query.length) return [];
        const vector = decodeEmbedding(row.vector, row.dimensions);
        if (!vector) return [];
        let dot = 0;
        let norm = 0;
        for (let i = 0; i < vector.length; i++) {
          dot += vector[i] * query[i];
          norm += vector[i] * vector[i];
        }
        const score = dot / (queryNorm * Math.sqrt(norm));
        return score >= 0.48 ? [{ chunkId: row.chunk_id, score }] : [];
      })
      .sort((a, b) => b.score - a.score || a.chunkId.localeCompare(b.chunkId))
      .map(({ chunkId }) => chunkId);
  }
}

export class RawSearchIndex {
  private readonly writes = new SerialQueue();
  private readonly vectors = new RawVectorCache();
  private checkedProviderIdentity?: string;
  private vectorGeneration = 0;

  constructor(
    private readonly raws: RawStore,
    private readonly database: () => SearchDatabase,
    private readonly provider: () => Promise<EmbeddingProvider | null>,
    private readonly withSourceLock: <T>(work: () => Promise<T>) => Promise<T>,
    private readonly authorizeOutbound?: (text: string) => Promise<void>,
  ) {}

  private scopeFile(id: string) {
    return path.join(this.raws.root, 'state', 'knowledge-scope', id + '.json');
  }

  private permissionDir() {
    return path.join(this.raws.root, 'state', 'raw-vector-permissions');
  }

  private permissionFile(id: string) {
    return path.join(this.permissionDir(), id + '.json');
  }

  private async permissionFiles() {
    return readdir(this.permissionDir()).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
  }

  async resetVectorPermissions() {
    await this.writes.run(async () => {
      this.vectorGeneration++;
      this.checkedProviderIdentity = undefined;
      for (const file of await this.permissionFiles()) await rm(path.join(this.permissionDir(), file), { force: true });
      this.database().exec('DELETE FROM raw_vectors');
    });
  }

  // Called inside the Raw write queue so detection cannot race a new grant.
  private async activeProvider() {
    const provider = await this.provider();
    if (!provider) return null;
    const identity = this.providerIdentity(provider);
    if (this.checkedProviderIdentity !== identity) {
      this.vectorGeneration++;
      for (const file of await this.permissionFiles()) {
        if (!file.endsWith('.json')) continue;
        const target = path.join(this.permissionDir(), file);
        const permission = await readJsonFile<Permission>(target).catch(() => undefined);
        if (permission?.providerIdentity === identity) continue;
        await rm(target, { force: true });
        this.clearVectors(file.slice(0, -5));
      }
      this.checkedProviderIdentity = identity;
    }
    return provider;
  }

  private async snapshot(id: string): Promise<Snapshot | undefined> {
    const raw = await this.raws.get(id);
    if (!raw || raw.id !== id) return;
    assertRawNotMeeting(raw);
    const saved = await readJsonFile<KnowledgeScope>(this.scopeFile(id));
    if (
      saved !== undefined &&
      (!saved ||
        !scopeTypes.includes(saved.scopeType) ||
        typeof saved.confirmed !== 'boolean' ||
        (saved.entityRef !== undefined && typeof saved.entityRef !== 'string') ||
        (saved.sourceBasis !== undefined && typeof saved.sourceBasis !== 'string'))
    )
      throw new Error('原始资料的适用范围记录无效。');
    const scope = saved ?? defaultKnowledgeScope;
    const media = raw.webImages?.length ? (await this.raws.getAnchoredMediaArtifacts(raw)).map(mediaForEvidence) : [];
    return { raw, scope, fingerprint: questionHash([raw, media, scope]) };
  }

  private doc(id: string) {
    return this.database().prepare<[string], IndexedDoc>('SELECT * FROM raw_docs WHERE raw_id = ?').get(id);
  }

  private remove(db: SearchDatabase, id: string) {
    db.prepare('DELETE FROM raw_chunks_fts WHERE raw_id = ?').run(id);
    db.prepare('DELETE FROM raw_docs WHERE raw_id = ?').run(id);
  }

  async changed(id: string, invalidatePermission = true, force = false) {
    return this.writes.run(async () => {
      if (invalidatePermission) await rm(this.permissionFile(id), { force: true });
      const db = this.database();
      const before = this.doc(id);
      let source;
      try {
        source = await this.snapshot(id);
      } catch {
        db.transaction(() => this.remove(db, id))();
        // No content or status from an unauthorized or unreadable source enters the index.
        return;
      }
      if (!source) {
        db.transaction(() => this.remove(db, id))();
        return;
      }
      if (!force && !invalidatePermission && before?.fingerprint === source.fingerprint) return;
      const { raw, scope, fingerprint } = source;
      await writeJsonAtomic(this.scopeFile(id), scope);
      const status = this.baseStatus(raw);
      let chunks: RawChunk[] = [];
      try {
        const result = await chunkRaw(raw, this.raws);
        chunks = result.chunks;
        status.chunkCount = chunks.length;
        status.updatedAt = new Date().toISOString();
        status.unlocatedPages = result.unlocatedPages;
        status.ftsStatus = chunks.length ? 'ready' : 'empty_body';
      } catch {
        status.ftsStatus = 'failed';
        status.error = { code: 'RAW_INDEX_FAILED', message: '原文索引失败，请重试。' };
      }
      if ((await this.snapshot(id).catch(() => undefined))?.fingerprint !== fingerprint || this.database() !== db)
        return;
      db.transaction(() => {
        this.remove(db, id);
        db.prepare('INSERT INTO raw_docs VALUES (?, ?, ?, ?)').run(
          id,
          fingerprint,
          JSON.stringify(status),
          JSON.stringify(scope),
        );
        const insert = db.prepare('INSERT INTO raw_chunks VALUES (?, ?, ?)');
        const fts = db.prepare('INSERT INTO raw_chunks_fts VALUES (?, ?, ?)');
        for (const chunk of chunks) {
          insert.run(chunk.chunkId, id, JSON.stringify(chunk));
          fts.run(chunk.chunkId, id, tokenizeForFts(chunk.rawText).join(' '));
        }
      })();
    });
  }

  async reconcile() {
    await this.writes.run(() => this.activeProvider());
    const ids = await this.raws.indexIds();
    for (const { raw_id } of this.database().prepare<[], IndexedDoc>('SELECT raw_id FROM raw_docs').all())
      ids.add(raw_id);
    for (const id of ids) await this.changed(id, false);
  }

  private baseStatus(raw: RawRecord): RawIndexStatus {
    return {
      rawId: raw.id,
      bodySha256: raw.bodySha256,
      bodyRevision: raw.bodyRevision ?? 0,
      ftsStatus: 'pending',
      vectorStatus: 'disabled',
      chunkCount: 0,
      vectorChunkCount: 0,
      unlocatedPages: [],
      updatedAt: raw.bodyEditedAt ?? raw.importedAt,
    };
  }

  private async permission(raw: RawRecord, provider: EmbeddingProvider) {
    const value = await readJsonFile<Permission>(this.permissionFile(raw.id)).catch(() => undefined);
    return value?.rawId === raw.id &&
      value.bodySha256 === raw.bodySha256 &&
      value.providerIdentity === this.providerIdentity(provider) &&
      typeof value.key === 'string'
      ? value
      : undefined;
  }

  private providerIdentity(provider: EmbeddingProvider) {
    return JSON.stringify([provider.identity, provider.getVersionKey(provider.configuredDimensions ?? 0)]);
  }

  private clearVectors(id: string) {
    this.database()
      .prepare('DELETE FROM raw_vectors WHERE chunk_id IN (SELECT chunk_id FROM raw_chunks WHERE raw_id = ?)')
      .run(id);
  }

  async status(id: string): Promise<RawIndexStatus | undefined> {
    const snapshot = await this.snapshot(id);
    if (!snapshot) return;
    let doc;
    try {
      doc = this.doc(id);
    } catch {
      return {
        ...this.baseStatus(snapshot.raw),
        ftsStatus: 'failed',
        error: { code: 'RAW_INDEX_UNAVAILABLE', message: '原文索引暂不可用，请重试。' },
      };
    }
    const status: RawIndexStatus =
      doc?.fingerprint === snapshot.fingerprint ? JSON.parse(doc.status_json) : this.baseStatus(snapshot.raw);
    const provider = await this.writes.run(() => this.activeProvider()).catch(() => null);
    if (!provider) return { ...status, vectorStatus: 'disabled', vectorChunkCount: 0 };
    const permission = await this.permission(snapshot.raw, provider);
    if (!permission) return { ...status, vectorStatus: 'not_authorized', vectorChunkCount: 0 };
    if (doc?.fingerprint !== snapshot.fingerprint) return { ...status, vectorStatus: 'failed', vectorChunkCount: 0 };
    const count = this.database()
      .prepare<[string], { count: number }>('SELECT count(*) AS count FROM raw_vectors WHERE permission_key = ?')
      .get(permission.key)!.count;
    return { ...status, vectorStatus: count ? 'ready' : 'failed', vectorChunkCount: count };
  }

  async statuses() {
    const statuses: RawIndexStatus[] = [];
    for (const id of await this.raws.indexIds()) {
      const status = await this.status(id).catch((error) => {
        if (!(error instanceof SourcePolicyError)) throw error;
      });
      if (status) statuses.push(status);
    }
    return statuses;
  }

  async vectorPermission(id: string, expected: string, grant: boolean) {
    if (!grant) {
      await this.withSourceLock(() =>
        this.writes.run(async () => {
          const source = await this.snapshot(id);
          if (!source || source.raw.bodySha256 !== expected) throw new SourcePolicyError('原文已变化。', 409);
          await rm(this.permissionFile(id), { force: true });
          this.clearVectors(id);
        }),
      );
      return this.status(id);
    }
    const { source, permission, chunks, indexedDb, provider } = await this.withSourceLock(() =>
      this.writes.run(async () => {
        const provider = await this.activeProvider();
        if (!provider || !this.authorizeOutbound) throw new SourcePolicyError('向量服务未启用。', 409);
        const source = await this.snapshot(id);
        if (!source || source.raw.bodySha256 !== expected) throw new SourcePolicyError('原文已变化。', 409);
        if (this.doc(id)?.fingerprint !== source.fingerprint) throw new SourcePolicyError('请先重建该原文索引。', 409);
        const indexedDb = this.database();
        const chunks = indexedDb
          .prepare<[string], { chunk_json: string }>('SELECT chunk_json FROM raw_chunks WHERE raw_id = ?')
          .all(id)
          .map(({ chunk_json }) => JSON.parse(chunk_json) as RawChunk);
        if (!chunks.length) throw new SourcePolicyError('没有可发送的正文。', 409);
        const permission = {
          rawId: id,
          bodySha256: expected,
          providerIdentity: this.providerIdentity(provider),
          key: randomUUID(),
        };
        await writeJsonAtomic(this.permissionFile(id), permission);
        this.clearVectors(id);
        return { source, permission, chunks, indexedDb, provider };
      }),
    );
    const validate = async () => {
      const current = await this.snapshot(id);
      const active = await this.activeProvider();
      if (
        current?.fingerprint !== source.fingerprint ||
        this.database() !== indexedDb ||
        this.doc(id)?.fingerprint !== source.fingerprint ||
        !active ||
        (await this.permission(current.raw, active))?.key !== permission.key
      )
        throw new SourcePolicyError('原文、向量配置或授权已变化。', 409);
    };
    const texts = chunks.map((chunk) =>
      embeddingInput(
        source.raw.title,
        chunk.media ? `图片 ${chunk.media.imageIndex}` : chunk.pageNumber ? `PDF 第 ${chunk.pageNumber} 页` : '正文',
        '原始资料',
        chunk.rawText,
      ),
    );
    try {
      const { vectors, dimensions } = await provider.embedTexts(texts, {
        dispatch: async (send) => {
          const { response } = await this.withSourceLock(() =>
            this.writes.run(async () => {
              await this.authorizeOutbound!(texts.join('\n'));
              await validate();
              return { response: send() };
            }),
          );
          return response;
        },
      });
      await this.withSourceLock(() =>
        this.writes.run(async () => {
          await validate();
          const db = this.database();
          const put = db.prepare('INSERT INTO raw_vectors VALUES (?, ?, ?, ?)');
          db.transaction(() =>
            chunks.forEach((chunk, i) =>
              put.run(chunk.chunkId, permission.key, dimensions, Buffer.from(vectors[i].buffer)),
            ),
          )();
        }),
      );
    } catch {
      // The explicit grant has no callable backfill. Failed vectors remain absent until another explicit request.
    }
    return this.status(id);
  }

  async retrieve(
    question: string,
    authorizeQuery?: () => Promise<void> | void,
    signal?: AbortSignal,
  ): Promise<{ hits: UnifiedRetrievalHit[]; emptyOnly: boolean }> {
    const rows = this.database().prepare<[], IndexedDoc>('SELECT * FROM raw_docs').all();
    const allowed = new Map<string, Snapshot>();
    const permissions = new Map<string, Permission>();
    const provider = await this.writes.run(() => this.activeProvider()).catch(() => null);
    const vectorGeneration = this.vectorGeneration;
    let empty = 0;
    let ready = 0;
    for (const row of rows) {
      const snapshot = await this.snapshot(row.raw_id).catch(() => undefined);
      if (!snapshot || snapshot.fingerprint !== row.fingerprint) continue;
      allowed.set(row.raw_id, snapshot);
      const status = JSON.parse(row.status_json) as RawIndexStatus;
      if (status.ftsStatus === 'empty_body') empty++;
      if (status.ftsStatus === 'ready') ready++;
      if (provider && authorizeQuery && this.authorizeOutbound) {
        const permission = await this.permission(snapshot.raw, provider);
        if (permission) permissions.set(row.raw_id, permission);
      }
    }
    const groups = buildFtsQuery([question.slice(0, 3000)], [], true).queryGroups.filter(
      (group) => group.coverageWeight > 0,
    );
    const match = groups
      .map(({ terms }) => '(' + terms.map((term) => '"' + term.replaceAll('"', '""') + '"').join(' OR ') + ')')
      .join(' OR ');
    const fts = match
      ? this.database()
          .prepare<[string, string], { chunk_id: string; body_tokens: string; raw_id: string }>(
            `SELECT chunk_id, body_tokens, raw_id FROM raw_chunks_fts
           WHERE raw_chunks_fts MATCH ? AND raw_id IN (SELECT value FROM json_each(?))
           ORDER BY bm25(raw_chunks_fts), chunk_id LIMIT 100`,
          )
          .all(match, JSON.stringify([...allowed.keys()]))
          .flatMap((row, i) => {
            const tokens = ' ' + row.body_tokens + ' ';
            const coverage = groups.filter(({ terms }) => terms.some((term) => tokens.includes(' ' + term + ' ')));
            const weight = coverage.reduce((total, group) => total + group.coverageWeight, 0);
            const name = allowed.get(row.raw_id)!.raw.title.trim();
            const exact = name.length >= 2 && question.includes(name);
            return weight >=
              Math.max(1, Math.min(4, groups.reduce((sum, group) => sum + group.coverageWeight, 0) * 0.35)) || exact
              ? [{ chunkId: row.chunk_id, score: weight + Number(exact) * 4, index: i }]
              : [];
          })
          .sort((a, b) => b.score - a.score || a.index - b.index)
      : [];
    let vectors: string[] = [];
    if (provider && permissions.size && /[\p{L}\p{N}]/u.test(question)) {
      const eligible = this.database()
        .prepare('SELECT 1 FROM raw_vectors WHERE permission_key IN (SELECT value FROM json_each(?)) LIMIT 1')
        .get(JSON.stringify([...permissions.values()].map(({ key }) => key)));
      if (eligible) {
        try {
          const query = question.slice(0, 3000).replace(/[\ud800-\udbff]$/u, '');
          const result = await provider.embedQuery(query, {
            signal,
            dispatch: async (send) => {
              const { response } = await this.withSourceLock(() =>
                this.writes.run(async () => {
                  await authorizeQuery!();
                  await this.authorizeOutbound!(query);
                  const active = await this.activeProvider();
                  if (!active || this.providerIdentity(active) !== this.providerIdentity(provider))
                    throw new SourcePolicyError('向量配置已变化。', 409);
                  let authorized = false;
                  for (const [id, permission] of permissions) {
                    const current = await this.snapshot(id).catch(() => undefined);
                    if (
                      current &&
                      current.fingerprint === allowed.get(id)?.fingerprint &&
                      (await this.permission(current.raw, active))?.key === permission.key
                    ) {
                      authorized = true;
                      break;
                    }
                  }
                  if (!authorized) throw new SourcePolicyError('向量来源已不可用。', 409);
                  return { response: send() };
                }),
              );
              return response;
            },
          });
          const active = await this.writes.run(() => this.activeProvider());
          if (active && this.providerIdentity(active) === this.providerIdentity(provider)) {
            for (const [id, permission] of permissions) {
              const source = await this.snapshot(id).catch(() => undefined);
              if (
                source?.fingerprint !== allowed.get(id)?.fingerprint ||
                !source ||
                (await this.permission(source.raw, active))?.key !== permission.key
              )
                permissions.delete(id);
            }
            vectors = this.vectors.rank(this.database(), permissions, result.vector);
          }
        } catch {
          // An unavailable or blocked vector query still has the local lexical results.
        }
      }
    }
    const ranks = new Map<string, { ftsRank?: number; vectorRank?: number; exact?: number }>();
    fts.forEach(({ chunkId, score }, i) => ranks.set(chunkId, { ftsRank: i + 1, exact: Math.min(score, 12) / 3000 }));
    vectors.forEach((chunkId, i) => ranks.set(chunkId, { ...ranks.get(chunkId), vectorRank: i + 1 }));
    const ranked = [...ranks]
      .map(
        ([id, { ftsRank, vectorRank, exact = 0 }]) =>
          ({
            id,
            hitSource: ftsRank ? (vectorRank ? 'both' : 'fts') : 'vector',
            score: exact + (ftsRank ? 1 / (60 + ftsRank) : 0) + (vectorRank ? 1 / (60 + vectorRank) : 0),
          }) as const,
      )
      .sort((a, b) => b.score - a.score);
    const hits: UnifiedRetrievalHit[] = [];
    const checked = new Map<string, Snapshot | undefined>();
    for (const { id, hitSource, score } of ranked) {
      if (hits.length >= 16) break;
      const row = this.database()
        .prepare<[string], { chunk_json: string; raw_id: string }>(
          'SELECT chunk_json, raw_id FROM raw_chunks WHERE chunk_id = ?',
        )
        .get(id);
      if (!row) continue;
      if (!checked.has(row.raw_id)) checked.set(row.raw_id, await this.snapshot(row.raw_id).catch(() => undefined));
      const current = checked.get(row.raw_id);
      if (
        !current ||
        current.fingerprint !== allowed.get(row.raw_id)?.fingerprint ||
        current.fingerprint !== this.doc(row.raw_id)?.fingerprint
      )
        continue;
      const chunk = JSON.parse(row.chunk_json) as RawChunk;
      hits.push({
        ...chunk,
        sourceKind: chunk.media ? 'raw_media' : 'raw',
        recordId: row.raw_id,
        ...(chunk.media ? { mediaId: chunk.media.mediaId, textSha256: chunk.media.textSha256 } : {}),
        rootRawIds: [row.raw_id],
        rootBodySha256Map: { [row.raw_id]: current.raw.bodySha256 },
        scope: current.scope,
        hitSource,
        score,
      });
    }
    if (vectors.length && vectorGeneration !== this.vectorGeneration) return this.retrieve(question, undefined, signal);
    return { hits, emptyOnly: empty > 0 && ready === 0 };
  }
}
