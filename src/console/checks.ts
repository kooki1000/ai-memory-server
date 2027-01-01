// The Save checks page: sort out look-alikes, turn the checks on or off, and see
// what was refused.
import { type Checks, type Pair, type Secret, type Side, countPairs, dismissPair, getChecks, keepOne, listPairs, recordLookalikes, setCheck } from "../checks";
import { ACTIVITY_DAYS, type Activity, recentRefusals } from "../connections";
import { logSecurityEvent } from "../log";
import { KEEP_DAYS, countMemories, undeleteMemory } from "../memory";
import { escapeHtml } from "../ui";
import { CHECKS as HOME, MEMORIES, consolePage, dateTag, toast } from "./frame";
import { seeOther } from "./respond";

const MOST_PAIRS = 20;
const MOST_REFUSALS = 10;

const REASONS: Record<`refused_${Secret}`, string> = {
  refused_api_key: "Looked like an API key",
  refused_password: "Looked like a password",
  refused_private_key: "Looked like a private key",
};

const TOGGLES: [check: keyof Checks, label: string, about: string][] = [
  ["similar", "Point out similar memories", "The app can then update one instead of keeping a copy."],
  ["secrets", "Refuse passwords and API keys", "Only catches common formats, so it can miss some."],
];

const hidden = (fields: Record<string, string>) =>
  Object.entries(fields)
    .map(([name, value]) => `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`)
    .join("");

const button = (action: string, label: string, fields: Record<string, string>, style = "btn small") =>
  `<form method="post" action="${HOME}/${action}">${hidden(fields)}<button class="${style}">${label}</button></form>`;

const side = (name: string, { id, content, source, updated_at }: Side) => `<div>
  <p class="muted">${name}: ${source ? `${escapeHtml(source)}, ` : ""}${dateTag(updated_at)}</p>
  <p><a class="plain" href="${MEMORIES}?id=${encodeURIComponent(id)}">${escapeHtml(content)}</a></p>
</div>`;

const pair = ([newer, older]: Pair) => `<div class="pair">
  <div class="two">${side("Newer", newer)}${side("Older", older)}</div>
  <div class="acts">
    ${button("keep-newer", "Keep the newer one", { keep: newer.id, drop: older.id, keep_at: newer.updated_at, drop_at: older.updated_at })}
    ${button("keep-both", "Keep both", { keep: newer.id, drop: older.id })}
  </div>
</div>`;

function lookalikes(pairs: Pair[], total: number): string {
  const list =
    pairs.length === 0
      ? `<div class="empty"><strong>Nothing to sort out</strong>Memories that look alike will show up here.</div>`
      : pairs.map(pair).join("\n");
  const rest = total > pairs.length ? `<p class="cfoot">${total - pairs.length} more show up as you sort these out.</p>` : "";
  return `<section class="card">
  <div class="chead"><h2>Look-alikes</h2><p>These may say the same thing twice.</p></div>
  ${list}
  ${rest}
</section>`;
}

function beforeSaving(checks: Checks): string {
  const rows = TOGGLES.map(
    ([check, label, about]) => `<li><form class="toggle" method="post" action="${HOME}/set">
  ${hidden({ check })}
  <div><label for="ck-${check}"><strong>${label}</strong></label><p>${about}</p></div>
  <input class="switch" type="checkbox" role="switch" id="ck-${check}" name="on" autocomplete="off"${checks[check] ? " checked" : ""}>
  <button class="btn small nojs">Save</button>
</form></li>`,
  );
  return `<section class="card">
  <div class="chead"><h2>Before saving</h2></div>
  <ul class="rows">${rows.join("\n")}</ul>
</section>`;
}

function refused(refusals: Activity[]): string {
  const rows = refusals.map(
    ({ app, action, at }) =>
      `<li><div>${REASONS[action as keyof typeof REASONS] ?? "Looked like a secret"}<p>${escapeHtml(app)}, ${dateTag(at)}</p></div></li>`,
  );
  return `<section class="card">
  <div class="chead"><h2>Refused</h2><p>Only the reason is kept, never the text, for ${ACTIVITY_DAYS} days.</p></div>
  ${rows.length === 0 ? `<div class="empty"><strong>Nothing refused</strong>Saves that are turned down show up here.</div>` : `<ul class="rows">${rows.join("\n")}</ul>`}
</section>`;
}

/** Only these words are shown after a change, never text from the address bar. */
const DONE: Record<string, string> = {
  newer: `Older memory deleted. You can restore it for ${KEEP_DAYS} days.`,
  both: "Kept both.",
  undone: "Memory restored.",
  set: "Saved.",
  gone: "That pair is no longer there, so nothing changed.",
  changed: "One of these has changed since you looked, so nothing was deleted.",
};

export async function checksPage(url: URL, env: Env): Promise<Response> {
  const db = env.DB;
  const [pairs, total, checks, refusals, { current, projects }] = await Promise.all([
    listPairs(db, MOST_PAIRS),
    countPairs(db),
    getChecks(db),
    recentRefusals(db, MOST_REFUSALS),
    countMemories(db),
  ]);
  const code = url.searchParams.get("done") ?? "";
  const done = Object.hasOwn(DONE, code) ? DONE[code]! : "";
  const dropped = url.searchParams.get("drop");
  const kept = url.searchParams.get("keep");
  const undo = code === "newer" && dropped && kept ? button("undo", "Undo", { keep: kept, drop: dropped }, "btn") : "";

  return consolePage({
    url,
    title: "Save checks",
    current: HOME,
    memories: current,
    projects,
    pairs: total,
    content: `<div class="head"><div><h1>Save checks</h1><p>Keep duplicates and secrets out of your memory.</p></div></div>
<div class="cols lead">
  ${lookalikes(pairs, total)}
  <div class="stack">
    ${beforeSaving(checks)}
    ${refused(refusals)}
  </div>
</div>`,
    note: done ? toast(done, HOME, undo) : "",
  });
}

/** A change made on this page, or null if there is no such one. */
export async function changeChecks(pathname: string, env: Env, form: FormData): Promise<Response | null> {
  const action = pathname.startsWith(`${HOME}/`) ? pathname.slice(HOME.length + 1) : "";
  const db = env.DB;
  const back = (done: string, extra: Record<string, string> = {}) =>
    seeOther(`${HOME}?${new URLSearchParams({ ...extra, done })}`);

  if (action === "set") {
    const check = form.get("check");
    if (check !== "similar" && check !== "secrets") return null;
    // An unticked box isn't sent at all.
    const on = form.has("on");
    await setCheck(db, check, on);
    logSecurityEvent("save_check_changed", { check, on: on ? "on" : "off" });
    return back("set");
  }

  if (!["keep-newer", "keep-both", "undo"].includes(action)) return null;
  const keep = String(form.get("keep") ?? "").slice(0, 100);
  const drop = String(form.get("drop") ?? "").slice(0, 100);
  if (action === "undo") {
    if (!(await undeleteMemory(db, drop))) return back("gone");
    logSecurityEvent("memory_restored", { id: drop, app: "console" });
    await recordLookalikes(db, keep, [drop]);
    return back("undone");
  }
  if (action === "keep-both") return back((await dismissPair(db, keep, drop)) ? "both" : "gone");
  const seen = (id: string, field: string) => ({ id, updated_at: String(form.get(field) ?? "") });
  if (!(await keepOne(db, seen(keep, "keep_at"), seen(drop, "drop_at")))) {
    // Still listed means both are there, so one of them was edited.
    // -1 asks SQLite for every pair.
    const listed = (await listPairs(db, -1)).some((pair) => pair.every(({ id }) => id === keep || id === drop));
    return back(listed ? "changed" : "gone");
  }
  await dismissPair(db, keep, drop);
  logSecurityEvent("memory_deleted", { id: drop, app: "console" });
  return back("newer", { keep, drop });
}
