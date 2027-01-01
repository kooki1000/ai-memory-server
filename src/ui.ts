// What every page shares: the frame, the security headers and the font.
import font from "@fontsource-variable/geist/files/geist-latin-wght-normal.woff2";
import favicon from "./favicon.png";
import { STYLES } from "./styles";

export const FONT_PATH = "/fonts/geist.woff2";
// A 16 by 16 pixel brain, saved at 192px so it stays sharp. Not /favicon.ico, which
// browsers ask for by themselves: visitors to the bare address shouldn't get it.
export const ICON_PATH = "/favicon.png";

const serveFile = (bytes: ArrayBuffer, type: string) =>
  new Response(bytes, {
    headers: { "Content-Type": type, "Cache-Control": "public, max-age=2592000", "X-Content-Type-Options": "nosniff" },
  });

export const serveFont = () => serveFile(font, "font/woff2");
export const serveIcon = () => serveFile(favicon, "image/png");

export const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

const LOGO = `<svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true"><rect x="1" y="1" width="20" height="20" rx="5" fill="currentColor"/><path d="M6 7.5h10M6 11h10M6 14.5h5.5" stroke="var(--surface)" stroke-width="1.8" stroke-linecap="round" fill="none"/></svg>`;

export const BRAND = `<div class="brand">${LOGO} AI Memory</div>`;

interface Page {
  title: string;
  /** HTML: escape anything that came from outside before putting it in. */
  body: string;
  status?: number;
  headers?: Headers;
  /** Allowed to run by its hash. No other script can. */
  script?: string;
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

export async function htmlPage({ title, body, status = 200, headers = new Headers(), script }: Page): Promise<Response> {
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  // No form-action rule: browsers would apply it to the redirect back to the app too.
  const policy = ["default-src 'none'", "style-src 'unsafe-inline'", "font-src 'self'", "img-src 'self'", "base-uri 'none'", "frame-ancestors 'none'"];
  // The script may only run as written, and may only talk to this server.
  if (script) policy.push(`script-src 'sha256-${await sha256(script)}'`, "connect-src 'self'");
  headers.set("Content-Security-Policy", policy.join("; "));
  headers.set("X-Frame-Options", "DENY");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "same-origin");
  const html = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>
<link rel="icon" type="image/png" href="${ICON_PATH}">
<style>${STYLES}</style>
<div class="am">
${body}
</div>
${script ? `<script>${script}</script>` : ""}
</html>`;
  return new Response(html, { status, headers });
}

/** A sign-in page: one card in the middle. */
export function card(title: string, content: string, status = 200, headers = new Headers()): Promise<Response> {
  return htmlPage({
    title,
    status,
    headers,
    body: `<main class="gate">
${BRAND}
<div class="card door">
${content}
</div>
</main>`,
  });
}

/** A card with a heading and a few words. `body` is HTML. */
export const message = (title: string, body: string, status = 200) =>
  card(title, `<h1>${escapeHtml(title)}</h1>\n${body}`, status);

export const passwordField = (error?: string) => `<div>
  <label class="label" for="pw">Your password</label>
  <input class="field" id="pw" type="password" name="password" autocomplete="current-password" required autofocus${error ? ` aria-invalid="true" aria-describedby="pw-err"` : ""}>
  ${error ? `<p class="err" id="pw-err">${escapeHtml(error)}</p>` : ""}
</div>`;

export const WRONG_PASSWORD = "Wrong password. Five wrong tries lock this page for 15 minutes.";

export const tooMany = () =>
  card(
    "Too many attempts",
    `<span class="tile orange"><svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 17a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM10 6v4l2.6 1.6"/></svg></span>
<h1>Too many attempts</h1>
<p>Wait a while, then try again.</p>
<p class="muted">After five wrong passwords, this page is locked for 15 minutes. Apps that are already connected keep working.</p>`,
    429,
  );
