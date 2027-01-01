// Checks on what apps save: refusing passwords and keys, and pointing out
// memories that say much the same thing. The owner can turn either off.
import { type Memory, searchMemories } from "./memory";

export interface Checks {
  /** Point out similar memories after a save. */
  similar: boolean;
  /** Refuse text that looks like a password or a key. */
  secrets: boolean;
}

const SETTING: Record<keyof Checks, string> = { similar: "check_similar", secrets: "check_secrets" };

/** Both are on until the owner turns them off. */
export async function getChecks(db: D1Database): Promise<Checks> {
  const { results } = await db
    .prepare("SELECT key, value FROM settings WHERE key IN (?, ?)")
    .bind(SETTING.similar, SETTING.secrets)
    .all<{ key: string; value: string }>();
  const off = new Set(results.filter(({ value }) => value === "off").map(({ key }) => key));
  return { similar: !off.has(SETTING.similar), secrets: !off.has(SETTING.secrets) };
}

export async function setCheck(db: D1Database, check: keyof Checks, on: boolean): Promise<void> {
  await db
    .prepare("INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = ?2")
    .bind(SETTING[check], on ? "on" : "off")
    .run();
}

export type Secret = "private_key" | "api_key" | "password";

const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY( BLOCK)?-----/;

// Keys that say what they are by how they start.
const KNOWN_KEYS = [
  /\bsk-[A-Za-z0-9_-]{20,}/, // OpenAI, Anthropic
  /\b[sr]k_(live|test)_[A-Za-z0-9]{16,}/, // Stripe
  /\bgh[pousr]_[A-Za-z0-9]{30,}/, // GitHub
  /\bgithub_pat_[A-Za-z0-9_]{40,}/,
  /\bglpat-[A-Za-z0-9_-]{20,}/, // GitLab
  /\b(AKIA|ASIA)[0-9A-Z]{16}\b/, // AWS
  /\bAIza[0-9A-Za-z_-]{35}/, // Google
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/, // Slack
  /\bnpm_[A-Za-z0-9]{36}/,
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, // A signed token
];

// A label followed by what it labels, such as "password: ..." or "the PIN for the door is ...".
const LABELLED_PASSWORD =
  /\b(password|passwd|passcode|pwd|pin)\b(?:\s+code)?(?:\s+(?:for|to|at|of|on)(?:\s+[^\s.:=]+){1,3}?)?\s*(\bis\b|[:=])\s*["'`]?([^\s"'`]+)/gi;
const LABELLED_KEY = /\b(api[ _-]?key|secret|token)\b\s*(?:\bis\b|[:=])\s*["'`]?([^\s"'`]+)/gi;

/** What kind of secret the text seems to hold. Only common forms are caught. */
export function findSecret(text: string): Secret | null {
  if (PRIVATE_KEY.test(text)) return "private_key";
  if (KNOWN_KEYS.some((pattern) => pattern.test(text))) return "api_key";
  const trimmed = (value: string) => value.replace(/[.,;:!?)]+$/, "");
  for (const [, , raw] of text.matchAll(LABELLED_KEY)) {
    const value = trimmed(raw!);
    if (value.length >= 12 && /\d/.test(value) && /[a-z]/i.test(value)) return "api_key";
  }
  for (const [, label, link, raw] of text.matchAll(LABELLED_PASSWORD)) {
    const value = trimmed(raw!);
    // "The password is in the safe" is fine. A digit or symbol gives a password
    // away, and so does writing it straight after a colon.
    if (value.length >= 4 && /[\d!@#$%^&*+]/.test(value)) return "password";
    if (link!.toLowerCase() !== "is" && label!.toLowerCase() !== "pin" && value.length >= 6) return "password";
  }
  return null;
}

// Words that say nothing about what a memory is about.
const FILLER = new Set(
  ("a about also an and are as at be been but by can could did do does for from had has have he her his how i if in into is it " +
    "its me my not of on or our she so than that the their them then there these they this those to was we were what when where " +
    "which who will with would you your").split(" "),
);

function words(text: string): Set<string> {
  const found = text.toLowerCase().replace(/(?:n['’]t|['’](?:s|t|d|m|ll|re|ve))(?![\p{L}\p{N}])/gu, " ").match(/[\p{L}\p{N}\p{M}]+/gu);
  // Dropping a final "s" is enough to match most plurals.
  return new Set((found ?? []).filter((word) => !FILLER.has(word)).map((word) => (word.length > 3 ? word.replace(/s$/, "") : word)));
}

type Compared = Pick<Memory, "content" | "type" | "about">;

/** Whether two memories may say the same thing twice. A guess from the words they share. */
export function looksAlike(a: Compared, b: Compared): boolean {
  const subject = (memory: Compared) => memory.about?.toLowerCase();
  if (a.about && b.about && subject(a) !== subject(b)) return false;
  // A project is meant to have one memory saying where it stands.
  if (a.type === "project" && b.type === "project" && a.about && b.about) return true;

  const one = words(a.content);
  const other = words(b.content);
  const same = one.size === other.size && [...one].every((word) => other.has(word));
  if (same) return one.size > 0;
  // A subject's name is in most memories about it, so it tells them apart from nothing.
  for (const word of words(`${a.about ?? ""} ${b.about ?? ""}`)) {
    one.delete(word);
    other.delete(word);
  }
  const shared = [...one].filter((word) => other.has(word)).length;
  return shared >= 3 && shared / Math.min(one.size, other.size) >= 0.5;
}

const MOST_SIMILAR = 3;

/** Saved memories that look like this one, best matches first. */
export async function findSimilar(db: D1Database, memory: Memory): Promise<Memory[]> {
  const candidates = await searchMemories(db, { query: memory.content, limit: 20 });
  if (memory.type === "project" && memory.about) {
    candidates.unshift(...(await searchMemories(db, { type: "project", about: memory.about, limit: MOST_SIMILAR + 1 })));
  }
  const unique = new Map(candidates.filter(({ id }) => id !== memory.id).map((found) => [found.id, found]));
  return [...unique.values()].filter((found) => looksAlike(memory, found)).slice(0, MOST_SIMILAR);
}

export async function recordLookalikes(db: D1Database, newer: string, older: string[]): Promise<void> {
  const insert = db.prepare("INSERT OR IGNORE INTO lookalikes (newer_id, older_id) VALUES (?, ?)");
  await db.batch(older.map((id) => insert.bind(newer, id)));
}

export interface Side {
  id: string;
  content: string;
  source: string | null;
  updated_at: string;
}

/** The one changed last comes first. */
export type Pair = [newer: Side, older: Side];

// A pair only counts while neither memory is deleted.
const LIVE_PAIRS = `FROM lookalikes l
  JOIN memories a ON a.id = l.newer_id AND a.deleted_at IS NULL
  JOIN memories b ON b.id = l.older_id AND b.deleted_at IS NULL`;

export async function countPairs(db: D1Database): Promise<number> {
  const row = await db.prepare(`SELECT COUNT(*) AS pairs ${LIVE_PAIRS}`).first<{ pairs: number }>();
  return row!.pairs;
}

export async function listPairs(db: D1Database, limit: number): Promise<Pair[]> {
  const columns = (table: "a" | "b") =>
    ["id", "content", "source", "updated_at"].map((name) => `${table}.${name} AS ${table}_${name}`).join(", ");
  const { results } = await db
    .prepare(`SELECT ${columns("a")}, ${columns("b")} ${LIVE_PAIRS} ORDER BY a.created_at DESC, b.created_at DESC LIMIT ?`)
    .bind(limit)
    .all<Record<string, string>>();
  return results.map((row) => {
    const side = (table: "a" | "b"): Side => ({
      id: row[`${table}_id`]!,
      content: row[`${table}_content`]!,
      source: row[`${table}_source`] ?? null,
      updated_at: row[`${table}_updated_at`]!,
    });
    const [a, b] = [side("a"), side("b")];
    return a.updated_at >= b.updated_at ? [a, b] : [b, a];
  });
}

/** Takes a pair off the list, whichever way round it is given. False if it wasn't on it. */
export async function dismissPair(db: D1Database, one: string, other: string): Promise<boolean> {
  const { meta } = await db
    .prepare("DELETE FROM lookalikes WHERE (newer_id = ?1 AND older_id = ?2) OR (newer_id = ?2 AND older_id = ?1)")
    .bind(one, other)
    .run();
  return meta.changes > 0;
}
