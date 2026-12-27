export const MIN_PASSWORD_LENGTH = 16;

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
