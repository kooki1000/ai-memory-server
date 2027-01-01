export const MEMORY_TYPES = ["note", "person", "project", "chat", "decision"] as const;
export type MemoryType = (typeof MEMORY_TYPES)[number];

export interface Memory {
  id: string;
  content: string;
  type: MemoryType;
  about: string | null;
  source: string | null;
  created_at: string;
  updated_at: string;
  /** Present when it is old enough that the user should be asked if it is still true. */
  stale?: true;
  /** Only on memories listed as deleted. */
  deleted_at?: string;
}

/** What a memory said before an edit. */
export interface Version {
  version: number;
  content: string;
  type: MemoryType;
  about: string | null;
  source: string | null;
  updated_at: string;
  replaced_at: string;
}

export interface NewMemory {
  content: string;
  type?: MemoryType;
  about?: string;
  source?: string;
}

/** What to change. Anything left out stays as it is. */
export interface MemoryChanges {
  content?: string;
  type?: MemoryType;
  /** An empty string removes the name. */
  about?: string;
  source?: string;
}

export interface SearchOptions {
  query?: string;
  type?: MemoryType;
  about?: string;
  /** Only memories whose text this app wrote. */
  source?: string;
  /** Deleted memories that can still be restored, instead of current ones. */
  deleted?: boolean;
  /** Kinds to leave out. */
  except?: MemoryType[];
  /** Only memories due for a check, oldest first. */
  stale?: boolean;
  limit?: number;
}

/** How long deleted memories and replaced text can be brought back. */
export const KEEP_DAYS = 30;
/** How long a memory can go unchanged and unconfirmed before it is flagged. */
export const STALE_AFTER_DAYS = 180;

/** Anything changed or confirmed before this moment is due for a check. */
const staleBefore = () => new Date(Date.now() - STALE_AFTER_DAYS * 24 * 60 * 60 * 1000).toISOString();

const COLUMN_NAMES = ["id", "content", "type", "about", "source", "created_at", "updated_at"];
const COLUMNS = COLUMN_NAMES.map((name) => `m.${name}`).join(", ");

// Words so common that they would match almost every memory.
const STOP_WORDS = new Set(
  "a an and are about at be did do does for from have how i in is it me my of on or the to was we what when where who with you".split(" "),
);

// The "s" in "what's" or the "t" in "don't" would otherwise become a search word
// that matches every possessive.
const CONTRACTION_ENDINGS = /(?:n['’]t|['’](?:s|t|d|m|ll|re|ve))(?![\p{L}\p{N}])/gu;

export async function saveMemory(db: D1Database, input: NewMemory): Promise<Memory> {
  const now = new Date().toISOString();
  const memory: Memory = {
    id: crypto.randomUUID(),
    content: input.content,
    type: input.type ?? "note",
    about: input.about?.trim() || null,
    source: input.source ?? null,
    created_at: now,
    updated_at: now,
  };
  await db
    .prepare(
      "INSERT INTO memories (id, content, type, about, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(memory.id, memory.content, memory.type, memory.about, memory.source, memory.created_at, memory.updated_at)
    .run();
  return memory;
}

/**
 * Turns free text into an FTS5 query. Each word is quoted, so punctuation or
 * words like NOT can't be read as search syntax. Words are joined with OR and
 * ranking puts the memories that match more of them first.
 */
export function toFtsQuery(text: string): string | null {
  const words = text.toLowerCase().replace(CONTRACTION_ENDINGS, " ").match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
  const meaningful = words.filter((word) => !STOP_WORDS.has(word));
  const chosen = (meaningful.length > 0 ? meaningful : words).slice(0, 20);
  if (chosen.length === 0) return null;
  // Very short words match whole words only; longer ones also match as prefixes.
  return chosen.map((word) => (word.length < 3 ? `"${word}"` : `"${word}"*`)).join(" OR ");
}

/** Best matches first when there is a query, otherwise newest first. */
export async function searchMemories(db: D1Database, options: SearchOptions = {}): Promise<Memory[]> {
  const text = options.query?.trim();
  const match = text ? toFtsQuery(text) : null;
  // A query with no searchable words must not fall back to listing everything.
  if (text && !match) return [];

  const where = [options.deleted ? "m.deleted_at IS NOT NULL" : "m.deleted_at IS NULL"];
  const values: (string | number)[] = [];
  if (match) {
    where.push("memories_fts MATCH ?");
    values.push(match);
  }
  if (options.type) {
    where.push("m.type = ?");
    values.push(options.type);
  }
  if (options.except?.length) {
    where.push(`m.type NOT IN (${options.except.map(() => "?").join(", ")})`);
    values.push(...options.except);
  }
  if (options.about?.trim()) {
    where.push("m.about = ? COLLATE NOCASE");
    values.push(options.about.trim());
  }
  if (options.source) {
    where.push("m.source = ?");
    values.push(options.source);
  }
  const cutoff = staleBefore();
  if (options.stale) {
    // A chat summary records what was said then, so it can't go out of date.
    where.push("m.type <> 'chat' AND m.updated_at < ?");
    values.push(cutoff);
  }

  const from = match ? "memories_fts JOIN memories m ON m.rowid = memories_fts.rowid" : "memories m";
  const columns = options.deleted ? `${COLUMNS}, m.deleted_at` : COLUMNS;
  const newest = options.deleted ? "m.deleted_at DESC" : "m.updated_at DESC";
  const byAge = options.stale ? "m.updated_at, m.rowid" : `${newest}, m.rowid DESC`;
  const order = match ? "bm25(memories_fts), m.updated_at DESC" : byAge;
  values.push(options.limit ?? 10);

  const { results } = await db
    .prepare(`SELECT ${columns} FROM ${from} WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT ?`)
    .bind(...values)
    .all<Memory>();
  return results.map((memory) =>
    !options.deleted && memory.type !== "chat" && memory.updated_at < cutoff ? { ...memory, stale: true as const } : memory,
  );
}

/** One memory, deleted or not. */
export async function getMemory(db: D1Database, id: string): Promise<Memory | null> {
  const memory = await db
    .prepare(`SELECT ${COLUMNS}, m.deleted_at FROM memories m WHERE m.id = ?`)
    .bind(id)
    .first<Memory & { deleted_at: string | null }>();
  if (!memory) return null;
  const { deleted_at, ...rest } = memory;
  if (deleted_at) return { ...rest, deleted_at };
  return rest.type !== "chat" && rest.updated_at < staleBefore() ? { ...rest, stale: true } : rest;
}

export async function countMemories(
  db: D1Database,
): Promise<{ current: number; stale: number; deleted: number; projects: number }> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) FILTER (WHERE deleted_at IS NULL) AS current,
              COUNT(*) FILTER (WHERE deleted_at IS NULL AND type <> 'chat' AND updated_at < ?) AS stale,
              COUNT(*) FILTER (WHERE deleted_at IS NOT NULL) AS deleted,
              COUNT(DISTINCT about COLLATE NOCASE) FILTER (WHERE deleted_at IS NULL AND type IN ('project', 'decision')) AS projects
       FROM memories`,
    )
    .bind(staleBefore())
    .first<{ current: number; stale: number; deleted: number; projects: number }>();
  return row!;
}

/** The names and apps that current memories can be filtered by. */
export async function filterValues(db: D1Database): Promise<{ abouts: string[]; sources: string[] }> {
  const distinct = async (column: "about" | "source") => {
    const { results } = await db
      .prepare(
        `SELECT ${column} AS value FROM memories WHERE deleted_at IS NULL AND ${column} IS NOT NULL
         GROUP BY ${column} ${column === "about" ? "COLLATE NOCASE" : ""} ORDER BY ${column} COLLATE NOCASE LIMIT 200`,
      )
      .all<{ value: string }>();
    return results.map(({ value }) => value);
  };
  const [abouts, sources] = await Promise.all([distinct("about"), distinct("source")]);
  return { abouts, sources };
}

/** Everything that isn't deleted, for an export. */
export async function allMemories(db: D1Database): Promise<Memory[]> {
  const { results } = await db
    .prepare(`SELECT ${COLUMNS} FROM memories m WHERE m.deleted_at IS NULL ORDER BY m.about COLLATE NOCASE, m.created_at`)
    .all<Memory>();
  return results;
}

/** Names that have project or decision memories, most recently touched first. */
export async function listProjects(db: D1Database): Promise<{ name: string; updated_at: string }[]> {
  // With MAX(), SQLite takes `about` from the newest row, so its spelling wins.
  const { results } = await db
    .prepare(
      `SELECT about AS name, MAX(updated_at) AS updated_at FROM memories
       WHERE type IN ('project', 'decision') AND about IS NOT NULL AND deleted_at IS NULL
       GROUP BY about COLLATE NOCASE ORDER BY updated_at DESC LIMIT 20`,
    )
    .all<{ name: string; updated_at: string }>();
  return results;
}

export interface ProjectSummary {
  name: string;
  /** How many current memories are about it, of any type. */
  memories: number;
  updated_at: string;
  /** Its newest summary of where it stands, if one is saved. */
  state: { content: string; stale: boolean } | null;
}

/**
 * Every project for the console, most recently changed first. The same names as
 * `listProjects`, with more about each.
 */
export async function projectSummaries(db: D1Database): Promise<ProjectSummary[]> {
  // One pass: the row placed first for a name is its newest project memory, or
  // failing that its newest decision. A name with neither isn't a project.
  const name = "PARTITION BY about COLLATE NOCASE";
  const { results } = await db
    .prepare(
      `SELECT name, type, content, written, memories, updated_at FROM (
         SELECT about AS name, type, content, updated_at AS written,
                COUNT(*) OVER (${name}) AS memories,
                MAX(updated_at) OVER (${name}) AS updated_at,
                ROW_NUMBER() OVER (${name} ORDER BY CASE type WHEN 'project' THEN 0 WHEN 'decision' THEN 1 ELSE 2 END,
                                   updated_at DESC, rowid DESC) AS place
         FROM memories WHERE deleted_at IS NULL AND about IS NOT NULL
       ) WHERE place = 1 AND type IN ('project', 'decision') ORDER BY updated_at DESC`,
    )
    .all<{ name: string; type: MemoryType; content: string; written: string; memories: number; updated_at: string }>();
  const cutoff = staleBefore();
  return results.map(({ name, type, content, written, memories, updated_at }) => ({
    name,
    memories,
    updated_at,
    state: type === "project" ? { content, stale: written < cutoff } : null,
  }));
}

/** How many current memories of each type are about a name, and when each type last changed. */
export async function countAbout(db: D1Database, name: string) {
  const { results } = await db
    .prepare(
      `SELECT type, COUNT(*) AS memories, MAX(updated_at) AS updated_at FROM memories
       WHERE about = ? COLLATE NOCASE AND deleted_at IS NULL GROUP BY type`,
    )
    .bind(name.trim())
    .all<{ type: MemoryType; memories: number; updated_at: string }>();
  return results;
}

/** What someone needs to carry on with a project, each list newest first. */
export async function resumeProject(db: D1Database, name: string) {
  const [state, decisions, recent] = await Promise.all([
    searchMemories(db, { about: name, type: "project", limit: 3 }),
    searchMemories(db, { about: name, type: "decision", limit: 10 }),
    // Older states and decisions are left out, so they don't pass for something else.
    searchMemories(db, { about: name, except: ["project", "decision"], limit: 5 }),
  ]);
  return { state, decisions, recent };
}

/**
 * Returns the memory as it now reads, or null if nothing was changed: no memory
 * has that id, or it no longer reads as of `readAt`.
 */
export async function updateMemory(
  db: D1Database,
  id: string,
  changes: MemoryChanges,
  readAt?: string,
): Promise<Memory | null> {
  const fields = {
    content: changes.content,
    type: changes.type,
    about: changes.about === undefined ? undefined : changes.about.trim() || null,
    source: changes.source,
    updated_at: new Date().toISOString(),
  };
  // Column names are the keys above, never anything the caller sent.
  const changed = Object.entries(fields).filter(([, value]) => value !== undefined);
  const unchangedSince = readAt === undefined ? [] : [readAt];
  return db
    .prepare(
      `UPDATE memories SET ${changed.map(([column]) => `${column} = ?`).join(", ")}
       WHERE id = ? AND deleted_at IS NULL${unchangedSince.length > 0 ? " AND updated_at = ?" : ""}
       RETURNING ${COLUMN_NAMES.join(", ")}`,
    )
    .bind(...changed.map(([, value]) => value), id, ...unchangedSince)
    .first<Memory>();
}

export async function memoryExists(db: D1Database, id: string): Promise<boolean> {
  const found = await db.prepare("SELECT 1 FROM memories WHERE id = ? AND deleted_at IS NULL").bind(id).first();
  return found !== null;
}

/** Hides a memory. It can be restored until it is purged. */
export async function deleteMemory(db: D1Database, id: string): Promise<boolean> {
  const deleted = await db
    .prepare("UPDATE memories SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL RETURNING id")
    .bind(new Date().toISOString(), id)
    .first();
  return deleted !== null;
}

/** Erases a memory and its earlier versions, whether or not it was deleted first. */
export async function eraseMemory(db: D1Database, id: string): Promise<boolean> {
  const erased = await db.prepare("DELETE FROM memories WHERE id = ? RETURNING id").bind(id).first();
  return erased !== null;
}

/** Brings back a deleted memory, or null if no deleted memory has that id. */
export async function undeleteMemory(db: D1Database, id: string): Promise<Memory | null> {
  return db
    .prepare(
      `UPDATE memories SET deleted_at = NULL WHERE id = ? AND deleted_at IS NOT NULL
       RETURNING ${COLUMN_NAMES.join(", ")}`,
    )
    .bind(id)
    .first<Memory>();
}

/** How many earlier versions come in one go. */
export const HISTORY_PAGE = 20;

/** Earlier versions, newest first. `before` carries on from an older version number. */
export async function memoryHistory(
  db: D1Database,
  id: string,
  before = Number.MAX_SAFE_INTEGER,
): Promise<{ versions: Version[]; more: boolean }> {
  // One extra row shows whether there are older ones.
  const { results } = await db
    .prepare(
      `SELECT version, content, type, about, source, updated_at, replaced_at FROM memory_history
       WHERE memory_id = ? AND version < ? ORDER BY version DESC LIMIT ?`,
    )
    .bind(id, before, HISTORY_PAGE + 1)
    .all<Version>();
  return { versions: results.slice(0, HISTORY_PAGE), more: results.length > HISTORY_PAGE };
}

/**
 * Puts an earlier version back, also bringing the memory back if it was deleted.
 * What it replaces becomes a version too, so this can be undone. Null if the
 * memory has no such version.
 */
export async function restoreVersion(db: D1Database, id: string, version: number): Promise<Memory | null> {
  return db
    .prepare(
      `UPDATE memories SET (content, type, about, source) =
         (SELECT content, type, about, source FROM memory_history WHERE version = ?1),
         updated_at = ?2, deleted_at = NULL
       WHERE id = ?3 AND EXISTS (SELECT 1 FROM memory_history WHERE version = ?1 AND memory_id = ?3)
       RETURNING ${COLUMN_NAMES.join(", ")}`,
    )
    .bind(version, new Date().toISOString(), id)
    .first<Memory>();
}

/** Erases what was deleted or replaced more than `KEEP_DAYS` ago. */
export async function purgeExpired(db: D1Database): Promise<void> {
  const cutoff = new Date(Date.now() - KEEP_DAYS * 24 * 60 * 60 * 1000).toISOString();
  await db.batch([
    db.prepare("DELETE FROM memories WHERE deleted_at < ?").bind(cutoff),
    db.prepare("DELETE FROM memory_history WHERE replaced_at < ?").bind(cutoff),
  ]);
}
