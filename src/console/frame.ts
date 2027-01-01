// What the console's pages share: the side bar, times, icons and short messages.
import type { MemoryType } from "../memory";
import { BRAND, escapeHtml, htmlPage } from "../ui";
import { SCRIPT } from "./script";

export const MEMORIES = "/console/memories";
export const PROJECTS = "/console/projects";
export const APPS = "/console/apps";
export const CHECKS = "/console/checks";

export const TYPE_NAMES: Record<MemoryType, string> = {
  note: "Note",
  person: "Person",
  project: "Project",
  chat: "Chat",
  decision: "Decision",
};

export const tag = (type: MemoryType) => `<span class="tag ${type}">${TYPE_NAMES[type]}</span>`;

// What a page shows before the script rewrites it, or without one.
const utcDate = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const utcTime = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
});

export const dateTag = (at: number | string) =>
  `<time datetime="${new Date(at).toISOString()}" data-date>${utcDate.format(new Date(at))}</time>`;

/** `inline` keeps "today" in lower case, for the middle of a sentence. */
export const timeTag = (at: string, inline = false) =>
  `<time datetime="${escapeHtml(at)}"${inline ? " data-inline" : ""}>${utcTime.format(new Date(at))} UTC</time>`;

export const icon = (path: string, size = 20, view = size) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 ${view} ${view}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;

const LIST = "M3 4.5h12M3 9h12M3 13.5h7";
const FOLDER = "M2.5 4.5h4.5l1.5 2h7v8h-13z";
const PLUG = "M6.5 2.5v3M11.5 2.5v3M4.5 5.5h9v3a4.5 4.5 0 0 1-9 0zM9 13v2.5";
const SHIELD = "M9 2.2l5.5 2v4.3c0 3.3-2.2 5.9-5.5 7.3-3.3-1.4-5.5-4-5.5-7.3V4.2zM6.6 8.9l1.7 1.7 3.1-3.3";
const SIGN_OUT = "M7 3H3.5v12H7M11.5 5.5L15 9l-3.5 3.5M15 9H7";

/** A message after a change. `action` is HTML, shown before Dismiss. */
export const toast = (text: string, back: string, action = "") =>
  `<div class="toast" role="status"><span>${text}</span>${action}<a class="btn" href="${escapeHtml(back)}">Dismiss</a></div>`;

interface Frame {
  url: URL;
  title: string;
  current: typeof MEMORIES | typeof PROJECTS | typeof APPS | typeof CHECKS;
  /** How many memories there are now. */
  memories: number;
  projects: number;
  /** How many look-alike pairs are waiting. */
  pairs: number;
  /** HTML for the main area. */
  content: string;
  /** HTML laid over the page, which blocks what is behind it. */
  dialog?: string;
  /** HTML for a message after a change. */
  note?: string;
  panel?: boolean;
  status?: number;
}

export function consolePage({ url, title, current, memories, projects, pairs, content, dialog = "", note = "", panel, status }: Frame) {
  const link = (href: string, path: string, name: string) =>
    `<a href="${href}"${href === current ? ' aria-current="page"' : ""}>${icon(path, 18)} ${name}</a>`;
  return htmlPage({
    title,
    status,
    script: SCRIPT,
    body: `<div class="shell${panel ? " has-panel" : ""}"${dialog ? " inert" : ""}>
<header class="side">
  ${BRAND}
  <nav class="nav" aria-label="Console">
    ${link(MEMORIES, LIST, `Memories <span class="count">${memories}</span>`)}
    ${link(PROJECTS, FOLDER, `Projects <span class="count">${projects}</span>`)}
    ${link(APPS, PLUG, `<span class="long">Connected apps</span><span class="short">Apps</span>`)}
    ${link(CHECKS, SHIELD, `Save checks${pairs > 0 ? ` <span class="count">${pairs}</span>` : ""}`)}
  </nav>
  <div class="foot">
    <div><strong>Owner</strong><span>${escapeHtml(url.host)}</span></div>
    <form method="post" action="/console/sign-out"><button class="btn quiet icon" aria-label="Sign out" title="Sign out">${icon(SIGN_OUT, 18)}</button></form>
  </div>
</header>
<main class="main">
<div class="wrap">
${content}
</div>
</main>
</div>
${dialog}${note}`,
  });
}
