// The Projects page: where each project stands, so work can carry on in any app.
//
// A project is a name with a memory of type project or decision about it. Nothing
// else is stored for one, and editing happens on the Memories page.
import { countPairs } from "../checks";
import { logSecurityEvent } from "../log";
import {
  type Memory,
  type ProjectSummary,
  countAbout,
  countMemories,
  projectSummaries,
  resumeProject,
  updateMemory,
} from "../memory";
import { escapeHtml } from "../ui";
import { MEMORIES, PROJECTS as HOME, consolePage, dateTag, icon, tag, toast } from "./frame";
import { seeOther } from "./respond";

const BACK = "M8.5 3L4.5 7l4 4";
const APPEARS = "A project appears once an app saves where it stands, or a decision about it.";

const projectAddress = (name: string, extra: Record<string, string> = {}) =>
  `${HOME}?${new URLSearchParams({ name, ...extra })}`;

const inMemories = (params: Record<string, string>) => escapeHtml(`${MEMORIES}?${new URLSearchParams(params)}`);

const memoriesCount = (count: number) => `${count} ${count === 1 ? "memory" : "memories"}`;

const heading = `<div class="head"><div><h1>Projects</h1><p>Where each one stands, so you can carry on in any app.</p></div></div>`;

function row({ name, memories, updated_at, state }: ProjectSummary): string {
  const stands = state
    ? `<span class="clamp">${escapeHtml(state.content)}</span>`
    : `<span class="muted">No summary yet. Only decisions are saved.</span>`;
  return `<tr>
  <td><a class="open" href="${escapeHtml(projectAddress(name))}"><strong>${escapeHtml(name)}</strong></a>${state?.stale ? `<span class="tag stale flag">Still true?</span>` : ""}</td>
  <td>${stands}<div class="meta">${memoriesCount(memories)} · ${dateTag(updated_at)}</div></td>
  <td class="xs soft">${memories}</td>
  <td class="xs soft">${dateTag(updated_at)}</td>
</tr>`;
}

function list(projects: ProjectSummary[]): string {
  if (projects.length === 0) {
    return `${heading}
<section class="card" aria-label="Projects">
  <div class="empty"><strong>No projects yet</strong>${APPEARS}<br>Try asking a connected app: “Save where [project] stands and what comes next.”</div>
</section>`;
  }
  return `${heading}
<section class="card" aria-label="Projects">
  <table class="grid proj">
    <thead><tr>
      <th scope="col" class="c-name">Project</th>
      <th scope="col" class="c-stands">Where it stands</th>
      <th scope="col" class="c-count">Memories</th>
      <th scope="col" class="c-when">Last change</th>
    </tr></thead>
    <tbody>${projects.map(row).join("\n")}</tbody>
  </table>
</section>
<p class="muted">${APPEARS}</p>`;
}

const savedBy = (source: string | null) =>
  source === null ? "Saved" : `Saved by ${source === "You" ? "you" : escapeHtml(source)}`;

function standing(name: string, state: Memory | undefined, older: number): string {
  if (!state) {
    return `<div class="blank">No summary yet. Ask a connected app: “Save where ${escapeHtml(name)} stands and what comes next.”</div>`;
  }
  const stale = state.stale
    ? `<div class="callout inset between"><span>Not changed since ${dateTag(state.updated_at)}. Is it still true?</span>
    <form method="post" action="${HOME}/confirm">
      <input type="hidden" name="id" value="${escapeHtml(state.id)}">
      <input type="hidden" name="name" value="${escapeHtml(name)}">
      <button class="btn small primary">Still true</button>
    </form>
  </div>`
    : "";
  const others =
    older > 0
      ? `<div class="cfoot between"><span>${older} older ${older === 1 ? "summary is" : "summaries are"} also saved. Apps may be given ${older === 1 ? "both" : "them too"}.</span><a class="btn small" href="${inMemories({ about: name, type: "project" })}">Review ${older === 1 ? "it" : "them"}</a></div>`
      : "";
  return `<p class="state">${escapeHtml(state.content)}</p>
  ${stale}
  <div class="cfoot between"><span>${savedBy(state.source)} on ${dateTag(state.updated_at)}</span><a class="btn small" href="${inMemories({ about: name, id: state.id, edit: "1" })}">Edit</a></div>
  ${others}`;
}

/** Which app wrote it, and when. */
const by = ({ source, updated_at }: Memory) =>
  `<span>${source ? `${escapeHtml(source)} · ` : ""}${dateTag(updated_at)}</span>`;

/** Says so when only the newest are listed. */
const newest = (shown: number, total: number, params: Record<string, string>) =>
  total > shown
    ? `<div class="cfoot between"><span>Showing the newest ${shown} of ${total}.</span><a class="btn small" href="${inMemories(params)}">See all</a></div>`
    : "";

async function project(db: D1Database, asked: string) {
  // What the page shows is what an app is given when asked to carry on.
  const [{ state, decisions, recent }, counts] = await Promise.all([resumeProject(db, asked), countAbout(db, asked)]);
  const of = (type: string) => counts.find((count) => count.type === type)?.memories ?? 0;
  // The newest of these spells the name.
  const name = (state[0] ?? decisions[0])?.about;
  if (!name) return null;

  const total = counts.reduce((sum, count) => sum + count.memories, 0);
  const changed = counts.map((count) => count.updated_at).sort().at(-1)!;
  const others = total - of("project") - of("decision");
  const phrase = escapeHtml(`Pick up where I left off on ${name}`);

  const decided = decisions.map(
    (memory) => `<li>
  <a class="open" href="${inMemories({ about: name, type: "decision", id: memory.id })}">${escapeHtml(memory.content)}</a>
  <div class="under">${by(memory)}</div>
</li>`,
  );
  const rest = recent.map(
    (memory) => `<li>
  <a class="open" href="${inMemories({ about: name, id: memory.id })}"><span class="clamp">${escapeHtml(memory.content)}</span></a>
  <div class="under">${tag(memory.type)}${by(memory)}</div>
</li>`,
  );

  return {
    name,
    content: `<div class="head">
  <div>
    <a class="crumb" href="${HOME}">${icon(BACK, 14)} Projects</a>
    <h1>${escapeHtml(name)}</h1>
    <p>${memoriesCount(total)} · last change ${dateTag(changed)}</p>
  </div>
  <a class="btn" href="${inMemories({ about: name })}">See in Memories</a>
</div>
<div class="cols lead">
  <div class="stack">
    <section class="card">
      <div class="chead"><h2>Where it stands</h2></div>
      ${standing(name, state[0], of("project") - 1)}
    </section>
    <section class="card">
      <div class="chead"><h2>Decisions</h2></div>
      ${decided.length > 0 ? `<ul class="items">${decided.join("\n")}</ul>` : `<div class="blank">No decisions saved for this project.</div>`}
      ${newest(decided.length, of("decision"), { about: name, type: "decision" })}
    </section>
  </div>
  <div class="stack">
    <section class="card">
      <div class="chead"><h2>Carry on in any app</h2><p>Say this to a connected app.</p></div>
      <div class="phrase"><span class="field">${phrase}</span><button type="button" class="btn" data-copy="${phrase}" hidden>Copy</button></div>
    </section>
    <section class="card">
      <div class="chead"><h2>Other memories</h2></div>
      ${rest.length > 0 ? `<ul class="items">${rest.join("\n")}</ul>` : `<div class="blank">Nothing else is saved about this project.</div>`}
      ${newest(rest.length, others, { about: name })}
    </section>
  </div>
</div>`,
  };
}

/** Only these words are shown after a change, never text from the address bar. */
const DONE: Record<string, string> = {
  kept: "Kept. You won't be asked again for six months.",
  gone: "That memory is no longer there, so nothing changed.",
};

export async function projectsPage(url: URL, env: Env): Promise<Response> {
  const db = env.DB;
  const asked = (url.searchParams.get("name") ?? "").trim().slice(0, 200);
  const [open, counts, pairs] = await Promise.all([asked ? project(db, asked) : null, countMemories(db), countPairs(db)]);
  // Renamed or deleted since the link was made, or never a project.
  if (asked && !open) return seeOther(HOME);

  const code = url.searchParams.get("done") ?? "";
  const done = Object.hasOwn(DONE, code) ? DONE[code]! : "";

  return consolePage({
    url,
    title: open ? open.name : "Projects",
    current: HOME,
    memories: counts.current,
    projects: counts.projects,
    pairs,
    content: open ? open.content : list(await projectSummaries(db)),
    note: done ? toast(done, open ? projectAddress(open.name) : HOME) : "",
  });
}

/** A change made on this page, or null if there is no such one. */
export async function changeProjects(pathname: string, env: Env, form: FormData): Promise<Response | null> {
  if (pathname !== `${HOME}/confirm`) return null;
  const id = String(form.get("id") ?? "").slice(0, 100);
  const name = String(form.get("name") ?? "").slice(0, 200);
  if (!(await updateMemory(env.DB, id, {}))) return seeOther(projectAddress(name, { done: "gone" }));
  logSecurityEvent("memory_updated", { id, app: "console" });
  return seeOther(projectAddress(name, { done: "kept" }));
}
