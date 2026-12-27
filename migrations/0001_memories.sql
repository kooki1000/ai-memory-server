CREATE TABLE memories (
  id         TEXT PRIMARY KEY,
  content    TEXT NOT NULL,
  type       TEXT NOT NULL DEFAULT 'note',
  about      TEXT,
  source     TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Keyword index over content and about. It points at the rows above instead of
-- keeping a second copy of the text, and the triggers keep it in step.
CREATE VIRTUAL TABLE memories_fts USING fts5(
  content,
  about,
  content = 'memories',
  content_rowid = 'rowid',
  tokenize = 'porter unicode61 remove_diacritics 2'
);

-- Remove a deleted memory's words from the index at once, not at some later merge.
INSERT INTO memories_fts (memories_fts, rank) VALUES ('secure-delete', 1);

CREATE TRIGGER memories_after_insert AFTER INSERT ON memories BEGIN
  INSERT INTO memories_fts (rowid, content, about) VALUES (new.rowid, new.content, new.about);
END;

CREATE TRIGGER memories_after_delete AFTER DELETE ON memories BEGIN
  INSERT INTO memories_fts (memories_fts, rowid, content, about) VALUES ('delete', old.rowid, old.content, old.about);
END;

CREATE TRIGGER memories_after_update AFTER UPDATE ON memories BEGIN
  INSERT INTO memories_fts (memories_fts, rowid, content, about) VALUES ('delete', old.rowid, old.content, old.about);
  INSERT INTO memories_fts (rowid, content, about) VALUES (new.rowid, new.content, new.about);
END;
