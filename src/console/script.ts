// Runs in the browser. The pages work without it. With it, the console changes in
// place instead of reloading: it fetches the page the server would have shown and
// swaps it in. It also saves or filters as soon as a choice is made or a switch is flipped, adds a Copy
// button, and shows times where you are.

export const SCRIPT = `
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
  document.querySelector("main [autofocus], .dialog [autofocus]")?.focus();
}

function say(text) {
  document.querySelector(".toast")?.remove();
  const toast = Object.assign(document.createElement("div"), { className: "toast", role: "alert" });
  const again = Object.assign(document.createElement("a"), { className: "btn", href: location.href, textContent: "Reload" });
  toast.append(Object.assign(document.createElement("span"), { textContent: text }), again);
  document.querySelector(".am").append(toast);
}

// Typing in the editor that hasn't been saved. The server marks a draft it sent back.
function unsaved() {
  const form = document.querySelector("form.edit");
  if (!form) return false;
  return form.dataset.unsaved !== undefined || [...form.elements].some((field) =>
    field.tagName === "SELECT" ? [...field.options].some((option) => option.selected !== option.defaultSelected)
      : field.tagName !== "BUTTON" && field.type !== "hidden" && field.value !== field.defaultValue);
}

// Asks before anything takes the draft off the screen.
let discarding = false;
const mayLeave = () => !unsaved() || (discarding = confirm("Discard your unsaved changes?"));

let latest = 0;
let sending = false;
let shown = location.href;

// "push" adds to the browser's history, "replace" rewrites it and "keep" leaves it.
async function show(url, how, body) {
  if (body && sending) return;
  sending ||= Boolean(body);
  const turn = ++latest;
  let response, next;
  try {
    response = await fetch(url, body ? { method: "POST", body } : {});
    next = new DOMParser().parseFromString(await response.text(), "text/html");
  } catch {}
  if (body) sending = false;
  if (turn !== latest) return;
  if (!next?.querySelector(".shell")) {
    // Signed out or offline. Keep what is on screen after a change, so nothing typed is lost.
    if (body) say("That didn't go through. Reload to sign in again.");
    else location.assign(url);
    return;
  }

  const active = document.activeElement;
  const focused = active?.id;
  const typing = active?.type === "search" ? [active.value, active.selectionStart, active.selectionEnd] : null;
  const hadPanel = Boolean(document.querySelector(".has-panel"));
  const address = new URL(response.redirected || !body ? response.url : location.href);
  address.searchParams.delete("done");
  // Opening a project only changes the address after the "?", but is a new page.
  const moved = address.pathname !== location.pathname ||
    address.searchParams.get("name") !== new URL(shown).searchParams.get("name");

  document.querySelector(".am").replaceWith(next.querySelector(".am"));
  document.title = next.title;
  if (how !== "keep" && address.href !== location.href) history[how + "State"](null, "", address);
  shown = location.href;
  discarding = false;
  enhance();

  const again = focused && document.getElementById(focused);
  if (again) {
    again.focus();
    if (typing) { again.value = typing[0]; again.setSelectionRange(typing[1], typing[2]); }
  }
  // On a narrow screen the panel takes the list's place, so start at its top.
  if (moved || (!hadPanel && document.querySelector(".has-panel") && innerWidth <= 960)) scrollTo(0, 0);
}

// Only links and forms that stay in the console. Signing in and out load normally.
const inPlace = (url) => url.origin === location.origin && url.pathname.startsWith("/console/") &&
  url.pathname !== "/console/sign-in" && url.pathname !== "/console/sign-out";

document.addEventListener("click", (event) => {
  const copy = event.target.closest("[data-copy]");
  if (copy) {
    navigator.clipboard.writeText(copy.dataset.copy).then(() => { copy.textContent = "Copied"; });
    return;
  }
  const link = event.target.closest("a[href]");
  if (!link || link.hasAttribute("data-download") || event.button !== 0 ||
      event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const url = new URL(link.href);
  if (!inPlace(url)) return;
  event.preventDefault();
  // Cancel says what it does, so it needs no question.
  if (link.hasAttribute("data-discard")) discarding = true;
  else if (!mayLeave()) return;
  show(url, "push");
});

document.addEventListener("submit", (event) => {
  const form = event.target;
  const url = new URL(form.action);
  if (!inPlace(url)) return;
  event.preventDefault();
  if (!form.matches("form.edit") && !mayLeave()) return;
  const data = new URLSearchParams(new FormData(form, event.submitter));
  if (form.method === "post") return show(url, "replace", data);
  for (const [name, value] of [...data]) if (!value) data.delete(name);
  url.search = data;
  show(url, "replace");
});

document.addEventListener("change", (event) => {
  if (event.target.matches("select, .switch") && event.target.closest("form.access, form.bar, form.toggle")) event.target.form.requestSubmit();
});

let pause;
document.addEventListener("input", (event) => {
  if (!event.target.matches("form.bar input[type=search]")) return;
  clearTimeout(pause);
  pause = setTimeout(() => document.querySelector("form.bar")?.requestSubmit(), 300);
});

document.addEventListener("keydown", (event) => {
  // In the editor Escape is too easy to press by accident, and it ends some ways of typing.
  if (event.key !== "Escape" || event.isComposing || event.target.closest("form.edit")) return;
  document.querySelector(".dialog a[href], .panel a.close")?.click();
});

window.addEventListener("popstate", () => {
  if (mayLeave()) show(location.href, "keep");
  else history.pushState(null, "", shown);
});

// Reloading, closing the tab and signing out.
window.addEventListener("beforeunload", (event) => {
  if (!discarding && unsaved()) event.preventDefault();
});

document.documentElement.classList.add("js");
enhance();
`;
