// The admin console at /console, for the owner. It has its own sign-in, apart
// from the one apps use.
import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { passedAccess } from "../access";
import { notSetUp } from "../authorize";
import { clientAddress } from "../limits";
import { logSecurityEvent } from "../log";
import { ownerPassword, passwordVersion, tryPassword } from "../password";
import { endSession, hasSession, startSession } from "../session";
import { WRONG_PASSWORD, card, message, passwordField, tooMany } from "../ui";
import { appsPage, changeApps } from "./apps";
import { changeChecks, checksPage } from "./checks";
import { APPS, CHECKS, MEMORIES, PROJECTS } from "./frame";
import { changeMemory, exportMemories, memoriesPage } from "./memories";
import { changeProjects, projectsPage } from "./projects";
import { seeOther } from "./respond";

export const isConsolePath = (pathname: string) => pathname === "/console" || pathname.startsWith("/console/");

const notFound = () => new Response("Not found", { status: 404 });

function signInPage(error?: string): Promise<Response> {
  return card(
    "Sign in",
    `<div>
  <h1>Sign in</h1>
  <p class="muted">See and manage your memories and connected apps.</p>
</div>
<form method="post" action="/console/sign-in">
  ${passwordField(error)}
  <div class="acts one"><button class="btn primary">Sign in</button></div>
</form>
<p class="muted">You'll be signed out after 30 minutes without activity.</p>`,
    error ? 401 : 200,
  );
}

async function signIn(request: Request, env: Env, version: string, form: FormData): Promise<Response> {
  const result = await tryPassword(env, request, String(form.get("password") ?? ""));
  if (result === "locked") return tooMany();
  if (result === "wrong") return signInPage(WRONG_PASSWORD);
  const cookie = await startSession(env.DB, version);
  logSecurityEvent("console_signed_in", { address: clientAddress(request) });
  return seeOther(MEMORIES, cookie);
}

export async function adminConsole(request: Request, env: Env, oauth: OAuthHelpers): Promise<Response> {
  // Where Access is set up, it has to cover /console too. Until it does, the
  // console looks like any other address that isn't there.
  if (!(await passedAccess(request, env))) {
    logSecurityEvent("console_refused_without_access");
    return notFound();
  }
  if (!ownerPassword(env)) return notSetUp();
  const version = (await passwordVersion(env))!;
  const url = new URL(request.url);
  const { pathname } = url;

  if (request.method === "POST") {
    // Browsers always say where a form was sent from. Refuse other websites.
    if (request.headers.get("Origin") !== url.origin) {
      return message("Not allowed", "<p>The form was sent from another website.</p>", 403);
    }
    const form = await request.formData().catch(() => new FormData());
    if (pathname === "/console/sign-in") return signIn(request, env, version, form);
    if (pathname === "/console/sign-out") return seeOther("/console", await endSession(env.DB, request));
    if (!(await hasSession(env.DB, request, version))) return seeOther("/console");
    const changed =
      (await changeApps(pathname, env, oauth, form)) ??
      (await changeMemory(pathname, env, form, url)) ??
      (await changeProjects(pathname, env, form)) ??
      (await changeChecks(pathname, env, form));
    return changed ?? notFound();
  }

  if (request.method !== "GET") {
    return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, POST" } });
  }
  if (!(await hasSession(env.DB, request, version))) {
    return pathname === "/console" ? signInPage() : seeOther("/console");
  }
  if (pathname === "/console") return seeOther(MEMORIES);
  if (pathname === MEMORIES) return memoriesPage(url, env);
  if (pathname === `${MEMORIES}/export`) return exportMemories(env);
  if (pathname === PROJECTS) return projectsPage(url, env);
  if (pathname === APPS) return appsPage(request, env, oauth);
  if (pathname === CHECKS) return checksPage(url, env);
  return notFound();
}
