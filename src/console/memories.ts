// The Memories page: browse and search, and fix or delete what apps saved.
//
// Everything about what is on screen is in the address, such as the search and the
// memory that is open, so Back and reloading work.
import { countPairs } from "../checks";
import { logSecurityEvent } from "../log";
import { toMarkdown } from "../markdown";
import {
  KEEP_DAYS,
  MEMORY_TYPES,
  type Memory,
  type MemoryType,
  type Version,
  allMemories,
  countMemories,
  deleteMemory,
  eraseMemory,
  filterValues,
  getMemory,
  memoryHistory,
  restoreVersion,
  searchMemories,
  undeleteMemory,
  updateMemory,
} from "../memory";
import { escapeHtml } from "../ui";
import { CHECKS, MEMORIES as HOME, consolePage, dateTag, icon, toast } from "./frame";
import { seeOther } from "./respond";

const TYPE_NAMES: Record<MemoryType, string> = {
  note: "Note",
  person: "Person",
  project: "Project",
  chat: "Chat",
  decision: "Decision",
};

/** The source of text the owner rewrote here. */
const OWNER_SOURCE = "You";
const PAGE = 50;
const MOST = 500;
const LONGEST = 8000;

const SEARCH = "M7 11.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zM10.5 10.5L14 14";
const CLOSE = "M3.5 3.5l9 9M12.5 3.5l-9 9";
const DOWNLOAD = "M8 2.5v7.5M4.8 7L8 10.2 11.2 7M3 13.5h10";
const CLOCK = "M9 15.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM9 5.3V9l2.4 1.5";
const COPIES = "M6.5 6.5h8.5v8.5H6.5zM11.5 6.5V3H3v8.5h3.5";

type Tab = "current" | "stale" | "deleted";

/** What the list is showing. */
interface View {
  tab: Tab;
  q: string;
  type: MemoryType | "";
  about: string;
  source: string;
  show: number;
}

const isType = (value: string): value is MemoryType => (MEMORY_TYPES as readonly string[]).includes(value);

function readView(query: URLSearchParams): View {
  const tab = query.get("tab");
  const type = query.get("type") ?? "";
  return {
    tab: tab === "stale" || tab === "deleted" ? tab : "current",
    q: (query.get("q") ?? "").slice(0, 500),
    type: isType(type) ? type : "",
    about: (query.get("about") ?? "").slice(0, 200),
    source: (query.get("source") ?? "").slice(0, 100),
    show: Math.min(Math.max(Math.trunc(Number(query.get("show"))) || PAGE, PAGE), MOST),
  };
}

/** The query string for this view, with anything extra such as the open memory. */
function query(view: View, extra: Record<string, string> = {}): string {
  const params = new URLSearchParams();
  if (view.tab !== "current") params.set("tab", view.tab);
  for (const name of ["q", "type", "about", "source"] as const) if (view[name]) params.set(name, view[name]);
  if (view.show !== PAGE) params.set("show", String(view.show));
  for (const [name, value] of Object.entries(extra)) params.set(name, value);
  return params.toString();
}

const address = (view: View, extra?: Record<string, string>) => {
  const text = query(view, extra);
  return escapeHtml(text ? `${HOME}?${text}` : HOME);
};

/** A button that changes one memory, then comes back to where it was pressed. */
function button(action: string, label: string, fields: Record<string, string>, view: View, style = "btn small") {
  const hidden = Object.entries({ ...fields, back: query(view) })
    .map(([name, value]) => `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`)
    .join("");
  return `<form method="post" action="${HOME}/${action}">${hidden}<button class="${style}">${label}</button></form>`;
}

const tag = (type: MemoryType) => `<span class="tag ${type}">${TYPE_NAMES[type]}</span>`;

const erasedOn = (deletedAt: string) => dateTag(Date.parse(deletedAt) + KEEP_DAYS * 24 * 60 * 60 * 1000);

function row(memory: Memory, view: View, open: string): string {
  const id = escapeHtml(memory.id);
  const about = escapeHtml(memory.about ?? "");
  const source = escapeHtml(memory.source ?? "");
  const when = dateTag(memory.updated_at);
  const gone = memory.deleted_at ? `erased on ${erasedOn(memory.deleted_at)}` : when;
  const meta = [TYPE_NAMES[memory.type], about, source, gone].filter(Boolean).join(" · ");
  const first = `<td><a class="open" id="m-${id}" href="${address(view, { id: memory.id })}"${memory.id === open ? ' aria-current="true"' : ""}><span class="clamp">${escapeHtml(memory.content)}</span></a><div class="meta">${meta}</div></td>`;

  let cells: string;
  if (view.tab === "stale") {
    const edit = `<a class="btn small" href="${address(view, { id: memory.id, edit: "1" })}">Edit</a>`;
    cells = `<td class="xs">${about}</td><td class="xs soft">${when}</td>
<td class="act"><div class="rowacts">${edit}${button("confirm", "Still true", { id: memory.id }, view)}</div></td>`;
  } else if (view.tab === "deleted") {
    cells = `<td class="xs">${about}</td><td class="xs soft">${dateTag(memory.deleted_at!)}</td><td class="xs soft">${erasedOn(memory.deleted_at!)}</td>
<td class="act"><div class="rowacts">${button("restore", "Restore", { id: memory.id }, view)}</div></td>`;
  } else {
    cells = `<td class="xs">${tag(memory.type)}</td><td class="xs">${about}</td><td class="xs soft">${source}</td><td class="xs soft">${when}</td>`;
  }
  return `<tr${memory.id === open ? ' class="on"' : ""}>${first}${cells}</tr>`;
}

const HEADS: Record<Tab, string> = {
  current: `<th scope="col" class="c-text">Memory</th><th scope="col" class="c-type">Type</th><th scope="col" class="c-about">About</th><th scope="col" class="c-source">Saved by</th><th scope="col" class="c-when">Updated</th>`,
  stale: `<th scope="col" class="c-text">Memory</th><th scope="col" class="c-about">About</th><th scope="col" class="c-type">Last change</th><th scope="col" class="c-two"><span class="sr">Actions</span></th>`,
  deleted: `<th scope="col" class="c-text">Memory</th><th scope="col" class="c-about">About</th><th scope="col" class="c-when">Deleted</th><th scope="col" class="c-when">Erased on</th><th scope="col" class="c-one"><span class="sr">Actions</span></th>`,
};

const HINTS: Record<Tab, string> = {
  current: "",
  stale: `<p class="hint">Nothing has changed these for six months. Keep what is still true, and fix or delete the rest.</p>`,
  deleted: `<p class="hint">Erased ${KEEP_DAYS} days after you delete them. Until then only you can see and restore them, here. Connected apps can't read them.</p>`,
};

const EMPTY: Record<Tab, [string, string]> = {
  current: ["No memories yet", "Connect an app and ask it to remember something."],
  stale: ["Nothing to check", "Memories show up here when nothing has changed them for six months."],
  deleted: ["Nothing here", `Memories you delete stay here for ${KEEP_DAYS} days.`],
};

const filtered = (view: View) => Boolean(view.q.trim() || view.type || view.about || view.source);

function filters(view: View, abouts: string[], sources: string[]): string {
  const select = (name: string, label: string, any: string, chosen: string, values: [string, string][]) => {
    // Keep a filter that no memory matches any more, so it can be seen and cleared.
    if (chosen && !values.some(([value]) => value.toLowerCase() === chosen.toLowerCase())) values.push([chosen, chosen]);
    const options = [["", any] as const, ...values].map(
      ([value, text]) =>
        `<option value="${escapeHtml(value)}"${value.toLowerCase() === chosen.toLowerCase() ? " selected" : ""}>${escapeHtml(text)}</option>`,
    );
    return `<select class="field" name="${name}" id="f-${name}" autocomplete="off" aria-label="${label}">${options.join("")}</select>`;
  };
  const pairs = (values: string[]) => values.map((value): [string, string] => [value, value]);
  return `<form class="bar" method="get" action="${HOME}">
  ${view.tab === "current" ? "" : `<input type="hidden" name="tab" value="${view.tab}">`}
  <div class="search">${icon(SEARCH, 16)}<input class="field" type="search" name="q" id="f-q" maxlength="500" autocomplete="off" aria-label="Search memories" placeholder="Search memories" value="${escapeHtml(view.q)}"></div>
  ${select("type", "Type", "Any type", view.type, MEMORY_TYPES.map((type) => [type, TYPE_NAMES[type]]))}
  ${select("about", "About", "Any subject", view.about, pairs(abouts))}
  ${select("source", "Saved by", "Any app", view.source, pairs(sources))}
  <button class="btn nojs">Search</button>
</form>`;
}

function list(view: View, memories: Memory[], more: boolean, open: string): string {
  if (memories.length === 0) {
    const [title, text] = filtered(view)
      ? ["No memories match", "Search looks for words, not meaning, so try another word or clear a filter."]
      : EMPTY[view.tab];
    return `${HINTS[view.tab]}<div class="empty"><strong>${title}</strong>${text}</div>`;
  }
  const older =
    more && view.show < MOST
      ? `<div class="cfoot"><a class="btn small" href="${address({ ...view, show: view.show + PAGE })}">Show more</a></div>`
      : more
        ? `<p class="cfoot">Only the first ${MOST} are shown. Search to narrow them down.</p>`
        : "";
  return `${HINTS[view.tab]}<table class="grid mem${view.tab === "current" ? "" : " wide"}">
  <thead><tr>${HEADS[view.tab]}</tr></thead>
  <tbody>${memories.map((memory) => row(memory, view, open)).join("\n")}</tbody>
</table>${older}`;
}

/** What was typed into the edit form, and why it isn't saved yet. */
interface Draft {
  content: string;
  type: MemoryType;
  about: string;
  problem?: string;
}

function editForm(memory: Memory, view: View, draft: Draft | undefined): string {
  const { content, type, about, problem } = draft ?? {
    content: memory.content,
    type: memory.type,
    about: memory.about ?? "",
    problem: undefined,
  };
  const types = MEMORY_TYPES.map(
    (value) => `<option value="${value}"${value === type ? " selected" : ""}>${TYPE_NAMES[value]}</option>`,
  );
  return `<form class="edit" method="post" action="${HOME}/update"${problem ? " data-unsaved" : ""}>
  <input type="hidden" name="id" value="${escapeHtml(memory.id)}">
  <input type="hidden" name="updated_at" value="${escapeHtml(memory.updated_at)}">
  <input type="hidden" name="back" value="${escapeHtml(query(view))}">
  ${problem ? `<p class="callout" role="alert">${problem}</p>` : ""}
  <div>
    <label class="label" for="ed-text">Memory</label>
    <textarea class="field" id="ed-text" name="content" maxlength="${LONGEST}" required autofocus>
${escapeHtml(content)}</textarea>
  </div>
  <div class="two">
    <div><label class="label" for="ed-type">Type</label><select class="field" id="ed-type" name="type" autocomplete="off">${types.join("")}</select></div>
    <div><label class="label" for="ed-about">About</label><input class="field" id="ed-about" name="about" maxlength="200" autocomplete="off" placeholder="A person or project" value="${escapeHtml(about)}"></div>
  </div>
  <p class="muted">The version you replace is kept for ${KEEP_DAYS} days.</p>
  <div class="acts">
    <button class="btn primary">Save changes</button>
    <a class="btn" href="${address(view, { id: memory.id })}" data-discard>Cancel</a>
  </div>
</form>`;
}

/** One page of earlier versions. `before` is set when it isn't the newest page. */
interface History {
  versions: Version[];
  more: boolean;
  before?: number;
}

function reading(memory: Memory, view: View, { versions, more, before }: History): string {
  const id = { id: memory.id };
  const deleted = memory.deleted_at;
  let actions: string;
  if (deleted) {
    actions = `${button("restore", "Restore", id, view, "btn primary")}
<a class="btn danger" href="${address(view, { ...id, erase: "1" })}">Delete forever</a>`;
  } else {
    actions = `${memory.stale ? button("confirm", "Still true", id, view, "btn primary") : ""}
<a class="btn" href="${address(view, { ...id, edit: "1" })}">Edit</a>
${button("delete", "Delete", id, view, "btn danger")}`;
  }
  const earlier = versions.map((version) => {
    // A version can differ in only its type or subject, so say what those were.
    const differs = [
      version.type === memory.type ? "" : `Type: ${TYPE_NAMES[version.type]}`,
      version.about === memory.about ? "" : `About: ${escapeHtml(version.about ?? "nothing set")}`,
    ].filter(Boolean);
    return `<li>
  <span class="muted">${dateTag(version.updated_at)}${version.source ? `, ${escapeHtml(version.source)}` : ""}</span>
  <p>${escapeHtml(version.content)}</p>
  ${differs.length > 0 ? `<span class="muted">${differs.join(" · ")}</span>` : ""}
  ${button("restore", "Put this version back", { ...id, version: String(version.version) }, view, "btn quiet small")}
</li>`;
  });
  const oldest = versions.at(-1);
  const pages = [
    before ? `<a class="btn small" href="${address(view, id)}">Newest versions</a>` : "",
    more && oldest ? `<a class="btn small" href="${address(view, { ...id, before: String(oldest.version) })}">Older versions</a>` : "",
  ].join("");
  return `<p class="body">${escapeHtml(memory.content)}</p>
<dl class="info">
  <dt>About</dt><dd>${escapeHtml(memory.about ?? "Nothing set")}</dd>
  <dt>Saved by</dt><dd>${escapeHtml(memory.source ?? "Unknown")}</dd>
  <dt>First saved</dt><dd>${dateTag(memory.created_at)}</dd>
  <dt>Last change</dt><dd>${dateTag(memory.updated_at)}</dd>
</dl>
${memory.stale ? `<p class="callout">Not changed since ${dateTag(memory.updated_at)}. Is it still true?</p>` : ""}
${deleted ? `<p class="callout">Deleted on ${dateTag(deleted)}. It will be erased on ${erasedOn(deleted)}.</p>` : ""}
<div class="acts">${actions}</div>
${earlier.length > 0 ? `<div class="part"><h3>Earlier versions</h3><ol class="vers">${earlier.join("\n")}</ol>${pages ? `<div class="acts">${pages}</div>` : ""}</div>` : ""}`;
}

const panel = (memory: Memory, view: View, body: string) => `<aside class="card panel" aria-label="Selected memory">
  <div class="ptop">
    ${tag(memory.type)}
    <a class="btn quiet icon close" href="${address(view)}" aria-label="Close">${icon(CLOSE, 16)}</a>
  </div>
  ${body}
</aside>`;

function eraseDialog(memory: Memory, view: View): string {
  return `<div class="veil">
  <div class="dialog" role="alertdialog" aria-modal="true" aria-labelledby="dlg-title" aria-describedby="dlg-text">
    <h2 id="dlg-title">Delete this memory forever?</h2>
    <p id="dlg-text">It will be erased now, along with its earlier versions. You can't undo this.</p>
    <p class="muted">Cloudflare's own database backups keep a copy for up to 7 more days.</p>
    <div class="acts">
      <a class="btn" href="${address(view, { id: memory.id })}" autofocus>Cancel</a>
      ${button("erase", "Delete forever", { id: memory.id }, view, "btn danger primary")}
    </div>
  </div>
</div>`;
}

/** Only these words are shown after a change, never text from the address bar. */
const DONE: Record<string, string> = {
  saved: "Changes saved.",
  kept: "Kept. You won't be asked again for six months.",
  deleted: `Memory deleted. You can restore it for ${KEEP_DAYS} days.`,
  restored: "Memory restored.",
  version: "Earlier version put back.",
  erased: "Memory deleted forever.",
  gone: "That memory is no longer there, so nothing changed.",
};

interface Open {
  id: string;
  edit?: boolean;
  erase?: boolean;
  /** Show the versions older than this one. */
  before?: number;
  draft?: Draft;
  status?: number;
}

async function render(url: URL, env: Env, view: View, open: Open, done?: string): Promise<Response> {
  const db = env.DB;
  const options = {
    query: view.q,
    type: view.type || undefined,
    about: view.about || undefined,
    source: view.source || undefined,
    stale: view.tab === "stale",
    deleted: view.tab === "deleted",
    // One extra shows whether there are more.
    limit: view.show + 1,
  };
  const [found, counts, values, memory, pairs] = await Promise.all([
    searchMemories(db, options),
    countMemories(db),
    filterValues(db),
    open.id ? getMemory(db, open.id) : null,
    countPairs(db),
  ]);
  const editing = Boolean(memory && !memory.deleted_at && open.edit);
  const history =
    memory && !editing
      ? { ...(await memoryHistory(db, memory.id, open.before)), before: open.before }
      : { versions: [], more: false };

  const tabs = (
    [
      ["current", "Current", counts.current],
      ["stale", "Still true?", counts.stale],
      ["deleted", "Deleted", counts.deleted],
    ] as const
  ).map(
    ([tab, name, count]) =>
      `<a id="tab-${tab}" href="${address({ ...view, tab, show: PAGE })}"${tab === view.tab ? ' aria-current="true"' : ""}>${name}<span class="count">${count}</span></a>`,
  );

  const waiting = (tile: string, path: string, title: string, why: string, href: string, action: string) => `<div>
    <span class="tile ${tile}">${icon(path, 18)}</span>
    <p class="say"><strong>${title}</strong><span>${why}</span></p>
    <a class="btn primary" href="${href}">${action}</a>
  </div>`;
  const stale = counts.stale > 0
    ? waiting(
        "orange",
        CLOCK,
        `${counts.stale} old ${counts.stale === 1 ? "memory" : "memories"} to check`,
        "Not changed for six months",
        address({ ...view, tab: "stale" }),
        `Check ${counts.stale === 1 ? "it" : "them"}`,
      )
    : "";
  const alike = pairs > 0
    ? waiting("purple", COPIES, `${pairs} look-alike ${pairs === 1 ? "pair" : "pairs"}`, "They may say the same thing twice", CHECKS, "Compare")
    : "";
  const nudge =
    view.tab === "current" && !memory && !filtered(view) && (stale || alike)
      ? `<section class="card">
  <div class="chead"><h2>Needs a look</h2><p>A quick check keeps what your apps know correct.</p></div>
  <div class="nudge">${stale}${alike}</div>
</section>`
      : "";

  const more = found.length > view.show;
  const content = `<div class="head top">
  <div><h1>Memories</h1><p>What your AI apps have saved, in one place.</p></div>
  <a class="btn" href="${HOME}/export" data-download>${icon(DOWNLOAD, 16)} Export</a>
</div>
${nudge}
<div class="split">
<section class="card list" aria-label="Memories">
  <div class="tabs" role="group" aria-label="Which memories to show">${tabs.join("")}</div>
  ${filters(view, values.abouts, values.sources)}
  ${list(view, found.slice(0, view.show), more, memory?.id ?? "")}
</section>
${memory ? panel(memory, view, editing ? editForm(memory, view, open.draft) : reading(memory, view, history)) : ""}
</div>`;

  const text = done && Object.hasOwn(DONE, done) ? DONE[done]! : "";
  const here = query(view, memory ? { id: memory.id } : {});
  const undo =
    done === "deleted" && url.searchParams.get("undo")
      ? button("restore", "Undo", { id: url.searchParams.get("undo")! }, view, "btn")
      : "";

  return consolePage({
    url,
    title: "Memories",
    current: HOME,
    memories: counts.current,
    pairs,
    content,
    panel: Boolean(memory),
    dialog: memory?.deleted_at && open.erase ? eraseDialog(memory, view) : "",
    note: text ? toast(text, here ? `${HOME}?${here}` : HOME, undo) : "",
    status: open.status,
  });
}

export function memoriesPage(url: URL, env: Env): Promise<Response> {
  const params = url.searchParams;
  const before = Math.trunc(Number(params.get("before")));
  const open = {
    id: params.get("id") ?? "",
    edit: params.has("edit"),
    erase: params.has("erase"),
    before: before > 0 ? before : undefined,
  };
  return render(url, env, readView(params), open, params.get("done") ?? undefined);
}

/** Every memory that isn't deleted, as one Markdown file. */
export async function exportMemories(env: Env): Promise<Response> {
  logSecurityEvent("memories_exported");
  return new Response(toMarkdown(await allMemories(env.DB)), {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Content-Disposition": 'attachment; filename="memories.md"',
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

/** A change made on this page, or null if there is no such one. */
export async function changeMemory(pathname: string, env: Env, form: FormData, url: URL): Promise<Response | null> {
  const action = pathname.startsWith(`${HOME}/`) ? pathname.slice(HOME.length + 1) : "";
  if (!["update", "confirm", "delete", "restore", "erase"].includes(action)) return null;

  const db = env.DB;
  const id = String(form.get("id") ?? "").slice(0, 100);
  // Rebuilt from the parts a view has, so this can only lead back to this page.
  const view = readView(new URLSearchParams(String(form.get("back") ?? "")));
  const back = (done: string, extra: Record<string, string> = {}) =>
    seeOther(`${HOME}?${query(view, { ...extra, done })}`);
  const changed = (event: string) => logSecurityEvent(event, { id, app: "console" });

  if (action === "confirm") {
    if (!(await updateMemory(db, id, {}))) return back("gone");
    changed("memory_updated");
    return back("kept");
  }
  if (action === "delete") {
    if (!(await deleteMemory(db, id))) return back("gone");
    changed("memory_deleted");
    return back("deleted", { undo: id });
  }
  if (action === "erase") {
    if (!(await eraseMemory(db, id))) return back("gone");
    changed("memory_erased");
    return back("erased");
  }
  if (action === "restore") {
    const version = form.get("version");
    const restored = await (version === null ? undeleteMemory(db, id) : restoreVersion(db, id, Number(version), { revive: true }));
    if (!restored) return back("gone");
    changed("memory_restored");
    // Putting a version back leaves the memory open, to show how it now reads.
    return version === null ? back("restored") : back("version", { id });
  }

  const memory = await getMemory(db, id);
  if (!memory || memory.deleted_at) return back("gone");
  // Browsers send line breaks as two characters, and apps may have saved any kind.
  const lines = (text: string) => text.replace(/\r\n?/g, "\n").trim();
  const content = lines(String(form.get("content") ?? ""));
  const chosen = String(form.get("type") ?? "");
  const type = isType(chosen) ? chosen : memory.type;
  const about = String(form.get("about") ?? "").trim();
  const readAt = String(form.get("updated_at") ?? "");
  const again = (problem: string, status: number) =>
    render(url, env, view, { id, edit: true, draft: { content, type, about, problem }, status });

  if (!content || content.length > LONGEST || about.length > 200) {
    return again(`A memory needs 1 to ${LONGEST} characters, and a name up to 200.`, 400);
  }
  const rewritten = content !== lines(memory.content);
  if (!rewritten && type === memory.type && about === (memory.about ?? "")) {
    return seeOther(`${HOME}?${query(view, { id })}`);
  }
  const saved = await updateMemory(
    db,
    id,
    { content: rewritten ? content : undefined, type, about, source: rewritten ? OWNER_SOURCE : undefined },
    readAt,
  );
  if (!saved) {
    return again(
      `This memory changed while you were editing. It now reads: “${escapeHtml(memory.content)}” Saving again replaces it with yours.`,
      409,
    );
  }
  changed("memory_updated");
  return back("saved", { id });
}
