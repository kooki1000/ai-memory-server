-- The admin console: what each connected app may do, what it did, and the
-- console's own sign-ins. Only adds to the schema.

-- One row per connected app, keyed by the sign-in it came from.
CREATE TABLE connections (
  id              TEXT PRIMARY KEY,
  -- 'full' or 'read'. NULL means as chosen when the app signed in.
  access          TEXT,
  last_used_at    TEXT,
  disconnected_at TEXT
);

-- The app, the action and the time. Never anything from a search or a memory.
CREATE TABLE activity (
  id     INTEGER PRIMARY KEY,
  app    TEXT NOT NULL,
  action TEXT NOT NULL,
  at     TEXT NOT NULL
);

CREATE INDEX activity_by_time ON activity (at);

CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE console_sessions (
  -- A hash of the cookie, so reading the database doesn't hand out a session.
  id               TEXT PRIMARY KEY,
  password_version TEXT NOT NULL,
  created_at       INTEGER NOT NULL,
  last_seen_at     INTEGER NOT NULL
);
