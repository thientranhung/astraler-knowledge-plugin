-- KB Prj: the second brain of ONE project (one instance = one project = one D1). Hybrid search over document sections,
-- a change log for recent_changes, tokens (read / write) and the PM's question queue.
CREATE TABLE docs (
  file_path TEXT PRIMARY KEY,          -- path inside the project, e.g. kb/cards/coin.md
  title TEXT NOT NULL,
  file_hash TEXT NOT NULL,             -- the client's hash (kb.py), stored and compared verbatim
  kind TEXT NOT NULL CHECK (kind IN ('card','ledger','source','warning','changelog')),
  maturity TEXT NOT NULL CHECK (maturity IN ('draft','review','final','superseded','unknown')),
  read INTEGER,                        -- 0/1, only meaningful for kind = 'source'
  author TEXT,
  fetched_at TEXT,
  provenance_note TEXT,
  section_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE sections (
  id TEXT PRIMARY KEY,                 -- sha256(file_path|heading_path|ord|part)[0:32]
  file_path TEXT NOT NULL REFERENCES docs(file_path),
  doc_title TEXT NOT NULL,
  heading_path TEXT NOT NULL,
  ord INTEGER NOT NULL,
  part INTEGER NOT NULL DEFAULT 0,
  body TEXT NOT NULL,
  content_hash TEXT NOT NULL,          -- sha256(doc_title|heading_path|body): re-embed only when it changes
  embedding BLOB,                      -- 1024 x float32 LE, so Vectorize can be rebuilt without re-embedding
  embedding_model TEXT DEFAULT '@cf/baai/bge-m3',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_sections_file ON sections(file_path, ord, part);

CREATE VIRTUAL TABLE sections_fts USING fts5(
  doc_title, heading_path, body, content='sections', content_rowid='rowid', tokenize='unicode61 remove_diacritics 2'
);
CREATE TRIGGER sections_ai AFTER INSERT ON sections BEGIN
  INSERT INTO sections_fts(rowid, doc_title, heading_path, body) VALUES (new.rowid, new.doc_title, new.heading_path, new.body);
END;
CREATE TRIGGER sections_ad AFTER DELETE ON sections BEGIN
  INSERT INTO sections_fts(sections_fts, rowid, doc_title, heading_path, body) VALUES ('delete', old.rowid, old.doc_title, old.heading_path, old.body);
END;
CREATE TRIGGER sections_au AFTER UPDATE ON sections BEGIN
  INSERT INTO sections_fts(sections_fts, rowid, doc_title, heading_path, body) VALUES ('delete', old.rowid, old.doc_title, old.heading_path, old.body);
  INSERT INTO sections_fts(rowid, doc_title, heading_path, body) VALUES (new.rowid, new.doc_title, new.heading_path, new.body);
END;

-- Append-only: one row per section added, changed or removed (a removed section no longer exists anywhere else).
CREATE TABLE changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  file_path TEXT NOT NULL,
  heading_path TEXT NOT NULL,
  change TEXT NOT NULL CHECK (change IN ('added','changed','removed')),
  kind TEXT NOT NULL,
  maturity TEXT NOT NULL
);
CREATE INDEX idx_changes_at ON changes(at);

CREATE TABLE ingest_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  file_path TEXT NOT NULL,
  file_hash TEXT,
  action TEXT NOT NULL CHECK (action IN ('ingest','delete')),
  status TEXT NOT NULL CHECK (status IN ('ok','skipped','failed')),
  sections INTEGER DEFAULT 0,
  embedded INTEGER DEFAULT 0,
  deleted INTEGER DEFAULT 0,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Only the SHA-256 of a token is stored. write = the PM pushes through /docs etc.; read = a reader's key for /mcp and /authorize.
CREATE TABLE tokens (
  token_hash TEXT PRIMARY KEY,
  label TEXT NOT NULL,                 -- who or which team holds it; the identity of a session (asked_by)
  role TEXT NOT NULL CHECK (role IN ('read','write')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  revoked_at TEXT
);

CREATE TABLE questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asked_by TEXT NOT NULL,
  channel TEXT NOT NULL,
  question TEXT NOT NULL,
  context TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','answered','dropped')),
  answer_ref TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_questions_status ON questions(status, id);
