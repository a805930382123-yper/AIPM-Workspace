export const rawSearchSchema = `
  CREATE TABLE IF NOT EXISTS raw_docs (
    raw_id TEXT PRIMARY KEY,
    fingerprint TEXT NOT NULL,
    status_json TEXT NOT NULL,
    scope_json TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS raw_chunks (
    chunk_id TEXT PRIMARY KEY,
    raw_id TEXT NOT NULL REFERENCES raw_docs(raw_id) ON DELETE CASCADE,
    chunk_json TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_raw_chunks_doc ON raw_chunks(raw_id);
  CREATE VIRTUAL TABLE IF NOT EXISTS raw_chunks_fts USING fts5(
    chunk_id UNINDEXED, raw_id UNINDEXED, body_tokens,
    tokenize = "unicode61 remove_diacritics 0 tokenchars '-'"
  );
  CREATE VIRTUAL TABLE IF NOT EXISTS raw_chunks_vocab USING fts5vocab(raw_chunks_fts, row);
  CREATE TABLE IF NOT EXISTS raw_vectors (
    chunk_id TEXT PRIMARY KEY REFERENCES raw_chunks(chunk_id) ON DELETE CASCADE,
    permission_key TEXT NOT NULL,
    dimensions INTEGER NOT NULL,
    vector BLOB NOT NULL
  );
`;
