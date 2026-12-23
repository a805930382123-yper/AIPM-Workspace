import { DirectoryProjectionCache } from './directory-projection.ts';
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import type Database from 'better-sqlite3';
import type { WikiSearchIndexer } from './indexer.ts';

type Table = 'raw_meta' | 'meeting_meta' | 'blueprint_meta' | 'weekly_plan_meta' | 'prompt_meta';

const listKey = (table: Table, strict = false) =>
  table + (table === 'blueprint_meta' ? ':v4' : '') + (strict ? ':strict' : '');

export async function metadataStamp(file: string) {
  const { dev, ino, mtimeNs, ctimeNs, size } = await lstat(file, { bigint: true });
  return [dev, ino, size, mtimeNs, ctimeNs].join(':');
}

export class WorkspaceMetadata {
  private readonly lists = new DirectoryProjectionCache();
  private connection?: Database.Database;
  private dataVersion?: number;
  private readonly batch = new Map<Table, Map<string, { file_stamp: string; summary_json: string }>>();
  close() {
    this.lists.close();
    this.batch.clear();
    this.connection = undefined;
  }
  invalidate(table: Table) {
    this.lists.invalidate(listKey(table));
    this.lists.invalidate(listKey(table, true));
  }
  async list<T>(table: Table, dirs: string[], load: () => Promise<T>, strict = false): Promise<T> {
    const index = this.index();
    if (!index?.projectionReady()) return load();
    let db: Database.Database;
    let version: number;
    try {
      db = index.read((db) => db);
      version = Number(db.pragma('data_version', { simple: true }));
    } catch (error) {
      this.recover(index, table, error);
      return load();
    }
    if (this.connection !== db || this.dataVersion !== version) {
      this.lists.close();
      this.batch.clear();
      this.connection = db;
      this.dataVersion = version;
    }
    return this.lists.read(listKey(table, strict), dirs, async () => {
      let rows;
      try {
        rows = db
          .prepare<[], { file_path: string; file_stamp: string; summary_json: string }>(
            `SELECT file_path,file_stamp,summary_json FROM ${table}`,
          )
          .all();
      } catch (error) {
        this.recover(index, table, error);
        return load();
      }
      const batch = new Map(rows.map((row) => [row.file_path, row]));
      this.batch.set(table, batch);
      try {
        const result = await load();
        if (batch.size && db.open && this.batch.get(table) === batch) {
          try {
            const remove = db.prepare<[string, string]>(`DELETE FROM ${table} WHERE file_path=? AND file_stamp=?`);
            db.transaction(() => {
              for (const [file, row] of batch) remove.run(file, row.file_stamp);
            })();
          } catch (error) {
            this.recover(index, table, error);
          }
        }
        return result;
      } finally {
        if (this.batch.get(table) === batch) this.batch.delete(table);
      }
    });
  }
  private recover(index: WikiSearchIndexer, table: Table, error: unknown) {
    if (index.availability !== 'ready') return;
    this.lists.close();
    this.batch.clear();
    index.recoverProjection(table, error);
  }
  private readonly statements = new WeakMap<
    Database.Database,
    Map<
      Table,
      {
        get: Database.Statement<[string, string], { summary_json: string }>;
        put: Database.Statement<[string, string, string]>;
      }
    >
  >();
  constructor(
    private readonly root: string,
    private readonly index: () => WikiSearchIndexer | undefined,
  ) {}

  async project<T>(table: Table, file: string, fileStamp: string, read: () => Promise<T>): Promise<T> {
    const index = this.index();
    if (index?.availability !== 'ready') return read();
    const stamp = table === 'blueprint_meta' ? fileStamp + ':v4' : fileStamp;
    const key = path.relative(this.root, file);
    let db: Database.Database;
    try {
      db = index.read((db) => db);
      const batch = this.batch.get(table);
      const row = batch?.get(key);
      batch?.delete(key);
      if (row?.file_stamp === stamp) return JSON.parse(row.summary_json) as T;
    } catch (error) {
      this.recover(index, table, error);
      return read();
    }
    let byTable = this.statements.get(db);
    if (!byTable) this.statements.set(db, (byTable = new Map()));
    let statements = byTable.get(table);
    try {
      if (!statements) {
        statements = {
          get: db.prepare(`SELECT summary_json FROM ${table} WHERE file_path = ? AND file_stamp = ?`),
          put: db.prepare(`INSERT INTO ${table} (file_path,file_stamp,summary_json) VALUES (?,?,?)
            ON CONFLICT(file_path) DO UPDATE SET file_stamp=excluded.file_stamp, summary_json=excluded.summary_json`),
        };
        byTable.set(table, statements);
      }
      const hit = this.batch.has(table) ? undefined : statements.get.get(key, stamp);
      if (hit) return JSON.parse(hit.summary_json) as T;
    } catch (error) {
      this.recover(index, table, error);
      return read();
    }
    const summary = await read();
    if (db.open && index.availability === 'ready') {
      try {
        statements.put.run(key, stamp, JSON.stringify(summary));
      } catch (error) {
        this.recover(index, table, error);
      }
    }
    return summary;
  }
}
