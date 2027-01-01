import {
  AuthorizationError,
  CimdFetchError,
  type ConsentDescription,
  type OAuthHelpers,
} from "@cloudflare/workers-oauth-provider";
import { type Access, type AppProps, OWNER, toAccess } from "./connections";
import { allowStorageWrite, clientAddress } from "./limits";
import { logSecurityEvent } from "./log";
import { MIN_PASSWORD_LENGTH, ownerPassword, passwordVersion, tryPassword } from "./password";
import { allowedRedirect } from "./redirects";
import { WRONG_PASSWORD, card, escapeHtml, message, passwordField, tooMany } from "./ui";

interface Consent {
  details: ConsentDescription;
  handle: string;
  headers?: Headers;
  /** What was chosen on the last try. */
  access?: Access;
  error?: string;
}

function consentPage({ details, handle, headers, access = "full", error }: Consent): Promise<Response> {
  const publisher = details.clientDomain ? escapeHtml(details.clientDomain) : "Not verified";
  const ownName = details.clientDomain ? "" : " The app chose its own name.";
  // Someone else can start a sign-in and send you the link, so say when not to allow it.
  const warning = details.redirectIsLoopback
    ? "This gives access to a program on your computer. Continue only if you just started signing in from it."
    : "Continue only if you just started this sign-in from your app.";
  const choice = (value: Access, name: string, can: string) =>
    `<label class="pick"><input type="radio" name="access" value="${value}"${access === value ? " checked" : ""}><span>${name}<span>${can}</span></span></label>`;
  return card(
    `Connect ${details.clientName}?`,
    `<div>
  <h1>Connect ${escapeHtml(details.clientName)}?</h1>
  <p class="muted">It wants to use your memories.</p>
</div>
<dl class="facts">
  <dt>Published by</dt><dd>${publisher}</dd>
  <dt>Access sent to</dt><dd>${escapeHtml(details.redirectHost)}</dd>
</dl>
<form method="post">
  <input type="hidden" name="handle" value="${escapeHtml(handle)}">
  <fieldset>
    <legend>What it can do</legend>
    ${choice("full", "Read and write", "Search, save, edit and delete memories")}
    ${choice("read", "Read only", "Search memories")}
  </fieldset>
  <p class="callout">${warning}${ownName}</p>
  ${passwordField(error)}
  <div class="acts">
    <button class="btn primary" name="decision" value="allow">Allow</button>
    <button class="btn" name="decision" value="deny" formnovalidate>Deny</button>
  </div>
</form>`,
    error ? 401 : 200,
    headers,
  );
}

const redirect = (location: string, headers = new Headers()) => {
  headers.set("Location", location);
  return new Response(null, { status: 302, headers });
};

function unknownApp(redirectUri: string): Promise<Response> {
  logSecurityEvent("redirect_refused", { redirectUri: redirectUri.slice(0, 300) });
  return message(
    "App not allowed",
    `<p>This server only gives access to apps it knows, and this one would send it to:</p>
<p class="box mono">${escapeHtml(redirectUri)}</p>
<p>If that is an app you trust, add the address to the <code>ALLOWED_REDIRECT_URIS</code> secret.</p>`,
    403,
  );
}

const failed = (reason: string, status = 400) =>
  message("Sign-in failed", `<p>${reason}</p>\n<p class="muted">Nothing was shared. Start again from your app.</p>`, status);

async function showConsent(request: Request, env: Env, oauth: OAuthHelpers): Promise<Response> {
  // Each view stores a little state.
  if (!(await allowStorageWrite(env.DB, request, "sign-in"))) return tooMany();

  const authRequest = await oauth.parseAuthRequest(request);
  if (!allowedRedirect(env, authRequest.redirectUri)) return unknownApp(authRequest.redirectUri);
  // PKCE ties the sign-in to the app that started it. Require it from every app.
  if (!authRequest.codeChallenge || authRequest.codeChallengeMethod !== "S256") {
    return failed("This app's sign-in is missing a required protection (PKCE).");
  }
  const details = await oauth.describeConsent(authRequest);
  const consent = await oauth.beginConsent(authRequest);
  return consentPage({ details, handle: consent.handle, headers: consent.headers });
}

async function submitConsent(request: Request, env: Env, oauth: OAuthHelpers): Promise<Response> {
  // Another website could otherwise post wrong passwords from your browser and
  // lock you out. Refuse it before anything is counted.
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) {
    return failed("The form was sent from another website.", 403);
  }

  // A body that isn't a form reads as empty, which ends in a refusal.
  const form = await request.formData().catch(() => new FormData());
  const handle = String(form.get("handle") ?? "");

  if (form.get("decision") !== "allow") {
    const denied = await oauth.denyConsent(request, handle);
    return redirect(denied.redirectTo, denied.headers);
  }

  const access = toAccess(form.get("access"));
  const version = await passwordVersion(env);
  const result = await tryPassword(env, request, String(form.get("password") ?? ""));
  if (result === "locked") return tooMany();
  if (result === "wrong" || !version) {
    // Show the same form again. The sign-in it belongs to is still waiting.
    const authRequest = await oauth.parseAuthRequest(new Request(request.url));
    const details = await oauth.describeConsent(authRequest);
    return consentPage({ details, handle, access, error: WRONG_PASSWORD });
  }

  const approved = await oauth.approveConsent(request, handle);
  if (!allowedRedirect(env, approved.request.redirectUri)) return unknownApp(approved.request.redirectUri);
  const { clientName } = await oauth.describeConsent(approved.request);
  const app = clientName.slice(0, 100);
  const connectedAt = Date.now();
  const props: AppProps = { app, passwordVersion: version, access, connectedAt };
  const { redirectTo } = await oauth.completeAuthorization({
    request: approved.request,
    userId: OWNER,
    metadata: { app, access, connectedAt },
    scope: approved.request.scope,
    props,
  });
  logSecurityEvent("signed_in", { app, access, address: clientAddress(request) });
  return redirect(redirectTo, approved.headers);
}

export const notSetUp = () =>
  message(
    "Not set up yet",
    `<p>Set the <code>OWNER_PASSWORD</code> secret to at least ${MIN_PASSWORD_LENGTH} characters, then try again.</p>`,
    503,
  );

export async function authorize(request: Request, env: Env, oauth: OAuthHelpers): Promise<Response> {
  if (!ownerPassword(env)) return notSetUp();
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
      return failed(escapeHtml(error.description));
    }
    if (error instanceof CimdFetchError) {
      return failed("This app could not be verified.");
    }
    throw error;
  }
}
