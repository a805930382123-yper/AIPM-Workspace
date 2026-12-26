import { DirectoryProjectionCache } from './directory-projection.ts';
import { createHash } from 'node:crypto';
import { existsSync, renameSync, rmSync, statSync } from 'node:fs';
import { mkdir, readFile, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { SerialQueue } from '../storage/files.ts';
import type { RawStore } from '../raw/store.ts';
import { wikiCreatedText } from '../wiki/creation.ts';
import { ReviewTriggerStore } from '../wiki/review-triggers.ts';
import { parseWikiMarkdown, wikiPageIdFromFilename, type WikiCatalogEntry, type WikiRecord } from '../wiki/store.ts';
import { chunkWikiPage } from './chunking.ts';
import { EmbeddingBackfill, type EmbeddingStatus } from './embedding-backfill.ts';
import { EmbeddingError, type EmbeddingProvider } from './embedding-provider.ts';
import type { SearchOptions } from './fts-retriever.ts';
import {
  closeIndexForReplacement,
  initSearchSchema,
  matchesEmbeddingProvider,
  openSearchIndex,
  readBacklinkIds,
  readEmbeddingLock,
  readCatalogBodies,
  readIndexedFiles,
  readRelatedWikiChunks,
  readReviewQueue,
  readWikiCatalog,
  searchIndexState,
  setEmbeddingLock,
  setIndexMeta,
  writeIndexedPages,
  upgradeRawSearchSchema,
  type IndexedPage,
  type SearchDatabase,
} from './sqlite-store.ts';
import { readVectorHits, WikiVectorCache } from './vector-retriever.ts';
import { RawSearchIndex } from './raw-index.ts';

const READ_BATCH = 32;
const SIDECARS = ['-wal', '-shm', '-journal'];

export function wikiFileHash(contents: string | Buffer) {
  return createHash('sha256').update(contents).digest('hex');
}

async function wikiFileStamp(file: string) {
  const { size, mtimeNs, ctimeNs, ino, dev } = await stat(file, { bigint: true });
  return [size, mtimeNs, ctimeNs, ino, dev].join(':');
}

type ReconciledWikiFiles = {
  stamps: ReadonlyMap<string, string>;
  hashes: ReadonlyMap<string, string>;
  unchangedFiles: Map<string, string>;
  catalogOnlyPages: Map<string, StampedWikiRecord>;
};

type StampedWikiRecord = Pick<IndexedPage, 'page' | 'fileStamp' | 'createdText'>;

export interface RebuildResult {
  pagesIndexed: number;
  chunksIndexed: number;
  durationMs: number;
}

type EmbeddingOptions = {
  provider: () => Promise<EmbeddingProvider | null>;
  authorize: (page: WikiRecord) => Promise<void>;
  withSourceLock?: <T>(work: () => Promise<T>) => Promise<T>;
  authorizeRawOutbound?: (text: string) => Promise<void>;
};

export type VectorQueryAuthorization = {
  authorizeQuery?: () => Promise<void> | void;
  signal?: AbortSignal;
};

// The workbench holds its existing data-root instance lock and owns one indexer per root.
export class WikiSearchIndexer {
  readonly databaseFile: string;
  readonly reviewTriggers: ReviewTriggerStore;
  private readonly root: string;
  private readonly wikiDir: string;
  private readonly queue = new SerialQueue();
  private db: SearchDatabase | undefined;
  private dirty = false;
  private databaseIdentity?: string;
  private repairing = false;
  private retryAfter = 0;
  private readonly embeddings: EmbeddingBackfill;
  private readonly queryVectors = new Map<string, { vector: Float32Array; dimensions: number }>();
  private readonly vectors = new WikiVectorCache();
  readonly rawIndex?: RawSearchIndex;

  constructor(
    root: string,
    private readonly embeddingOptions?: EmbeddingOptions,
    raws?: RawStore,
    private readonly rawOnly = false,
  ) {
    this.root = path.resolve(root);
    this.wikiDir = path.join(this.root, 'knowledge', 'wiki');
    this.databaseFile = path.join(this.root, 'state', rawOnly ? 'raw-search-index.sqlite' : 'search-index.sqlite');
    this.reviewTriggers = new ReviewTriggerStore(this.root);
    if (raws) {
      this.rawIndex = new RawSearchIndex(
        raws,
        () => this.read((db) => db),
        () => this.embeddingProvider(),
        embeddingOptions?.withSourceLock ?? ((work) => work()),
        embeddingOptions?.authorizeRawOutbound,
      );
      raws.searchIndex = this.rawIndex;
    }
    this.embeddings = new EmbeddingBackfill(
      () => this.db,
      () => this.embeddingProvider(),
      async ({ filePath, fileHash, pageId }) => {
        const file = path.join(this.root, filePath);
        if (wikiPageIdFromFilename(path.relative(this.wikiDir, file)) !== pageId)
          throw new EmbeddingError('EMBEDDING_SOURCE_UNAVAILABLE');
        const bytes = await readFile(file).catch(() => undefined);
        if (!bytes || wikiFileHash(bytes) !== fileHash) throw new EmbeddingError('EMBEDDING_STALE');
        const page = parseWikiMarkdown(bytes.toString('utf8'));
        if (page.id !== pageId) throw new EmbeddingError('EMBEDDING_SOURCE_UNAVAILABLE');
        await embeddingOptions?.authorize(page).catch(() => {
          throw new EmbeddingError('EMBEDDING_SOURCE_UNAVAILABLE');
        });
      },
      embeddingOptions?.withSourceLock ?? ((work) => work()),
      (pageIds) => this.read((db) => this.vectors.reloadFromStore(db, pageIds)),
    );
  }

  get isDirty() {
    return this.dirty;
  }

  get availability() {
    if (this.dirty) return 'stale';
    if (!this.db) return 'unavailable';
    return 'ready';
  }

  // Read callbacks must materialize results synchronously and leave the connection owned by the indexer.
  read<T>(query: (db: SearchDatabase) => T): T {
    if (!this.db) throw new Error('Search index is unavailable');
    return query(this.db);
  }

  async reviewQueue(asOf: string, allowedPageIds?: ReadonlySet<string>) {
    const state = await this.reviewTriggers.read();
    if (this.dirty) throw new Error('Wiki review index is stale');
    return this.read((db) => readReviewQueue(db, asOf, state, allowedPageIds));
  }

  backlinkIds(pageId: string): string[] | undefined {
    if (this.availability !== 'ready') return undefined;
    try {
      return this.read((db) => readBacklinkIds(db, pageId));
    } catch (error) {
      this.markDirty('backlinkIds', error);
      return undefined;
    }
  }

  private readonly catalogCache = new DirectoryProjectionCache();
  private catalogVersion?: number;
  private catalogBodies = new Map<string, { stamp: string; body: string }>();
  // These files remain outside SQLite. The catalogue still rechecks their current source lineage.
  private catalogOnlyPages = new Map<string, StampedWikiRecord>();

  private fileIdentity() {
    const info = statSync(this.databaseFile, { bigint: true, throwIfNoEntry: false });
    return info && [info.dev, info.ino].join(':');
  }

  projectionReady() {
    if (process.env.SEARCH_ENGINE === 'legacy_scan') return false;
    try {
      const identity = this.fileIdentity();
      if (this.db && (!identity || identity !== this.databaseIdentity)) {
        this.recoverProjection('indexIdentity', new Error('Search index file was removed or replaced'), true);
        return false;
      }
      if (this.availability === 'ready') return true;
      this.recoverProjection('indexUnavailable', new Error('Search projection unavailable'));
    } catch (error) {
      this.recoverProjection('indexIdentity', error);
    }
    return false;
  }

  recoverProjection(operation: string, error: unknown, detached = false) {
    if (this.repairing || Date.now() < this.retryAfter) return;
    this.repairing = true;
    if (detached) this.dirty = true;
    else if (!this.dirty) this.markDirty(operation, error);
    void this.queue.run(async () => {
      try {
        if (detached) {
          this.db?.close();
          this.db = undefined;
          this.vectors.clear();
        }
        await this.buildAndSwap(false);
      } catch (cause) {
        this.markDirty('recoverProjection', cause);
        this.retryAfter = Date.now() + 1000;
      } finally {
        this.repairing = false;
      }
    });
  }

  async catalogEntries(metadataOnly = false): Promise<WikiCatalogEntry[] | undefined> {
    if (!this.projectionReady()) return undefined;
    try {
      const version = this.read((db) => Number(db.pragma('data_version', { simple: true })));
      if (this.catalogVersion !== version) {
        this.catalogCache.close();
        this.catalogVersion = version;
      }
    } catch (error) {
      this.recoverProjection('wikiCatalog', error);
      return undefined;
    }
    return this.catalogCache.read(metadataOnly ? 'summary' : 'full', [this.wikiDir], () =>
      this.loadCatalog(metadataOnly),
    );
  }

  private async loadCatalog(metadataOnly: boolean) {
    const db = this.db;
    let rows;
    try {
      rows = this.read(readWikiCatalog);
    } catch (error) {
      this.recoverProjection('wikiCatalog', error);
      return undefined;
    }
    const files = await this.wikiFiles(false).catch(() => undefined);
    if (!files || files.length < rows.length) return undefined;
    const byPath = new Map(rows.map((row) => [path.join(this.root, row.filePath), row]));
    const catalogOnlyPages = this.catalogOnlyPages;
    // Edits from outside the workbench can bypass the ordinary update hooks.
    // Check file identity without reading the Markdown on the ready path.
    const matches = await Promise.all(
      files.map(async (file) => {
        const row = byPath.get(file) ?? catalogOnlyPages.get(path.relative(this.root, file));
        const fileStamp = row && (await wikiFileStamp(file).catch(() => undefined));
        return row?.fileStamp === fileStamp ? row : undefined;
      }),
    );
    if (
      db !== this.db ||
      this.availability !== 'ready' ||
      matches.filter((row) => row && 'recordJson' in row).length !== rows.length
    )
      return undefined;
    const entries: WikiCatalogEntry[] = [];
    try {
      const missingIds = metadataOnly
        ? []
        : files.flatMap((file, i) => {
            const row = matches[i];
            return row && 'recordJson' in row && this.catalogBodies.get(file)?.stamp !== row.fileStamp
              ? [wikiPageIdFromFilename(path.basename(file))!]
              : [];
          });
      const bodies = missingIds.length ? this.read((db) => readCatalogBodies(db, missingIds)) : undefined;
      for (let i = 0; i < matches.length; i++) {
        const row = matches[i];
        if (!row) return undefined;
        const fileName = path.basename(files[i]);
        if ('page' in row) {
          const { page, createdText } = row;
          entries.push({ page: metadataOnly ? { ...page, body: '' } : page, fileName, createdText });
          continue;
        }
        const page = JSON.parse(row.recordJson) as WikiRecord;
        if (page.revision !== undefined) page.revision = row.revision;
        if (page.id !== wikiPageIdFromFilename(fileName)) throw new Error('Invalid Wiki catalog page ID');
        if (!metadataOnly) {
          let cached = this.catalogBodies.get(files[i]);
          if (cached?.stamp !== row.fileStamp) {
            const body = bodies?.get(page.id) ?? parseWikiMarkdown(await readFile(files[i], 'utf8')).body;
            cached = { stamp: row.fileStamp, body };
            this.catalogBodies.set(files[i], cached);
          }
          page.body = cached.body;
        }
        entries.push({ page, fileName, createdText: row.createdText ?? undefined });
      }
    } catch (error) {
      this.recoverProjection('wikiCatalog', error);
      return undefined;
    }
    for (const file of this.catalogBodies.keys()) if (!byPath.has(file)) this.catalogBodies.delete(file);
    return entries;
  }

  relatedChunks(seedIds: string[], directIds: Set<string>, scope: SearchOptions) {
    if (this.availability !== 'ready') return [];
    try {
      return this.read((db) => readRelatedWikiChunks(db, seedIds, directIds, scope));
    } catch {
      // Relations are supplemental. Direct matches remain usable if this query fails.
      return [];
    }
  }

  getEmbeddingStatus(): EmbeddingStatus {
    return this.embeddings.status();
  }

  backfillMissingEmbeddings(): Promise<void> {
    this.db?.prepare("DELETE FROM meta WHERE key='defer_vector_backfill'").run();
    return this.embeddings.request();
  }

  private async embeddingProvider() {
    if (process.env.SEARCH_ENGINE === 'sqlite_fts' || process.env.SEARCH_ENGINE === 'legacy_scan') return null;
    return (await this.embeddingOptions?.provider()) ?? null;
  }

  async rankVectorChunks(
    query: string,
    names: string[],
    options: SearchOptions & VectorQueryAuthorization,
    minScore: number,
    hintPageLimit?: number,
  ) {
    const db = this.read((db) => db);
    const provider = await this.embeddingProvider().catch(() => {
      throw new EmbeddingError('EMBEDDING_CONFIG_ERROR');
    });
    if (!provider) throw new EmbeddingError('EMBEDDING_UNCONFIGURED');
    if (this.dirty || this.db !== db) throw new EmbeddingError('EMBEDDING_STALE');
    const lock = readEmbeddingLock(db);
    if (!matchesEmbeddingProvider(lock, provider)) {
      if (hintPageLimit === undefined) void this.backfillMissingEmbeddings();
      throw new EmbeddingError('EMBEDDING_VERSION_CHANGED');
    }
    const scope = { ...options, allowedPageIds: options.pageIds };
    if (!lock.version || !this.vectors.hasEligible(scope)) throw new EmbeddingError('EMBEDDING_EMPTY');
    const authorize = async () => {
      try {
        await options.authorizeQuery?.();
      } catch {
        throw new EmbeddingError('EMBEDDING_SOURCE_UNAVAILABLE');
      }
    };
    await authorize();
    options.signal?.throwIfAborted();
    const cacheKey = JSON.stringify([lock.identity, lock.version, query]);
    const result =
      (hintPageLimit === undefined ? this.queryVectors.get(cacheKey) : undefined) ??
      (await provider
        .embedQuery(query, {
          signal: options.signal,
          dispatch: async (send) => {
            const dispatch = async () => {
              await authorize();
              const currentProvider = await this.embeddingProvider();
              if (
                this.dirty ||
                db !== this.db ||
                !matchesEmbeddingProvider(lock, currentProvider) ||
                readEmbeddingLock(db).version !== lock.version
              )
                throw new EmbeddingError('EMBEDDING_STALE');
              return { response: send() };
            };
            const { response } = !this.embeddingOptions?.withSourceLock
              ? await dispatch()
              : await this.embeddingOptions.withSourceLock(dispatch);
            return response;
          },
        })
        .catch((error: unknown) => {
          throw error instanceof EmbeddingError ? error : new EmbeddingError('EMBEDDING_QUERY_FAILED');
        }));
    const currentProvider = await this.embeddingProvider().catch(() => null);
    if (
      this.dirty ||
      this.db !== db ||
      !matchesEmbeddingProvider(lock, currentProvider) ||
      readEmbeddingLock(db).version !== lock.version
    )
      throw new EmbeddingError('EMBEDDING_STALE');
    const { vector, dimensions } = result;
    if (
      !Number.isSafeInteger(dimensions) ||
      dimensions <= 0 ||
      vector.length !== dimensions ||
      !vector.every(Number.isFinite)
    )
      throw new EmbeddingError('EMBEDDING_INVALID_RESPONSE');
    if (dimensions !== lock.dimensions || provider.getVersionKey(dimensions) !== lock.version) {
      if (hintPageLimit === undefined) {
        setEmbeddingLock(db, { ...lock, dimensions, version: provider.getVersionKey(dimensions) });
        this.vectors.clear();
        void this.backfillMissingEmbeddings();
      }
      throw new EmbeddingError('EMBEDDING_VERSION_CHANGED');
    }
    this.queryVectors.delete(cacheKey);
    this.queryVectors.set(cacheKey, { vector, dimensions });
    if (this.queryVectors.size > 128) this.queryVectors.delete(this.queryVectors.keys().next().value!);
    return readVectorHits(
      db,
      this.vectors.rank(vector, scope, minScore, hintPageLimit, hintPageLimit !== undefined),
      names,
    );
  }

  reconcileOnStartup(): Promise<boolean> {
    return this.queue.run(async () => {
      this.catalogCache.close();
      try {
        this.openExisting();
        const db = this.db;
        let state = db && !this.dirty ? searchIndexState(db) : 'rebuild';
        if (!db || state === 'rebuild') {
          await this.buildAndSwap(false);
          return true;
        }
        if (state === 'upgrade') {
          // Migrating an existing library builds local indexes without sending historical Wiki text.
          setIndexMeta(db, { defer_vector_backfill: '1' });
          if (db.prepare("SELECT value FROM meta WHERE key='schema_version'").pluck().get() === '6') {
            upgradeRawSearchSchema(db);
            state = 'current';
          }
        }

        const previous = readIndexedFiles(db);
        const hashes = new Map(state === 'upgrade' ? [] : previous.map((row) => [row.file_path, row.file_hash]));
        const stamps = new Map(
          state === 'upgrade'
            ? []
            : db
                .prepare<[], { file_path: string; file_stamp: string }>(
                  'SELECT file_path, file_stamp FROM pages JOIN wiki_catalog USING(page_id)',
                )
                .all()
                .map((row) => [row.file_path, row.file_stamp]),
        );
        const unchangedFiles = new Map<string, string>();
        const catalogOnlyPages = new Map<string, StampedWikiRecord>();
        const files = await this.wikiFiles();
        const present = new Set(files.map((file) => path.relative(this.root, file)));
        const replaced = new Set<string>();
        const changes: IndexedPage[] = [];
        for (let offset = 0; offset < files.length; offset += READ_BATCH) {
          const batch = await Promise.all(
            files
              .slice(offset, offset + READ_BATCH)
              .map((file) => this.readWiki(file, { stamps, hashes, unchangedFiles, catalogOnlyPages })),
          );
          for (const page of batch) {
            if (!page) continue;
            changes.push(page);
            replaced.add(page.page.id);
          }
        }
        writeIndexedPages(
          db,
          changes,
          previous
            .filter(
              (row) => replaced.has(row.page_id) || catalogOnlyPages.has(row.file_path) || !present.has(row.file_path),
            )
            .map((row) => row.page_id),
          { upgrade: state === 'upgrade', unchangedFiles },
        );
        this.catalogOnlyPages = catalogOnlyPages;
        this.vectors.reloadFromStore(db);
        await this.rawIndex?.reconcile();
        setIndexMeta(db, { last_reconciled_at: new Date().toISOString() });
        if (this.embeddingOptions && !db.prepare("SELECT 1 FROM meta WHERE key='defer_vector_backfill'").get())
          void this.backfillMissingEmbeddings();
        return true;
      } catch (error) {
        this.markDirty('reconcileOnStartup', error);
        return false;
      }
    });
  }

  syncPage(filePath: string): Promise<boolean> {
    return this.queue.run(async () => {
      try {
        const file = path.resolve(this.root, filePath);
        if (!wikiPageIdFromFilename(path.relative(this.wikiDir, file)))
          throw new Error('Search index sync requires a formal Wiki page path');
        const db = this.db;
        if (!db) throw new Error('Search index is unavailable');
        const page = await this.readWiki(file);
        writeIndexedPages(db, (await this.indexableWiki(page, this.catalogOnlyPages)) ? [page] : [], [page.page.id]);
        this.catalogCache.close();
        this.vectors.reloadFromStore(db, [page.page.id]);
        if (this.embeddingOptions && !db.prepare("SELECT 1 FROM meta WHERE key='defer_vector_backfill'").get())
          void this.backfillMissingEmbeddings();
        return true;
      } catch (error) {
        this.markDirty('syncPage', error);
        return false;
      }
    });
  }

  removePage(pageId: string): Promise<boolean> {
    return this.queue.run(async () => {
      try {
        this.read((db) => writeIndexedPages(db, [], [pageId]));
        this.catalogOnlyPages.delete(path.join('knowledge', 'wiki', `${pageId}.md`));
        this.vectors.removeByPageId(pageId);
        this.catalogCache.close();
        return true;
      } catch (error) {
        this.markDirty('removePage', error);
        return false;
      }
    });
  }

  rebuildAll(): Promise<RebuildResult> {
    return this.queue.run(async () => {
      try {
        this.openExisting();
        return await this.buildAndSwap();
      } catch (error) {
        this.markDirty('rebuildAll', error);
        throw error;
      }
    });
  }

  close(): Promise<void> {
    return this.queue.run(async () => {
      this.catalogCache.close();
      this.catalogBodies.clear();
      this.catalogOnlyPages.clear();
      this.embeddings.stop();
      this.db?.close();
      this.db = undefined;
      this.vectors.clear();
    });
  }

  private openExisting() {
    if (this.db || !existsSync(this.databaseFile)) return;
    try {
      this.db = openSearchIndex(this.databaseFile, true);
      this.databaseIdentity = this.fileIdentity();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'SQLITE_NOTADB' && code !== 'SQLITE_CORRUPT') throw error;
      this.markDirty('openExisting', error);
    }
  }

  private async wikiFiles(sorted = true) {
    if (this.rawOnly) return [];
    const names = await readdir(this.wikiDir).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    return (sorted ? names.sort() : names).filter(wikiPageIdFromFilename).map((name) => path.join(this.wikiDir, name));
  }

  private async indexableWiki(
    { page, filePath, fileStamp, createdText }: StampedWikiRecord & { filePath: string },
    catalogOnlyPages: Map<string, StampedWikiRecord>,
  ) {
    if (!this.rawIndex || !this.embeddingOptions) return true;
    const allowed = await this.embeddingOptions.authorize(page).then(
      () => true,
      () => false,
    );
    if (allowed) catalogOnlyPages.delete(filePath);
    else catalogOnlyPages.set(filePath, { page, fileStamp, createdText });
    return allowed;
  }

  private async readWiki(file: string): Promise<IndexedPage>;
  private async readWiki(file: string, existing: ReconciledWikiFiles): Promise<IndexedPage | undefined>;
  private async readWiki(file: string, existing?: ReconciledWikiFiles): Promise<IndexedPage | undefined> {
    const fileStamp = await wikiFileStamp(file);
    const filePath = path.relative(this.root, file);
    if (!this.rawIndex && existing?.stamps.get(filePath) === fileStamp) return;
    const bytes = await readFile(file);
    const fileHash = wikiFileHash(bytes);
    const markdown = bytes.toString('utf8');
    const page = parseWikiMarkdown(markdown);
    if (page.id !== wikiPageIdFromFilename(path.basename(file)) || typeof page.title !== 'string')
      throw new Error('Invalid Wiki metadata for search index');
    const record = { page, filePath, fileHash, fileStamp, createdText: wikiCreatedText(markdown) };
    if (existing && !(await this.indexableWiki(record, existing.catalogOnlyPages))) {
      return;
    }
    if (existing?.hashes.get(filePath) === fileHash) {
      existing.unchangedFiles.set(filePath, fileStamp);
      return;
    }
    return { ...record, chunks: chunkWikiPage(page) };
  }

  private async buildAndSwap(requestEmbeddings = true): Promise<RebuildResult> {
    const started = performance.now();
    const tempFile = `${this.databaseFile}.rebuilding`;
    await mkdir(path.dirname(this.databaseFile), { recursive: true });
    for (const suffix of ['', ...SIDECARS]) await rm(tempFile + suffix, { force: true });
    const temp = openSearchIndex(tempFile);
    let chunksIndexed = 0;
    let pagesIndexed = 0;
    const catalogOnlyPages = new Map<string, StampedWikiRecord>();
    try {
      const files = await this.wikiFiles();
      initSearchSchema(temp);
      for (let offset = 0; offset < files.length; offset += READ_BATCH) {
        // Disk reads yield to the server between short batches while its previous SQLite connection remains open.
        const batch = (
          await Promise.all(
            files.slice(offset, offset + READ_BATCH).map(async (file) => {
              const item = await this.readWiki(file);
              return (await this.indexableWiki(item, catalogOnlyPages)) ? [item] : [];
            }),
          )
        ).flat();
        writeIndexedPages(temp, batch, []);
        for (const { chunks } of batch) chunksIndexed += chunks.length;
        pagesIndexed += batch.length;
      }
      setIndexMeta(temp, {
        last_reconciled_at: new Date().toISOString(),
        ...(!requestEmbeddings && pagesIndexed ? { defer_vector_backfill: '1' } : {}),
      });
      closeIndexForReplacement(temp);

      // No async gap between close, same-volume rename and reopen. Windows requires released SQLite handles.
      if (this.db) {
        closeIndexForReplacement(this.db);
      } else {
        // An absent or corrupt previous database may have sidecars left by a crashed process.
        for (const suffix of SIDECARS) rmSync(this.databaseFile + suffix, { force: true });
      }
      this.catalogCache.close();
      this.catalogBodies.clear();
      this.db = undefined;
      this.vectors.clear();
      try {
        renameSync(tempFile, this.databaseFile);
      } finally {
        // If rename failed, the previous file is still at databaseFile.
        this.openExisting();
      }
      if (!this.db) throw new Error('Could not reopen the rebuilt search index');
      this.catalogOnlyPages = catalogOnlyPages;
      this.vectors.reloadFromStore(this.db);
      await this.rawIndex?.resetVectorPermissions();
      this.dirty = false;
      await this.rawIndex?.reconcile();
      if (requestEmbeddings && this.embeddingOptions) void this.backfillMissingEmbeddings();
      return { pagesIndexed, chunksIndexed, durationMs: performance.now() - started };
    } catch (error) {
      if (temp.open) temp.close();
      await rm(tempFile, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  markDirty(operation: string, error: unknown) {
    this.dirty = true;
    try {
      if (this.db) setIndexMeta(this.db, { index_dirty: '1' });
    } catch {
      // A failed or unwritable database can still be marked dirty in memory for this process.
    }
    console.warn('[search-index]', {
      operation,
      code: (error as NodeJS.ErrnoException | undefined)?.code,
      message: error instanceof Error && error.name !== 'YAMLException' ? error.message : 'Could not index Wiki data',
    });
  }
}
