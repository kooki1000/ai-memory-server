// The apps that are signed in: what each may do, what it did, and cutting it off.
//
// The OAuth library keeps the sign-ins in KV, which can take a minute to catch up
// with a change. So anything that takes access away is also written to D1, which
// every request reads.
import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import type { Secret } from "./checks";
import { logSecurityEvent } from "./log";

/** What a signed-in app's tokens carry. */
export interface AppProps {
  app: string;
  passwordVersion: string;
  /** Chosen on the sign-in page. Missing on sign-ins from before there was a choice. */
  access?: Access;
  /** When the owner allowed it, in milliseconds. */
  connectedAt?: number;
  /** The id of the sign-in, added when the app gets its tokens. */
  connection?: string;
}

export type Access = "full" | "read";

// No app can restore or read history any more, but entries from when they could
// stay on the list for 30 days.
export type Action =
  | "saved"
  | "edited"
  | "confirmed"
  | "deleted"
  | "erased"
  | "restored"
  | "searched"
  | "resumed"
  | "history"
  | `refused_${Secret}`;

export interface ConnectedApp {
  id: string;
  name: string;
  /** Where the sign-in sent access, such as "claude.ai". Null for a program on this computer. */
  host: string | null;
  access: Access;
  connectedAt: number;
  lastUsed: string | null;
}

export interface Activity {
  app: string;
  action: Action;
  at: string;
}

/** Everything belongs to the one owner. */
export const OWNER = "owner";
export const ACTIVITY_DAYS = 30;
const DAY = 24 * 60 * 60 * 1000;
const DISCONNECTED_ALL = "disconnected_all_at";
const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

/** Anything but "full" is treated as read only. */
export const toAccess = (value: unknown): Access => (value === "full" ? "full" : "read");

async function disconnectedAllAt(db: D1Database): Promise<number> {
  const row = await db.prepare("SELECT value FROM settings WHERE key = ?").bind(DISCONNECTED_ALL).first<{ value: string }>();
  return row ? Number(row.value) : 0;
}

/** What this sign-in may do now, or null if it has been disconnected. */
export async function connectionAccess(db: D1Database, props: AppProps): Promise<Access | null> {
  const row = await db
    .prepare(
      `SELECT (SELECT value FROM settings WHERE key = ?1) AS cutoff, c.access, c.disconnected_at
       FROM (SELECT 1) LEFT JOIN connections c ON c.id = ?2`,
    )
    .bind(DISCONNECTED_ALL, props.connection ?? null)
    .first<{ cutoff: string | null; access: string | null; disconnected_at: string | null }>();
  if (!row || row.disconnected_at) return null;
  if (row.cutoff && (props.connectedAt ?? 0) <= Number(row.cutoff)) return null;
  // Sign-ins from before there was a choice could do everything, and still can.
  return toAccess(row.access ?? props.access ?? "full");
}

/** Adds to the activity list. A failure here mustn't undo or hide what the app just did. */
export async function recordUse(db: D1Database, props: AppProps, action: Action): Promise<void> {
  const at = new Date().toISOString();
  const statements = [db.prepare("INSERT INTO activity (app, action, at) VALUES (?, ?, ?)").bind(props.app, action, at)];
  if (props.connection) {
    statements.push(
      db
        .prepare(
          `INSERT INTO connections (id, last_used_at) VALUES (?1, ?2)
           ON CONFLICT (id) DO UPDATE SET last_used_at = ?2`,
        )
        .bind(props.connection, at),
    );
  }
  try {
    await db.batch(statements);
  } catch {
    logSecurityEvent("activity_not_recorded", { app: props.app, action });
  }
}

export async function recentActivity(db: D1Database, limit: number): Promise<Activity[]> {
  const since = new Date(Date.now() - ACTIVITY_DAYS * DAY).toISOString();
  const { results } = await db
    .prepare("SELECT app, action, at FROM activity WHERE at > ? ORDER BY at DESC, id DESC LIMIT ?")
    .bind(since, limit)
    .all<Activity>();
  return results;
}

async function allGrants(oauth: OAuthHelpers) {
  const grants = [];
  let cursor: string | undefined;
  do {
    const page = await oauth.listUserGrants(OWNER, cursor ? { cursor } : {});
    grants.push(...page.items);
    cursor = page.cursor;
  } while (cursor);
  return grants;
}

function hostOf(redirectUri: string | undefined): string | null {
  if (!redirectUri || !URL.canParse(redirectUri)) return null;
  const { hostname } = new URL(redirectUri);
  return LOOPBACK_HOSTS.includes(hostname) ? null : hostname;
}

/** The apps that can reach the memory now, the longest connected first. */
export async function listApps(db: D1Database, oauth: OAuthHelpers): Promise<ConnectedApp[]> {
  const [grants, cutoff, { results }] = await Promise.all([
    allGrants(oauth),
    disconnectedAllAt(db),
    db.prepare("SELECT id, access, last_used_at, disconnected_at FROM connections").all<{
      id: string;
      access: string | null;
      last_used_at: string | null;
      disconnected_at: string | null;
    }>(),
  ]);
  const rows = new Map(results.map((row) => [row.id, row]));
  return (
    grants
      // A sign-in without an expiry was allowed but never picked up by the app.
      .filter((grant) => grant.expiresAt !== undefined)
      .filter((grant) => !rows.get(grant.id)?.disconnected_at)
      .filter((grant) => !cutoff || (grant.metadata?.connectedAt ?? 0) > cutoff)
      .map((grant) => ({
        id: grant.id,
        name: String(grant.metadata?.app ?? "Unnamed app"),
        host: hostOf(grant.redirectUri),
        access: toAccess(rows.get(grant.id)?.access ?? grant.metadata?.access ?? "full"),
        connectedAt: Number(grant.metadata?.connectedAt ?? grant.createdAt * 1000),
        lastUsed: rows.get(grant.id)?.last_used_at ?? null,
      }))
      .sort((a, b) => a.connectedAt - b.connectedAt)
  );
}

export async function setAccess(db: D1Database, id: string, access: Access): Promise<void> {
  await db
    .prepare("INSERT INTO connections (id, access) VALUES (?1, ?2) ON CONFLICT (id) DO UPDATE SET access = ?2")
    .bind(id, access)
    .run();
}

export async function disconnect(db: D1Database, oauth: OAuthHelpers, id: string): Promise<void> {
  await db
    .prepare(
      `INSERT INTO connections (id, disconnected_at) VALUES (?1, ?2)
       ON CONFLICT (id) DO UPDATE SET disconnected_at = ?2`,
    )
    .bind(id, new Date().toISOString())
    .run();
  await oauth.revokeGrant(id, OWNER);
}

export async function disconnectAll(db: D1Database, oauth: OAuthHelpers): Promise<void> {
  // Refuses every sign-in made until now, including any the list below misses.
  await db
    .prepare("INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = ?2")
    .bind(DISCONNECTED_ALL, String(Date.now()))
    .run();
  for (const grant of await allGrants(oauth)) await oauth.revokeGrant(grant.id, OWNER);
}

/** Saves that were turned down, newest first. Only the reason was kept. */
export async function recentRefusals(db: D1Database, limit: number): Promise<Activity[]> {
  const since = new Date(Date.now() - ACTIVITY_DAYS * DAY).toISOString();
  const { results } = await db
    .prepare("SELECT app, action, at FROM activity WHERE at > ? AND action GLOB 'refused_*' ORDER BY at DESC, id DESC LIMIT ?")
    .bind(since, limit)
    .all<Activity>();
  return results;
}

/** Erases old activity, and marks for sign-ins that have long since expired. */
export async function purgeActivity(db: D1Database): Promise<void> {
  const activityCutoff = new Date(Date.now() - ACTIVITY_DAYS * DAY).toISOString();
  // A day longer than an unused sign-in lasts.
  const disconnectedCutoff = new Date(Date.now() - 31 * DAY).toISOString();
  await db.batch([
    db.prepare("DELETE FROM activity WHERE at < ?").bind(activityCutoff),
    db.prepare("DELETE FROM connections WHERE disconnected_at < ?").bind(disconnectedCutoff),
  ]);
}
