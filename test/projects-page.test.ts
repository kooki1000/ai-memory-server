import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { countMemories, deleteMemory, listProjects, projectSummaries, saveMemory } from "../src/memory";
import { ORIGIN, call, freshDatabase } from "./app";
import { TEST_PASSWORD } from "./password";

// All data here is made up.
beforeEach(freshDatabase);

let cookie = "";

function post(path: string, fields: Record<string, string>, headers: Record<string, string> = {}) {
  return call(path, {
    method: "POST",
    headers: { Origin: ORIGIN, Cookie: cookie, ...headers },
    body: new URLSearchParams(fields),
  });
}

beforeEach(async () => {
  cookie = "";
  const response = await post("/console/sign-in", { password: TEST_PASSWORD });
  cookie = response.headers.get("Set-Cookie")!.split(";")[0]!;
});

async function view(path = "/console/projects"): Promise<string> {
  const response = await call(path, { headers: { Cookie: cookie } });
  expect(response.status).toBe(200);
  return response.text();
}

const open = (name: string) => view(`/console/projects?${new URLSearchParams({ name })}`);

const save = (content: string, extra: Partial<Parameters<typeof saveMemory>[1]> = {}) =>
  saveMemory(env.DB, { content, source: "Notebook App", ...extra });

/** Sets when a memory last changed. */
const changedAt = (id: string, at: string) =>
  env.DB.prepare("UPDATE memories SET updated_at = ? WHERE id = ?").bind(at, id).run();

const section = (html: string, title: string) =>
  html.split(`<h2>${title}</h2>`)[1]?.split("</section>")[0] ?? "";

describe("the projects page", () => {
  it("can't be read or changed without signing in", async () => {
    const { id } = await save("Six beds", { type: "project", about: "Garden" });
    await changedAt(id, "2020-01-01T00:00:00.000Z");
    cookie = "";
    for (const path of ["/console/projects", "/console/projects?name=Garden"]) {
      const response = await call(path);
      expect([response.status, response.headers.get("Location")]).toEqual([303, "/console"]);
    }
    const confirm = await post("/console/projects/confirm", { id, name: "Garden" });
    expect(confirm.headers.get("Location")).toBe("/console");
    expect((await projectSummaries(env.DB))[0]!.state!.stale).toBe(true);
  });

  it("lists the names with a summary or a decision, most recently changed first", async () => {
    const garden = await save("Six beds so far", { type: "project", about: "garden" });
    const note = await save("The soil is clay", { about: "Garden" });
    const shed = await save("Use timber", { type: "decision", about: "Shed" });
    const person = await save("Likes tea", { type: "person", about: "Sam" });
    const gone = await save("Dig a pond", { type: "project", about: "Pond" });
    await deleteMemory(env.DB, gone.id);
    await changedAt(garden.id, "2026-01-01T00:00:00.000Z");
    await changedAt(shed.id, "2026-02-01T00:00:00.000Z");
    await changedAt(note.id, "2026-03-01T00:00:00.000Z");
    await changedAt(person.id, "2026-04-01T00:00:00.000Z");

    const projects = await projectSummaries(env.DB);
    expect(projects).toEqual([
      // A later note counts as a change, and the summary spells the name.
      { name: "garden", memories: 2, updated_at: "2026-03-01T00:00:00.000Z", state: { content: "Six beds so far", stale: true } },
      { name: "Shed", memories: 1, updated_at: "2026-02-01T00:00:00.000Z", state: null },
    ]);
    // The same names apps are given.
    expect(new Set((await listProjects(env.DB)).map(({ name }) => name.toLowerCase()))).toEqual(new Set(["garden", "shed"]));
    expect((await countMemories(env.DB)).projects).toBe(2);

    const html = await view();
    expect(html).toContain('href="/console/projects?name=garden"');
    expect(html).toContain("No summary yet. Only decisions are saved.");
    expect(html).toContain('Projects <span class="count">2</span>');
    expect(html).not.toMatch(/Dig a pond|Likes tea/);
  });

  it("says how to start when there are no projects", async () => {
    await save("The soil is clay");
    const html = await view();
    expect(html).toContain("No projects yet");
    expect(html).toContain('Projects <span class="count">0</span>');
  });

  it("shows where a project stands, its decisions and what else is about it", async () => {
    const older = await save("Nothing planted", { type: "project", about: "Garden" });
    await changedAt(older.id, "2026-01-01T00:00:00.000Z");
    const state = await save("Six beds dug. Next: plant beans.", { type: "project", about: "Garden" });
    const decision = await save("Beans go by the north wall", { type: "decision", about: "garden" });
    await save("The soil is clay", { about: "Garden", type: "chat" });
    await save("Unrelated", { about: "Shed" });

    const html = await open("GARDEN");
    expect(html).toContain("<h1>Garden</h1>");
    expect(html).toContain("4 memories · last change");
    const standing = section(html, "Where it stands");
    expect(standing).toContain("Six beds dug. Next: plant beans.");
    expect(standing).toContain("Saved by Notebook App");
    expect(standing).toContain("1 older summary is also saved");
    expect(standing).toContain(`href="/console/memories?about=Garden&#38;id=${state.id}&#38;edit=1"`);
    expect(standing).not.toContain("Nothing planted");
    expect(section(html, "Decisions")).toContain(`id=${decision.id}`);
    expect(section(html, "Other memories")).toContain("The soil is clay");
    expect(html).toContain('data-copy="Pick up where I left off on Garden"');
    expect(html).not.toContain("Unrelated");
  });

  it("shows only the newest decisions, and says so", async () => {
    for (let i = 0; i < 12; i++) await save(`Choice ${i}`, { type: "decision", about: "Garden" });
    const html = await open("Garden");
    expect(section(html, "Decisions")).toContain("Showing the newest 10 of 12.");
    expect(section(html, "Where it stands")).toContain("No summary yet");
    expect(section(html, "Other memories")).toContain("Nothing else is saved");
  });

  it("shows text and names safely", async () => {
    const name = '<b>"Garden" & co';
    await save('<img src=x onerror="alert(1)">', { type: "project", about: name, source: "<i>App</i>" });
    await save("<script>one()</script>", { type: "decision", about: name });
    for (const html of [await view(), await open(name)]) {
      expect(html).not.toMatch(/<img|<b>|<i>App|<script>one/);
      expect(html).toContain("&#60;b&#62;");
    }
  });

  it("goes back to the list for a name that isn't a project", async () => {
    await save("Likes tea", { type: "person", about: "Sam" });
    for (const name of ["Sam", "Nowhere"]) {
      const response = await call(`/console/projects?name=${name}`, { headers: { Cookie: cookie } });
      expect([response.status, response.headers.get("Location")]).toEqual([303, "/console/projects"]);
    }
  });

  it("asks about an old summary, and keeps it when confirmed", async () => {
    const { id } = await save("Six beds", { type: "project", about: "Garden & Shed" });
    await changedAt(id, "2020-01-01T00:00:00.000Z");
    expect(await view()).toContain("Still true?");
    expect(await open("Garden & Shed")).toContain('action="/console/projects/confirm"');

    const response = await post("/console/projects/confirm", { id, name: "Garden & Shed" });
    const back = response.headers.get("Location")!;
    expect(back).toBe("/console/projects?name=Garden+%26+Shed&done=kept");
    const html = await view(back);
    expect(html).toContain("Kept. You won't be asked again");
    expect(html).not.toContain("Is it still true?");

    const gone = await post("/console/projects/confirm", { id: "no-such-id", name: "Garden & Shed" });
    expect(gone.headers.get("Location")).toContain("done=gone");
  });

  it("refuses a change sent from another website", async () => {
    const { id } = await save("Six beds", { type: "project", about: "Garden" });
    const response = await post("/console/projects/confirm", { id, name: "Garden" }, { Origin: "https://elsewhere.example" });
    expect(response.status).toBe(403);
  });
});
