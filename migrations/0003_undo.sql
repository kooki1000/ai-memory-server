-- Undo for deletes and edits. Only adds to the schema, so existing memories and
-- the code already running carry on unchanged.

-- Set when a memory is deleted. It is erased for good 30 days later.
ALTER TABLE memories ADD COLUMN deleted_at TEXT;

-- What a memory said before each edit, also kept for 30 days.
CREATE TABLE memory_history (
  -- AUTOINCREMENT, so a number is never given to a second version.
  version     INTEGER PRIMARY KEY AUTOINCREMENT,
  memory_id   TEXT NOT NULL,
  content     TEXT NOT NULL,
  type        TEXT NOT NULL,
  about       TEXT,
  source      TEXT,
  updated_at  TEXT NOT NULL,
  replaced_at TEXT NOT NULL
);

CREATE INDEX memory_history_by_memory ON memory_history (memory_id);

-- The database keeps the old version itself, so no edit can skip it.
CREATE TRIGGER memories_keep_old_version AFTER UPDATE OF content, type, about ON memories
WHEN old.content IS NOT new.content OR old.type IS NOT new.type OR old.about IS NOT new.about
BEGIN
  INSERT INTO memory_history (memory_id, content, type, about, source, updated_at, replaced_at)
  VALUES (old.id, old.content, old.type, old.about, old.source, old.updated_at, new.updated_at);
END;

-- Erasing a memory erases its earlier versions with it.
CREATE TRIGGER memories_erase_history AFTER DELETE ON memories BEGIN
  DELETE FROM memory_history WHERE memory_id = old.id;
END;
