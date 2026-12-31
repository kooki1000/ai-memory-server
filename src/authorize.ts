import {
  AuthorizationError,
  CimdFetchError,
  type ConsentDescription,
  type OAuthHelpers,
} from "@cloudflare/workers-oauth-provider";
import { allowStorageWrite, clearAttempts, clientAddress, takeAttempt } from "./limits";
import { logSecurityEvent } from "./log";
import { MIN_PASSWORD_LENGTH, isOwnerPassword, ownerPassword, passwordVersion } from "./password";
import { allowedRedirect } from "./redirects";

/** What a signed-in app's tokens carry. */
export interface AppProps {
  app: string;
  passwordVersion: string;
}

const FIFTEEN_MINUTES = 15 * 60;

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/** `body` is HTML: escape anything that came from outside before putting it in. */
export function page(title: string, body: string, status = 200, headers = new Headers()): Response {
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  // No form-action rule: browsers would apply it to the redirect back to the app too.
  headers.set(
    "Content-Security-Policy",
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
  );
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "same-origin");
  const html = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: light dark; font-family: system-ui, sans-serif; line-height: 1.5; }
  body { max-width: 26rem; margin: 3rem auto; padding: 0 1rem; }
  input { box-sizing: border-box; width: 100%; padding: 0.5rem; font: inherit; }
  button { padding: 0.5rem 1.25rem; margin-right: 0.5rem; font: inherit; }
  strong { overflow-wrap: anywhere; }
</style>
<h1>${escapeHtml(title)}</h1>
${body}
</html>`;
  return new Response(html, { status, headers });
}

function consentPage(details: ConsentDescription, handle: string, headers: Headers): Response {
  const publisher = details.clientDomain
    ? `Published by <strong>${escapeHtml(details.clientDomain)}</strong>.`
    : "The app chose this name itself, so it isn't verified.";
  // Someone else can start a sign-in and send you the link, so say when not to allow it.
  const warning = details.redirectIsLoopback
    ? "<p><strong>This gives access to a program on your computer.</strong> Continue only if you just started signing in from it.</p>"
    : "<p><strong>Continue only if you just started this sign-in from your app.</strong></p>";
  return page(
    `Connect ${details.clientName}?`,
    `<p>It will be able to read, add, change and delete your memories.</p>
<p>${publisher} Access is sent to <strong>${escapeHtml(details.redirectHost)}</strong>.</p>
${warning}
<form method="post">
  <input type="hidden" name="handle" value="${escapeHtml(handle)}">
  <p><label>Your password<br><input type="password" name="password" autocomplete="current-password" autofocus></label></p>
  <button name="decision" value="allow">Allow</button>
  <button name="decision" value="deny">Deny</button>
</form>`,
    200,
    headers,
  );
}

const redirect = (location: string, headers = new Headers()) => {
  headers.set("Location", location);
  return new Response(null, { status: 302, headers });
};

const tooMany = () => page("Too many attempts", "<p>Wait a while, then try again.</p>", 429);

function unknownApp(redirectUri: string): Response {
  logSecurityEvent("redirect_refused", { redirectUri: redirectUri.slice(0, 300) });
  return page(
    "App not allowed",
    `<p>This server only gives access to apps it knows, and this one would send it to
<strong>${escapeHtml(redirectUri)}</strong>.</p>
<p>If that is an app you trust, add the address to the <code>ALLOWED_REDIRECT_URIS</code> secret.</p>`,
    403,
  );
}

async function showConsent(request: Request, env: Env, oauth: OAuthHelpers): Promise<Response> {
  // Each view stores a little state.
  if (!(await allowStorageWrite(env.DB, request, "sign-in"))) return tooMany();

  const authRequest = await oauth.parseAuthRequest(request);
  if (!allowedRedirect(env, authRequest.redirectUri)) return unknownApp(authRequest.redirectUri);
  // PKCE ties the sign-in to the app that started it. Require it from every app.
  if (!authRequest.codeChallenge || authRequest.codeChallengeMethod !== "S256") {
    return page("Sign-in failed", "<p>This app's sign-in is missing a required protection (PKCE).</p>", 400);
  }
  const details = await oauth.describeConsent(authRequest);
  const consent = await oauth.beginConsent(authRequest);
  return consentPage(details, consent.handle, consent.headers);
}

async function submitConsent(request: Request, env: Env, oauth: OAuthHelpers): Promise<Response> {
  // Another website could otherwise post wrong passwords from your browser and
  // lock you out. Refuse it before anything is counted.
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) {
    return page("Sign-in failed", "<p>Start again from your app.</p>", 403);
  }

  // A body that isn't a form reads as empty, which ends in a refusal.
  const form = await request.formData().catch(() => new FormData());
  const handle = String(form.get("handle") ?? "");

  if (form.get("decision") !== "allow") {
    const denied = await oauth.denyConsent(request, handle);
    return redirect(denied.redirectTo, denied.headers);
  }

  // Per address first, so one blocked caller can't use up everyone's allowance.
  const key = `password:${clientAddress(request)}`;
  const allowed =
    (await takeAttempt(env.DB, { key, max: 5, windowSeconds: FIFTEEN_MINUTES })) &&
    (await takeAttempt(env.DB, { key: "password:all", max: 100, windowSeconds: 60 * 60 }));
  if (!allowed) {
    logSecurityEvent("sign_in_locked_out", { address: clientAddress(request) });
    return tooMany();
  }

  const version = await passwordVersion(env);
  if (!version || !(await isOwnerPassword(env, String(form.get("password") ?? "")))) {
    logSecurityEvent("wrong_password", { address: clientAddress(request) });
    const { search } = new URL(request.url);
    return page("Wrong password", `<p><a href="${escapeHtml(search)}">Try again</a></p>`, 401);
  }
  await clearAttempts(env.DB, key);

  const approved = await oauth.approveConsent(request, handle);
  if (!allowedRedirect(env, approved.request.redirectUri)) return unknownApp(approved.request.redirectUri);
  const { clientName } = await oauth.describeConsent(approved.request);
  const props: AppProps = { app: clientName.slice(0, 100), passwordVersion: version };
  const { redirectTo } = await oauth.completeAuthorization({
    request: approved.request,
    userId: "owner",
    metadata: { app: props.app },
    scope: approved.request.scope,
    props,
  });
  logSecurityEvent("signed_in", { app: props.app, address: clientAddress(request) });
  return redirect(redirectTo, approved.headers);
}

export async function authorize(request: Request, env: Env, oauth: OAuthHelpers): Promise<Response> {
  if (!ownerPassword(env)) {
    return page(
      "Not set up yet",
      `<p>Set the <code>OWNER_PASSWORD</code> secret to at least ${MIN_PASSWORD_LENGTH} characters, then try again.</p>`,
      503,
    );
  }
  try {
    if (request.method === "GET") return await showConsent(request, env, oauth);
    if (request.method === "POST") return await submitConsent(request, env, oauth);
    return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, POST" } });
  } catch (error) {
    // Redirect back to the app only when the library says it is safe to, and it's one we know.
    if (error instanceof AuthorizationError && error.redirectTo) {
      return allowedRedirect(env, error.redirectTo.split("?")[0] ?? "")
        ? redirect(error.redirectTo)
        : unknownApp(error.redirectTo.split("?")[0] ?? "");
    }
    if (error instanceof AuthorizationError) {
      return page("Sign-in failed", `<p>${escapeHtml(error.description)} Start again from your app.</p>`, 400);
    }
    if (error instanceof CimdFetchError) {
      return page("Sign-in failed", "<p>This app could not be verified.</p>", 400);
    }
    throw error;
  }
}
