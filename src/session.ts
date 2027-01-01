// Sign-ins to the console. The browser holds a random value in a cookie, and the
// database holds its hash.

const IDLE_SECONDS = 30 * 60;
/** However busy, a sign-in ends after this long. */
const MAX_SECONDS = 12 * 60 * 60;
const COOKIE = "__Host-console";
const ATTRIBUTES = "Path=/; Secure; HttpOnly; SameSite=Strict";

const now = () => Math.floor(Date.now() / 1000);

const hex = (bytes: Uint8Array) => [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");

const hash = async (value: string) =>
  hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));

function cookieValue(request: Request): string | null {
  for (const part of (request.headers.get("Cookie") ?? "").split(";")) {
    const [name, value] = part.trim().split("=");
    if (name === COOKIE && value) return value;
  }
  return null;
}

/** Returns the Set-Cookie header for a new sign-in. */
export async function startSession(db: D1Database, passwordVersion: string): Promise<string> {
  const value = hex(crypto.getRandomValues(new Uint8Array(32)));
  const time = now();
  await db
    .prepare("INSERT INTO console_sessions (id, password_version, created_at, last_seen_at) VALUES (?, ?, ?, ?)")
    .bind(await hash(value), passwordVersion, time, time)
    .run();
  return `${COOKIE}=${value}; ${ATTRIBUTES}`;
}

/** Whether the request is signed in. Counts as activity, so the idle time starts again. */
export async function hasSession(db: D1Database, request: Request, passwordVersion: string): Promise<boolean> {
  const value = cookieValue(request);
  if (!value) return false;
  const time = now();
  const row = await db
    .prepare(
      `UPDATE console_sessions SET last_seen_at = ?1
       WHERE id = ?2 AND password_version = ?3 AND last_seen_at > ?4 AND created_at > ?5 RETURNING 1`,
    )
    .bind(time, await hash(value), passwordVersion, time - IDLE_SECONDS, time - MAX_SECONDS)
    .first();
  return row !== null;
}

/** Signs out, and returns the Set-Cookie header that clears the cookie. */
export async function endSession(db: D1Database, request: Request): Promise<string> {
  const value = cookieValue(request);
  if (value) await db.prepare("DELETE FROM console_sessions WHERE id = ?").bind(await hash(value)).run();
  return `${COOKIE}=; Max-Age=0; ${ATTRIBUTES}`;
}

export async function purgeSessions(db: D1Database): Promise<void> {
  await db.prepare("DELETE FROM console_sessions WHERE last_seen_at < ?").bind(now() - IDLE_SECONDS).run();
}
