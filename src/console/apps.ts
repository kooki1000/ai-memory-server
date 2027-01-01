// The Connected apps page.
import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { usesAccess } from "../access";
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
} from "../connections";
import { countPairs } from "../checks";
import { logSecurityEvent } from "../log";
import { countMemories } from "../memory";
import { escapeHtml } from "../ui";
import { seeOther } from "./respond";
import { APPS as HOME, consolePage, dateTag, icon, timeTag, toast } from "./frame";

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
  refused_api_key: "Tried to save an API key, refused",
  refused_password: "Tried to save a password, refused",
  refused_private_key: "Tried to save a private key, refused",
};

const WEB = "M10 17a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM3 10h14M10 3c4 4.3 4 9.7 0 14M10 3c-4 4.3-4 9.7 0 14";
const PROGRAM = "M3 4h14v12H3zM6 8l2.2 2L6 12M10 12.5h4";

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

/** Said only after signing in, so strangers aren't told. */
const NO_ACCESS = `<section class="card pad">
  <h2>Your password is the only check</h2>
  <p>Anyone who finds this address can try passwords here and on the app sign-in page. The lockout slows them down. Cloudflare Access can stop them before they get that far. It needs your own domain, and the README has the steps.</p>
</section>`;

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

export async function appsPage(request: Request, env: Env, oauth: OAuthHelpers): Promise<Response> {
  const url = new URL(request.url);
  const shown = Math.min(Math.max(Math.trunc(Number(url.searchParams.get("show"))) || ACTIVITY_FIRST, ACTIVITY_FIRST), ACTIVITY_MOST);
  const [apps, activity, { current, projects }, pairs] = await Promise.all([
    listApps(env.DB, oauth),
    recentActivity(env.DB, shown + 1),
    countMemories(env.DB),
    countPairs(env.DB),
  ]);
  const code = url.searchParams.get("done") ?? "";
  const done = Object.hasOwn(DONE, code) ? DONE[code] : undefined;

  return consolePage({
    url,
    title: "Connected apps",
    current: HOME,
    memories: current,
    projects,
    pairs,
    content: `<div class="head"><div><h1>Connected apps</h1><p>Choose which apps can use your memory, and how much each one can do.</p></div></div>
${appsCard(apps)}
${activityCard(activity, shown)}
${connectCards(url.origin, apps.length > 0)}
${usesAccess(env) ? "" : NO_ACCESS}`,
    dialog: confirmDialog(url.searchParams.get("disconnect") ?? "", apps),
    note: done ? toast(done, HOME) : "",
  });
}

/** A sign-in's id, as the OAuth library makes them. */
const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** A change made on this page, or null if there is no such one. */
export async function changeApps(
  pathname: string,
  env: Env,
  oauth: OAuthHelpers,
  form: FormData,
): Promise<Response | null> {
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
  return null;
}
