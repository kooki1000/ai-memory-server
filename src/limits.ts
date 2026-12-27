export interface Limit {
  key: string;
  max: number;
  windowSeconds: number;
}

/**
 * Counts one attempt and says whether it is still within the limit. Counting and
 * reading happen in one statement, so parallel requests can't slip past.
 */
export async function takeAttempt(db: D1Database, { key, max, windowSeconds }: Limit): Promise<boolean> {
  const now = Math.floor(Date.now() / 1000);
  const row = await db
    .prepare(
      `INSERT INTO attempts (key, count, window_start) VALUES (?1, 1, ?2)
       ON CONFLICT (key) DO UPDATE SET
         count = CASE WHEN window_start <= ?2 - ?3 THEN 1 ELSE count + 1 END,
         window_start = CASE WHEN window_start <= ?2 - ?3 THEN ?2 ELSE window_start END
       RETURNING count`,
    )
    .bind(key, now, windowSeconds)
    .first<{ count: number }>();
  return row !== null && row.count <= max;
}

export async function clearAttempts(db: D1Database, key: string): Promise<void> {
  // Also drops counters that have gone quiet, so the table stays small.
  const dayAgo = Math.floor(Date.now() / 1000) - 24 * 60 * 60;
  await db.prepare("DELETE FROM attempts WHERE key = ? OR window_start < ?").bind(key, dayAgo).run();
}

// Cloudflare's free plan allows 1,000 KV writes a day, and once they are gone
// connected apps can't refresh their tokens. These cap the writes that someone
// without the password can cause.
const STORAGE_ALLOWANCES = {
  // Opening the sign-in page, or registering an app.
  "sign-in": { perAddress: 40, overall: 200 },
  // Token requests signed with an app's own key, each remembered to stop replays.
  "signed-token": { perAddress: 100, overall: 200 },
};

export async function allowStorageWrite(
  db: D1Database,
  request: Request,
  purpose: keyof typeof STORAGE_ALLOWANCES,
): Promise<boolean> {
  const { perAddress, overall } = STORAGE_ALLOWANCES[purpose];
  const windowSeconds = 24 * 60 * 60;
  // Per address first, so one blocked caller can't use up everyone's allowance.
  return (
    (await takeAttempt(db, { key: `${purpose}:${clientAddress(request)}`, max: perAddress, windowSeconds })) &&
    (await takeAttempt(db, { key: `${purpose}:all`, max: overall, windowSeconds }))
  );
}

/** The caller's address. IPv6 is grouped by /64, which one person usually owns all of. */
export function clientAddress(request: Request): string {
  const ip = request.headers.get("CF-Connecting-IP") ?? "local";
  if (!ip.includes(":") || ip.includes(".")) return ip;
  const [head = "", tail = ""] = ip.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return groups
    .slice(0, 4)
    .map((group) => parseInt(group, 16).toString(16))
    .join(":");
}
