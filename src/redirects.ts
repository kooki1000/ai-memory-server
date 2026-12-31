// Where a sign-in may send access. Without a list, anyone could register an app
// called "Claude" that sends it to their own server, and one password typed into
// that sign-in page would hand over every memory.

/** Claude on the web, desktop and mobile. */
const KNOWN_REDIRECTS = ["https://claude.ai/api/mcp/auth_callback"];

/** Programs on your own computer, such as Claude Code, listen on a port that varies. */
const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

/** `ALLOWED_REDIRECT_URIS` adds other apps: full addresses, separated by commas or spaces. */
export function allowedRedirect(env: Env, redirectUri: string): boolean {
  const extra = (env.ALLOWED_REDIRECT_URIS ?? "").split(/[\s,]+/).filter(Boolean);
  if (KNOWN_REDIRECTS.includes(redirectUri) || extra.includes(redirectUri)) return true;
  try {
    const url = new URL(redirectUri);
    return url.protocol === "http:" && LOOPBACK_HOSTS.includes(url.hostname);
  } catch {
    return false;
  }
}
