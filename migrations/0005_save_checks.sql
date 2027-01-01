-- Save checks: memories that looked alike when one was saved. The switches for
-- the checks live in `settings`. Only adds to the schema.

-- One row per pair, until the owner says to keep both.
CREATE TABLE lookalikes (
  newer_id TEXT NOT NULL,
  older_id TEXT NOT NULL,
  PRIMARY KEY (newer_id, older_id)
);

CREATE TRIGGER memories_erase_lookalikes AFTER DELETE ON memories BEGIN
  DELETE FROM lookalikes WHERE newer_id = old.id OR older_id = old.id;
END;
