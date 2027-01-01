// The admin console at /console, for the owner. It has its own sign-in, apart
// from the one apps use.
import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { passedAccess } from "./access";
import { notSetUp } from "./authorize";
import {
  ACTIVITY_DAYS,
  type Action,
  type Activity,
  type ConnectedApp,
  disconnect,
  disconnectAll,
  listApps,
  recentActivity,
  setAccess,
  toAccess,
} from "./connections";
import { clientAddress } from "./limits";
import { logSecurityEvent } from "./log";
import { ownerPassword, passwordVersion, tryPassword } from "./password";
import { endSession, hasSession, startSession } from "./session";
import { BRAND, WRONG_PASSWORD, card, escapeHtml, htmlPage, message, passwordField, tooMany } from "./ui";

const HOME = "/console/apps";

export const isConsolePath = (pathname: string) => pathname === "/console" || pathname.startsWith("/console/");

const notFound = () => new Response("Not found", { status: 404 });

/** 303 makes the browser fetch the next page, so reloading it doesn't send a form again. */
const seeOther = (location: string, cookie?: string) => {
  const headers = new Headers({ Location: location, "Cache-Control": "no-store" });
  if (cookie) headers.set("Set-Cookie", cookie);
  return new Response(null, { status: 303, headers });
};

function signInPage(error?: string): Promise<Response> {
  return card(
    "Sign in",
    `<div>
  <h1>Sign in</h1>
  <p class="muted">See and manage your connected apps.</p>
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
  return seeOther(HOME, cookie);
}

// Runs in the browser. The pages work without it. With it, the console changes in
// place instead of reloading: it fetches the page the server would have shown and
// swaps it in. It also saves a choice as soon as it's made, adds a Copy button,
// and shows times where you are.
const SCRIPT = `
const format = (options) => new Intl.DateTimeFormat("en-GB", options);
const clock = format({ hour: "2-digit", minute: "2-digit" });
const day = format({ day: "numeric", month: "short" });
const date = format({ day: "numeric", month: "short", year: "numeric" });

function localTimes() {
  const today = new Date();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  for (const time of document.querySelectorAll("time[datetime]")) {
    const at = new Date(time.dateTime);
    if (time.dataset.date !== undefined) { time.textContent = date.format(at); continue; }
    const near = at.toDateString() === today.toDateString() ? "today" :
      at.toDateString() === yesterday.toDateString() ? "yesterday" : null;
    let text = (near ?? day.format(at)) + ", " + clock.format(at);
    if (time.dataset.inline === undefined) text = text[0].toUpperCase() + text.slice(1);
    time.textContent = text;
  }
}

function enhance() {
  localTimes();
  for (const button of document.querySelectorAll("[data-copy]")) button.hidden = false;
  document.querySelector(".dialog [autofocus]")?.focus();
}

let latest = 0;
async function show(url, options, history_) {
  const turn = ++latest;
  let response, next;
  try {
    response = await fetch(url, options);
    next = new DOMParser().parseFromString(await response.text(), "text/html");
  } catch {}
  if (turn !== latest) return;
  // Signed out, refused or offline: let the browser load whatever comes next.
  if (!response?.ok || !next?.querySelector(".shell")) {
    location.assign(options ? location.href : url);
    return;
  }
  const focused = document.activeElement?.id;
  document.querySelector(".am").replaceWith(next.querySelector(".am"));
  document.title = next.title;
  const address = new URL(response.url);
  address.searchParams.delete("done");
  if (history_ && address.href !== location.href) history.pushState(null, "", address);
  enhance();
  if (focused) document.getElementById(focused)?.focus();
}

// Only links and forms that stay in the console. Signing in and out load normally.
const inPlace = (url) => url.origin === location.origin && url.pathname.startsWith("/console/apps");

document.addEventListener("click", (event) => {
  const copy = event.target.closest("[data-copy]");
  if (copy) {
    navigator.clipboard.writeText(copy.dataset.copy).then(() => { copy.textContent = "Copied"; });
    return;
  }
  const link = event.target.closest("a[href]");
  if (!link || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const url = new URL(link.href);
  if (!inPlace(url)) return;
  event.preventDefault();
  show(url, undefined, true);
});

document.addEventListener("submit", (event) => {
  const form = event.target;
  const url = new URL(form.action);
  if (form.method !== "post" || !inPlace(url)) return;
  event.preventDefault();
  show(url, { method: "POST", body: new URLSearchParams(new FormData(form, event.submitter)) }, true);
});

document.addEventListener("change", (event) => {
  if (event.target.closest("form.access")) event.target.form.requestSubmit();
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") document.querySelector(".dialog a[href]")?.click();
});

window.addEventListener("popstate", () => show(location.href, undefined, false));

document.documentElement.classList.add("js");
enhance();
`;

// What each page shows before the script rewrites it, or without one.
const utcDate = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const utcTime = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
});

const dateTag = (ms: number) => `<time datetime="${new Date(ms).toISOString()}" data-date>${utcDate.format(ms)}</time>`;
/** `inline` keeps "today" in lower case, for the middle of a sentence. */
const timeTag = (iso: string, inline = false) =>
  `<time datetime="${escapeHtml(iso)}"${inline ? " data-inline" : ""}>${utcTime.format(new Date(iso))} UTC</time>`;

const DID: Record<Action, string> = {
  saved: "Saved a memory",
  edited: "Edited a memory",
  confirmed: "Confirmed a memory",
  deleted: "Deleted a memory",
  erased: "Deleted a memory forever",
  restored: "Restored a memory",
  searched: "Searched memories",
  resumed: "Looked up a project",
  history: "Read earlier versions",
};

const icon = (path: string, size = 20) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;

const WEB = "M10 17a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM3 10h14M10 3c4 4.3 4 9.7 0 14M10 3c-4 4.3-4 9.7 0 14";
const PROGRAM = "M3 4h14v12H3zM6 8l2.2 2L6 12M10 12.5h4";
const PLUG = "M6.5 2.5v3M11.5 2.5v3M4.5 5.5h9v3a4.5 4.5 0 0 1-9 0zM9 13v2.5";
const SIGN_OUT = "M7 3H3.5v12H7M11.5 5.5L15 9l-3.5 3.5M15 9H7";

function appRow(app: ConnectedApp): string {
  const name = escapeHtml(app.name);
  const id = escapeHtml(app.id);
  const used = app.lastUsed ? `Last used ${timeTag(app.lastUsed, true)}` : "Not used yet";
  const option = (value: string, label: string) =>
    `<option value="${value}"${app.access === value ? " selected" : ""}>${label}</option>`;
  return `<tr>
  <td><div class="who"><span class="tile">${icon(app.host ? WEB : PROGRAM)}</span><div>
    <strong>${name}</strong>
    <div class="muted">${escapeHtml(app.host ?? "A program on your computer")}</div>
    <div class="meta">${used}</div>
  </div></div></td>
  <td><form class="access" method="post" action="/console/apps/access">
    <input type="hidden" name="id" value="${id}">
    <select class="field" name="access" id="access-${id}" autocomplete="off" aria-label="Access for ${name}">${option("full", "Read and write")}${option("read", "Read only")}</select>
    <button class="btn save">Save</button>
  </form></td>
  <td class="xs soft">${dateTag(app.connectedAt)}</td>
  <td class="xs soft">${app.lastUsed ? timeTag(app.lastUsed) : "Not used yet"}</td>
  <td><a class="btn danger" href="${HOME}?disconnect=${encodeURIComponent(app.id)}" aria-label="Disconnect ${name}">Disconnect</a></td>
</tr>`;
}

function appsCard(apps: ConnectedApp[]): string {
  if (apps.length === 0) {
    return `<section class="card" aria-label="Your apps">
  <div class="empty"><strong>No apps are connected</strong>Your memories are still here. Connect an app below to use them.</div>
</section>`;
  }
  return `<section class="card" aria-label="Your apps">
  <div class="chead"><h2>Your apps</h2></div>
  <table class="grid apps">
    <thead><tr>
      <th scope="col" class="c-app">App</th>
      <th scope="col" class="c-access">Access</th>
      <th scope="col" class="c-date">Connected</th>
      <th scope="col" class="c-used">Last used</th>
      <th scope="col" class="c-off"><span class="sr">Disconnect</span></th>
    </tr></thead>
    <tbody>${apps.map(appRow).join("\n")}</tbody>
  </table>
  <p class="cfoot">Read-only apps can search, but can't save, edit or delete. An app you don't use for 30 days is signed out by itself.</p>
</section>`;
}

const ACTIVITY_STEP = 50;
const ACTIVITY_FIRST = 5;
const ACTIVITY_MOST = 500;

function activityCard(activity: Activity[], shown: number): string {
  const rows = activity
    .slice(0, shown)
    .map(
      ({ app, action, at }) =>
        `<tr><td><strong>${escapeHtml(app)}</strong></td><td>${DID[action] ?? "Used your memory"}</td><td class="soft">${timeTag(at)}</td></tr>`,
    )
    .join("\n");
  const list =
    activity.length === 0
      ? `<div class="empty"><strong>Nothing yet</strong>What your apps do shows up here.</div>`
      : `<table class="grid log">
    <thead><tr><th scope="col" class="c-app">App</th><th scope="col" class="c-did">What it did</th><th scope="col" class="c-date">When</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
  const older =
    activity.length > shown && shown < ACTIVITY_MOST
      ? `<div class="cfoot"><a class="btn small" href="${HOME}?show=${Math.min(shown + ACTIVITY_STEP, ACTIVITY_MOST)}">Show older</a></div>`
      : "";
  return `<section class="card">
  <div class="chead"><h2>Recent activity</h2><p>If an app was active when you weren't using it, disconnect it. What was searched is never recorded, and entries are erased after ${ACTIVITY_DAYS} days.</p></div>
  ${list}
  ${older}
</section>`;
}

function connectCards(origin: string, anyApps: boolean): string {
  const address = escapeHtml(`${origin}/mcp`);
  const everything = anyApps
    ? `<section class="card pad">
    <h2>Disconnect everything</h2>
    <p>Use this if you think someone else has access. Every app is signed out at once. Your password and memories stay as they are. If they may know your password, change it too.</p>
    <div class="acts"><a class="btn danger" href="${HOME}?disconnect=all">Disconnect all apps</a></div>
  </section>`
    : "";
  return `<div class="cols">
  <section class="card pad">
    <h2>Connect another app</h2>
    <ol class="steps">
      <li><strong>Copy this address</strong>
        <div class="addr"><span class="field mono">${address}</span><button type="button" class="btn" data-copy="${address}" hidden>Copy</button></div>
      </li>
      <li><strong>Add it as a custom connector</strong><p class="muted">Claude, ChatGPT and programs on your computer are allowed. For any other app, first add its sign-in address to the <code>ALLOWED_REDIRECT_URIS</code> secret.</p></li>
      <li><strong>Sign in with your password</strong><p class="muted">You choose there whether the app can write or only read.</p></li>
    </ol>
  </section>
  ${everything}
</div>`;
}

function confirmDialog(target: string, apps: ConnectedApp[]): string {
  const app = apps.find(({ id }) => id === target);
  if (target !== "all" && !app) return "";
  const title = app ? `Disconnect ${escapeHtml(app.name)}?` : "Disconnect all apps?";
  const text = app
    ? "It will lose access to your memories within a minute. What it saved stays."
    : "Every app will lose access to your memories within a minute. What they saved stays.";
  const again = app ? "To use it again, connect it from the app and sign in." : "To use one again, connect it from the app and sign in.";
  return `<div class="veil">
  <div class="dialog" role="alertdialog" aria-modal="true" aria-labelledby="dlg-title" aria-describedby="dlg-text">
    <h2 id="dlg-title">${title}</h2>
    <p id="dlg-text">${text}</p>
    <p class="muted">${again}</p>
    <form class="acts" method="post" action="/console/apps/disconnect">
      <input type="hidden" name="id" value="${escapeHtml(target)}">
      <a class="btn" href="${HOME}" autofocus>Cancel</a>
      <button class="btn danger primary">${app ? "Disconnect" : "Disconnect all"}</button>
    </form>
  </div>
</div>`;
}

/** Only these words are shown after a change, never text from the address bar. */
const DONE: Record<string, string> = {
  access: "Access changed.",
  disconnected: "The app is disconnected.",
  "disconnected-all": "All apps are disconnected.",
};

async function appsPage(request: Request, env: Env, oauth: OAuthHelpers): Promise<Response> {
  const url = new URL(request.url);
  const shown = Math.min(Math.max(Math.trunc(Number(url.searchParams.get("show"))) || ACTIVITY_FIRST, ACTIVITY_FIRST), ACTIVITY_MOST);
  const [apps, activity] = await Promise.all([listApps(env.DB, oauth), recentActivity(env.DB, shown + 1)]);
  const dialog = confirmDialog(url.searchParams.get("disconnect") ?? "", apps);
  const code = url.searchParams.get("done") ?? "";
  const done = Object.hasOwn(DONE, code) ? DONE[code] : undefined;
  const toast = done ? `<div class="toast" role="status"><span>${done}</span><a class="btn" href="${HOME}">Dismiss</a></div>` : "";

  return htmlPage({
    title: "Connected apps",
    script: SCRIPT,
    body: `<div class="shell"${dialog ? " inert" : ""}>
<header class="side">
  ${BRAND}
  <nav class="nav" aria-label="Console">
    <a href="${HOME}" aria-current="page">${icon(PLUG, 18)} Connected apps <span class="count">${apps.length}</span></a>
  </nav>
  <div class="foot">
    <div><strong>Owner</strong><span>${escapeHtml(url.host)}</span></div>
    <form method="post" action="/console/sign-out"><button class="btn quiet icon" aria-label="Sign out" title="Sign out">${icon(SIGN_OUT, 18)}</button></form>
  </div>
</header>
<main class="main">
<div class="wrap">
  <div class="head"><h1>Connected apps</h1><p>Choose which apps can use your memory, and how much each one can do.</p></div>
  ${appsCard(apps)}
  ${activityCard(activity, shown)}
  ${connectCards(url.origin, apps.length > 0)}
</div>
</main>
</div>
${dialog}${toast}`,
  });
}

/** A sign-in's id, as the OAuth library makes them. */
const ID = /^[A-Za-z0-9_-]{1,64}$/;

async function change(pathname: string, env: Env, oauth: OAuthHelpers, form: FormData): Promise<Response> {
  const id = String(form.get("id") ?? "");
  if (pathname === "/console/apps/access" && ID.test(id)) {
    const access = toAccess(form.get("access"));
    await setAccess(env.DB, id, access);
    logSecurityEvent("app_access_changed", { id, access });
    return seeOther(`${HOME}?done=access`);
  }
  if (pathname === "/console/apps/disconnect" && id === "all") {
    await disconnectAll(env.DB, oauth);
    logSecurityEvent("all_apps_disconnected");
    return seeOther(`${HOME}?done=disconnected-all`);
  }
  if (pathname === "/console/apps/disconnect" && ID.test(id)) {
    await disconnect(env.DB, oauth, id);
    logSecurityEvent("app_disconnected", { id });
    return seeOther(`${HOME}?done=disconnected`);
  }
  return notFound();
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
    return change(pathname, env, oauth, form);
  }

  if (request.method !== "GET") {
    return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, POST" } });
  }
  if (!(await hasSession(env.DB, request, version))) {
    return pathname === "/console" ? signInPage() : seeOther("/console");
  }
  if (pathname === "/console") return seeOther(HOME);
  if (pathname === HOME) return appsPage(request, env, oauth);
  return notFound();
}
