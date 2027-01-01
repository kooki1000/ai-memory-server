import { clearAttempts, clientAddress, takeAttempt } from "./limits";
import { logSecurityEvent } from "./log";

export const MIN_PASSWORD_LENGTH = 16;
const FIFTEEN_MINUTES = 15 * 60;

const sha256 = (text: string) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));

/** The owner password, or null when it is unset or too short to accept. */
export function ownerPassword(env: Env): string | null {
  const password = env.OWNER_PASSWORD ?? "";
  return password.length >= MIN_PASSWORD_LENGTH ? password : null;
}

/** Compares in constant time, so response timing says nothing about the password. */
export async function isOwnerPassword(env: Env, attempt: string): Promise<boolean> {
  const password = ownerPassword(env);
  if (!password) return false;
  const [expected, actual] = await Promise.all([sha256(password), sha256(attempt)]);
  return crypto.subtle.timingSafeEqual(expected, actual);
}

/**
 * A fingerprint of the current password, stored with each sign-in. Changing the
 * password changes it, which signs every app out.
 */
export async function passwordVersion(env: Env): Promise<string | null> {
  const password = ownerPassword(env);
  if (!password) return null;
  const digest = await sha256(`ai-memory password version\n${password}`);
  return [...new Uint8Array(digest, 0, 16)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * One try at the password, counted against the limits that the app sign-in page
 * and the console share.
 */
export async function tryPassword(env: Env, request: Request, attempt: string): Promise<"ok" | "wrong" | "locked"> {
  // Per address first, so one blocked caller can't use up everyone's allowance.
  const key = `password:${clientAddress(request)}`;
  const allowed =
    (await takeAttempt(env.DB, { key, max: 5, windowSeconds: FIFTEEN_MINUTES })) &&
    (await takeAttempt(env.DB, { key: "password:all", max: 100, windowSeconds: 60 * 60 }));
  if (!allowed) {
    logSecurityEvent("sign_in_locked_out", { address: clientAddress(request) });
    return "locked";
  }
  if (!(await isOwnerPassword(env, attempt))) {
    logSecurityEvent("wrong_password", { address: clientAddress(request) });
    return "wrong";
  }
  await clearAttempts(env.DB, key);
  return "ok";
}
