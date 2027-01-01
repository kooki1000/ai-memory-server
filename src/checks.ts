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

// A label followed by what it labels, such as "password: ...", DB_PASSWORD=...,
// {"password": "..."} or "the PIN for the door is ...". An underscore counts as a
// break before the label, and quotes or bold marks may sit around the colon.
const MARK = "(?:[\"'`]|\\*\\*|__)?";
const LINK = `${MARK}\\s*(\\bis\\b|[:=])(?:\\*\\*|__)?\\s*["'\`]?([^\\s"'\`]+)`;
const LABELLED_PASSWORD = new RegExp(
  `(?<![a-z0-9])(password|passwd|passcode|pwd|pin)(?![a-z0-9])(?:\\s+code)?(?:\\s+(?:for|to|at|of|on)(?:\\s+[^\\s.:=]+){1,3}?)?${LINK}`,
  "gi",
);
const LABELLED_KEY = new RegExp(`(?<![a-z0-9])(?:api[ _-]?key|secret|token)(?:[_-](?:access|key|base|id))*${LINK}`, "gi");
// A password written into an address, as in postgres://user:password@host.
const ADDRESS_PASSWORD = /\b[a-z][a-z0-9+.-]{0,20}:\/\/[^\s/:@]{0,100}:[^\s/@]{1,100}@/i;

// Nothing more is said after the value, so it isn't the start of a sentence.
const ENDS_THERE = /^["'`*_]*[ \t]*(?:$|[\r\n,;(){}[\]<|.])/;
// Words that follow "password:" in a note about a password.
const NOT_A_PASSWORD = new Set("changed updated reset unchanged required hidden protected redacted stored saved kept managed".split(" "));

/** What kind of secret the text seems to hold. Only common forms are caught. */
export function findSecret(text: string): Secret | null {
  if (PRIVATE_KEY.test(text)) return "private_key";
  if (KNOWN_KEYS.some((pattern) => pattern.test(text))) return "api_key";
  if (ADDRESS_PASSWORD.test(text)) return "password";
  const trimmed = (value: string) => value.replace(/[.,;:!?)}\]>*_]+$/, "");
  for (const [, , raw] of text.matchAll(LABELLED_KEY)) {
    const value = trimmed(raw!);
    if (value.length >= 12 && /\d/.test(value) && /[a-z]/i.test(value)) return "api_key";
  }
  for (const match of text.matchAll(LABELLED_PASSWORD)) {
    const [whole, label, link, raw] = match;
    const value = trimmed(raw!);
    // "The password is in the safe" is fine. A digit or symbol gives a password
    // away, and so does a lone word after a colon.
    if (value.length >= 4 && /[\d!@#$%^&*+]/.test(value)) return "password";
    if (link!.toLowerCase() === "is" || label!.toLowerCase() === "pin") continue;
    if (value.length < 6 || NOT_A_PASSWORD.has(value.toLowerCase())) continue;
    if (ENDS_THERE.test(text.slice(match.index + whole.length))) return "password";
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

/** A memory as the page showed it. */
export interface Seen {
  id: string;
  updated_at: string;
}

/**
 * Deletes `drop`, but only while both are still as the page showed them, so a
 * page left open can't take the only copy or text it never showed. It is one
 * statement, so nothing can change between the check and the delete.
 */
export async function keepOne(db: D1Database, keep: Seen, drop: Seen): Promise<boolean> {
  const deleted = await db
    .prepare(
      `UPDATE memories SET deleted_at = ?1 WHERE id = ?2 AND updated_at = ?3 AND deleted_at IS NULL
       AND EXISTS (SELECT 1 FROM memories WHERE id = ?4 AND updated_at = ?5 AND deleted_at IS NULL)
       AND EXISTS (SELECT 1 FROM lookalikes WHERE (newer_id = ?4 AND older_id = ?2) OR (newer_id = ?2 AND older_id = ?4))
       RETURNING id`,
    )
    .bind(new Date().toISOString(), drop.id, drop.updated_at, keep.id, keep.updated_at)
    .first();
  return deleted !== null;
}

/** Takes a pair off the list, whichever way round it is given. False if it wasn't on it. */
export async function dismissPair(db: D1Database, one: string, other: string): Promise<boolean> {
  const { meta } = await db
    .prepare("DELETE FROM lookalikes WHERE (newer_id = ?1 AND older_id = ?2) OR (newer_id = ?2 AND older_id = ?1)")
    .bind(one, other)
    .run();
  return meta.changes > 0;
}
