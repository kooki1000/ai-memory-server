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
  limit?: number;
}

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

  const where: string[] = [];
  const values: (string | number)[] = [];
  if (match) {
    where.push("memories_fts MATCH ?");
    values.push(match);
  }
  if (options.type) {
    where.push("m.type = ?");
    values.push(options.type);
  }
  if (options.about?.trim()) {
    where.push("m.about = ? COLLATE NOCASE");
    values.push(options.about.trim());
  }

  const from = match ? "memories_fts JOIN memories m ON m.rowid = memories_fts.rowid" : "memories m";
  const order = match ? "bm25(memories_fts), m.updated_at DESC" : "m.updated_at DESC, m.rowid DESC";
  const filter = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  values.push(options.limit ?? 10);

  const { results } = await db
    .prepare(`SELECT ${COLUMNS} FROM ${from} ${filter} ORDER BY ${order} LIMIT ?`)
    .bind(...values)
    .all<Memory>();
  return results;
}

/**
 * Returns the memory as it now reads, or null if nothing was changed: no memory
 * has that id, or it no longer reads as of `readAt`. The old text isn't kept.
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
       WHERE id = ?${unchangedSince.length > 0 ? " AND updated_at = ?" : ""}
       RETURNING ${COLUMN_NAMES.join(", ")}`,
    )
    .bind(...changed.map(([, value]) => value), id, ...unchangedSince)
    .first<Memory>();
}

export async function memoryExists(db: D1Database, id: string): Promise<boolean> {
  return (await db.prepare("SELECT 1 FROM memories WHERE id = ?").bind(id).first()) !== null;
}

export async function deleteMemory(db: D1Database, id: string): Promise<boolean> {
  const deleted = await db.prepare("DELETE FROM memories WHERE id = ? RETURNING id").bind(id).first();
  return deleted !== null;
}
