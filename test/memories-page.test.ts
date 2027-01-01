import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { saveMemory, updateMemory } from "../src/memory";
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
  expect(response.headers.get("Location")).toBe("/console/memories");
  cookie = response.headers.get("Set-Cookie")!.split(";")[0]!;
});

async function view(path = "/console/memories", status = 200): Promise<string> {
  const response = await call(path, { headers: { Cookie: cookie } });
  expect(response.status).toBe(status);
  return response.text();
}

const save = (content: string, extra: Partial<Parameters<typeof saveMemory>[1]> = {}) =>
  saveMemory(env.DB, { content, source: "Notebook App", ...extra });

const stored = (id: string) =>
  env.DB.prepare("SELECT * FROM memories WHERE id = ?").bind(id).first<Record<string, string | null>>();

const listed = (html: string) => [...html.matchAll(/<span class="clamp">([\s\S]*?)<\/span>/g)].map((match) => match[1]!);

const versionsOf = async (id: string) =>
  (await env.DB.prepare("SELECT version FROM memory_history WHERE memory_id = ?").bind(id).all<{ version: number }>())
    .results;

describe("the memories page", () => {
  it("can't be read or changed without signing in", async () => {
    const { id } = await save("Six beds");
    cookie = "";
    for (const path of ["/console/memories", `/console/memories?id=${id}`, "/console/memories/export"]) {
      const response = await call(path);
      expect([response.status, response.headers.get("Location")]).toEqual([303, "/console"]);
    }
    for (const action of ["delete", "erase", "confirm"]) {
      expect((await post(`/console/memories/${action}`, { id })).headers.get("Location")).toBe("/console");
    }
    expect((await stored(id))!.deleted_at).toBeNull();
  });

  it("shows memories with their text made safe", async () => {
    const { id } = await save('<img src=x onerror="alert(1)">', { about: "<b>Garden</b>", source: "<i>App</i>" });
    for (const path of ["/console/memories", `/console/memories?id=${id}`, `/console/memories?id=${id}&edit=1`]) {
      const html = await view(path);
      expect(html).not.toMatch(/<img|<b>Garden|<i>App/);
      expect(html).toContain("&#60;img");
    }
  });

  it("searches and filters, keeping the choices in the address", async () => {
    await save("Six beds in the garden", { type: "project", about: "Garden" });
    await save("The kitchen shelves are 84 cm wide", { source: "Phone App" });

    expect(listed(await view("/console/memories?q=beds"))).toEqual(["Six beds in the garden"]);
    expect(listed(await view("/console/memories?type=project"))).toEqual(["Six beds in the garden"]);
    expect(listed(await view("/console/memories?about=garden"))).toEqual(["Six beds in the garden"]);
    expect(listed(await view("/console/memories?source=Phone+App"))).toEqual(["The kitchen shelves are 84 cm wide"]);
    const none = await view("/console/memories?q=zebra");
    expect(none).toContain("No memories match");
    expect(none).toContain('value="zebra"');
  });

  it("shows fifty until asked for more", async () => {
    for (let i = 0; i < 51; i++) await save(`Bed ${i}`);
    const first = await view();
    expect(listed(first)).toHaveLength(50);
    expect(first).toContain('href="/console/memories?show=100"');
    expect(listed(await view("/console/memories?show=100"))).toHaveLength(51);
  });

  it("edits a memory, marking the text as the owner's", async () => {
    const { id, updated_at } = await save("Six beds", { about: "Garden" });
    const fields = { id, updated_at, type: "decision", about: "Garden", back: "q=beds" };

    const response = await post("/console/memories/update", { ...fields, content: "Eight beds\r\nby the wall" });
    expect(response.headers.get("Location")).toBe(`/console/memories?q=beds&id=${id}&done=saved`);
    expect(await stored(id)).toMatchObject({ content: "Eight beds\nby the wall", type: "decision", source: "You" });
    expect(await versionsOf(id)).toHaveLength(1);
  });

  it("keeps the app as the source when only the type or name changes, and skips an unchanged save", async () => {
    const { id, updated_at } = await save("Six beds");
    await post("/console/memories/update", { id, updated_at, content: "Six beds", type: "note", about: "" });
    expect((await stored(id))!.updated_at).toBe(updated_at);

    await post("/console/memories/update", { id, updated_at, content: "Six beds", type: "note", about: "Garden" });
    expect(await stored(id)).toMatchObject({ about: "Garden", source: "Notebook App" });
  });

  it("doesn't count line breaks as a change to the text", async () => {
    const { id, updated_at } = await save("Six beds\r\nby the wall");
    const content = "Six beds\r\nby the wall";
    await post("/console/memories/update", { id, updated_at, content, type: "project", about: "" });
    expect(await stored(id)).toMatchObject({ content, type: "project", source: "Notebook App" });
  });

  it("doesn't overwrite a change made since the form was opened, and keeps what was typed", async () => {
    const { id } = await save("Six beds");
    const response = await post("/console/memories/update", {
      id,
      updated_at: "2000-01-01T00:00:00.000Z",
      content: "Eight beds",
      type: "note",
      about: "",
    });
    expect(response.status).toBe(409);
    const html = await response.text();
    expect(html).toContain("changed while you were editing");
    expect(html).toContain("Eight beds</textarea>");
    // The browser asks before this draft is left behind.
    expect(html).toContain('action="/console/memories/update" data-unsaved>');
    expect((await stored(id))!.content).toBe("Six beds");
  });

  it("refuses an empty or oversized edit", async () => {
    const { id, updated_at } = await save("Six beds");
    for (const content of ["  ", "x".repeat(8001)]) {
      const response = await post("/console/memories/update", { id, updated_at, content, type: "note", about: "" });
      expect(response.status).toBe(400);
    }
    expect((await stored(id))!.content).toBe("Six beds");
  });

  it("deletes, restores and erases", async () => {
    const { id } = await save("Six beds");
    const deleted = await post("/console/memories/delete", { id });
    expect(deleted.headers.get("Location")).toBe(`/console/memories?undo=${id}&done=deleted`);
    expect(await view(deleted.headers.get("Location")!)).toContain(">Undo</button>");
    expect(listed(await view())).toEqual([]);
    expect(listed(await view("/console/memories?tab=deleted"))).toEqual(["Six beds"]);

    await post("/console/memories/restore", { id });
    expect(listed(await view())).toEqual(["Six beds"]);

    await post("/console/memories/delete", { id });
    const dialog = await view(`/console/memories?tab=deleted&id=${id}&erase=1`);
    expect(dialog).toContain("Delete this memory forever?");
    // Asking changes nothing.
    expect(await stored(id)).not.toBeNull();
    await post("/console/memories/erase", { id, back: "tab=deleted" });
    expect(await stored(id)).toBeNull();
    expect((await post("/console/memories/erase", { id })).headers.get("Location")).toContain("done=gone");
  });

  it("puts an earlier version back", async () => {
    const { id, updated_at } = await save("Six beds");
    await post("/console/memories/update", { id, updated_at, content: "Eight beds", type: "note", about: "" });
    expect(await view(`/console/memories?id=${id}`)).toContain("Earlier versions");

    const [{ version }] = (await versionsOf(id)) as [{ version: number }];
    // The owner can do this to a deleted memory too, which apps can't.
    await post("/console/memories/delete", { id });
    await post("/console/memories/restore", { id, version: String(version) });
    expect(await stored(id)).toMatchObject({ content: "Six beds", deleted_at: null });
  });

  it("pages through every earlier version", async () => {
    const { id } = await save("Draft 0");
    for (let i = 1; i <= 23; i++) await updateMemory(env.DB, id, { content: `Draft ${i}` });

    const newest = await view(`/console/memories?id=${id}`);
    expect(newest).not.toContain("<p>Draft 0</p>");
    const older = /href="([^"]*before=\d+)"/.exec(newest)![1]!.replaceAll("&#38;", "&").replaceAll("&amp;", "&");
    const rest = await view(older);
    expect(rest).toContain("<p>Draft 0</p>");
    expect(rest).toContain("Newest versions");
  });

  it("lists old facts until they are confirmed", async () => {
    const { id } = await save("Six beds");
    await env.DB.prepare("UPDATE memories SET updated_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").bind(id).run();
    expect(await view()).toContain("1 old memory to check");
    expect(listed(await view("/console/memories?tab=stale"))).toEqual(["Six beds"]);

    await post("/console/memories/confirm", { id, back: "tab=stale" });
    expect(listed(await view("/console/memories?tab=stale"))).toEqual([]);
  });

  it("can't be sent anywhere else by the form's return address", async () => {
    const { id } = await save("Six beds");
    const response = await post("/console/memories/confirm", { id, back: "https://evil.example/?done=x&tab=nonsense" });
    expect(response.headers.get("Location")).toMatch(/^\/console\/memories\?done=kept$/);
  });

  it("downloads everything that isn't deleted as Markdown", async () => {
    await save("Six beds", { about: "Garden", type: "project" });
    const { id } = await save("Gone");
    await post("/console/memories/delete", { id });

    const response = await call("/console/memories/export", { headers: { Cookie: cookie } });
    expect(response.headers.get("Content-Disposition")).toBe('attachment; filename="memories.md"');
    const text = await response.text();
    expect(text).toContain("## Projects");
    expect(text).toContain("Six beds");
    expect(text).not.toContain("Gone");
  });
});
