import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { findSecret, looksAlike, setCheck } from "../src/checks";
import { type MemoryType, deleteMemory, updateMemory } from "../src/memory";
import { ORIGIN, call, connect, freshDatabase, signInAs, textOf } from "./app";
import { TEST_PASSWORD } from "./password";

// All data here is made up. The keys are shaped like real ones but are not.
beforeEach(freshDatabase);

const FAKE_KEY = `sk-${"x1".repeat(16)}`;

async function app(name = "Notebook App") {
  const { access_token } = await signInAs(name);
  const client = await connect(access_token, "auto");
  return async (tool: string, args: Record<string, unknown>) => client.callTool({ name: tool, arguments: args });
}

let cookie = "";

const post = (path: string, fields: Record<string, string>, sent = cookie) =>
  call(path, {
    method: "POST",
    headers: { Origin: ORIGIN, "CF-Connecting-IP": "203.0.113.1", ...(sent ? { Cookie: sent } : {}) },
    body: new URLSearchParams(fields),
  });

async function openConsole() {
  cookie = "";
  const response = await post("/console/sign-in", { password: TEST_PASSWORD });
  cookie = response.headers.get("Set-Cookie")!.split(";")[0]!;
}

async function view(path = "/console/checks"): Promise<string> {
  const response = await call(path, { headers: { Cookie: cookie } });
  expect(response.status).toBe(200);
  return response.text();
}

const all = async (sql: string) => (await env.DB.prepare(sql).all<Record<string, string | null>>()).results;
const memories = () => all("SELECT * FROM memories ORDER BY rowid");
const pairs = () => all("SELECT * FROM lookalikes");

describe("spotting secrets", () => {
  it.each([
    [`The deploy key is ${FAKE_KEY}`, "api_key"],
    [`AKIA${"ABCD1234".repeat(2)}`, "api_key"],
    [`ghp_${"a1".repeat(18)}`, "api_key"],
    ["api key: 9f8e7d6c5b4a3210", "api_key"],
    ["-----BEGIN OPENSSH PRIVATE KEY-----", "private_key"],
    ["Wifi password is hunter2!", "password"],
    ["password: correcthorse", "password"],
    ["The door PIN is 4821.", "password"],
    ["DB_PASSWORD=s3cretpass", "password"],
    ["DB_PASSWORD=correcthorse\nDB_USER=mina", "password"],
    ['{"password": "correcthorse", "user": "mina"}', "password"],
    ["**Password:** correcthorse", "password"],
    ["**Password**: hunter22", "password"],
    ["postgres://mina:hunter2@db.example/app", "password"],
    ["CLIENT_SECRET=abc123def456ghi", "api_key"],
    ["access_token: ya29abc123def456", "api_key"],
    ["AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCY", "api_key"],
    ["The wifi password at the studio is Lantern42!", "password"],
  ])("catches %s", (text, kind) => expect(findSecret(text)).toBe(kind));

  it.each([
    "The password is in the safe.",
    "Password: stored in 1Password",
    "Password: changed last week",
    "Password: managed by Cloudflare",
    "Password: changed.",
    "Docs are at https://example.com:8080/@mina",
    "token_expiry: 3600",
    "The password for the router is on a sticker under it.",
    "Changed the password: done",
    "Keeps every password in a password manager",
    "The secret is that the dough rests overnight",
    "Token: expires every 30 days",
    "Pin the map to the wall",
    "Read about sk-learn and risk-based planning",
  ])("allows %s", (text) => expect(findSecret(text)).toBeNull());
});

describe("spotting look-alikes", () => {
  const memory = (content: string, about: string | null = null, type: MemoryType = "note") => ({ content, about, type });

  it.each([
    [memory("The broadband contract ends in June"), memory("The broadband contract ends in June.")],
    [
      memory("Harbour Lights will use a printed map instead of an app, because visitors come once", "Harbour Lights"),
      memory("Harbour Lights might use a printed map instead of an app. Mina is checking the cost.", "Harbour Lights"),
    ],
    [memory("Planning the beds", "Garden", "project"), memory("Fence is up", "garden", "project")],
  ])("pairs %o with %o", (a, b) => expect(looksAlike(a, b)).toBe(true));

  it.each([
    [memory("The broadband contract ends in June"), memory("The kitchen shelves are 84 cm wide")],
    [memory("Prefers calls to email", "Mina"), memory("Prefers calls to email", "Oskar")],
    [memory("Runs the Harbour Lights volunteers", "Harbour Lights"), memory("Harbour Lights map printed", "Harbour Lights")],
  ])("keeps %o apart from %o", (a, b) => expect(looksAlike(a, b)).toBe(false));
});

describe("checks when an app saves", () => {
  it("turns down a secret and keeps only the reason", async () => {
    const run = await app();
    for (const args of [{ content: `Key ${FAKE_KEY}` }, { content: "Deploy notes", about: FAKE_KEY }]) {
      const result = await run("save_memory", args);
      expect(result.isError).toBe(true);
      expect(textOf(result).error).toContain("Not saved");
    }
    expect(await memories()).toEqual([]);
    expect(await all("SELECT * FROM activity")).toMatchObject([{ action: "refused_api_key" }, { action: "refused_api_key" }]);
    expect(JSON.stringify(await all("SELECT * FROM activity"))).not.toContain(FAKE_KEY);

    await openConsole();
    const html = await view();
    expect(html).toContain("Looked like an API key");
    expect(html).not.toContain(FAKE_KEY);
    expect(await view("/console/apps")).toContain("Tried to save an API key, refused");
  });

  it("turns down a secret in an edit, leaving the memory as it was", async () => {
    const run = await app();
    const { id, updated_at } = textOf(await run("save_memory", { content: "Wifi notes" }));
    const result = await run("update_memory", { id, updated_at, content: "Wifi password is hunter2!" });
    expect(result.isError).toBe(true);
    expect((await memories())[0]!.content).toBe("Wifi notes");
  });

  it("saves, and points out what looks the same", async () => {
    const run = await app();
    const first = textOf(await run("save_memory", { content: "The broadband contract ends in June" }));
    expect(first.similar).toBeUndefined();
    const second = textOf(await run("save_memory", { content: "Broadband contract ends in June, compare prices" }));
    expect(second.similar).toMatchObject([{ id: first.id, content: "The broadband contract ends in June" }]);
    expect(second.note).toContain("Saved");
    expect(await memories()).toHaveLength(2);
    expect(await pairs()).toEqual([{ newer_id: second.id, older_id: first.id }]);
  });

  it("does neither once turned off", async () => {
    await setCheck(env.DB, "secrets", false);
    await setCheck(env.DB, "similar", false);
    const run = await app();
    await run("save_memory", { content: "Wifi password is hunter2!" });
    expect(textOf(await run("save_memory", { content: "Wifi password is hunter2!" })).similar).toBeUndefined();
    expect(await memories()).toHaveLength(2);
    expect(await pairs()).toEqual([]);
  });
});

describe("the save checks page", () => {
  async function twoAlike() {
    const run = await app();
    const older = textOf(await run("save_memory", { content: "The broadband contract ends in June" }));
    const newer = textOf(await run("save_memory", { content: "Broadband contract ends in June <soon>" }));
    await openConsole();
    return { keep: newer.id as string, drop: older.id as string };
  }

  it("can't be read or changed without signing in", async () => {
    const ids = await twoAlike();
    const page = await call("/console/checks");
    expect([page.status, page.headers.get("Location")]).toEqual([303, "/console"]);
    for (const action of ["set", "keep-newer", "keep-both", "undo"]) {
      const response = await post(`/console/checks/${action}`, { ...ids, check: "secrets" }, "");
      expect(response.headers.get("Location")).toBe("/console");
    }
    expect(await pairs()).toHaveLength(1);
    expect(await all("SELECT * FROM settings WHERE key LIKE 'check_%'")).toEqual([]);
  });

  it("shows the pair with its text made safe, and counts it", async () => {
    await twoAlike();
    const html = await view();
    expect(html).toContain("&#60;soon&#62;");
    expect(html).toContain('Save checks <span class="count">1</span>');
    expect(await view("/console/memories")).toContain("1 look-alike pair<");
  });

  it("keeps the newer one, and can undo that", async () => {
    const ids = await twoAlike();
    const response = await post("/console/checks/keep-newer", await seenNow(ids));
    expect((await memories()).map((memory) => memory.deleted_at === null)).toEqual([false, true]);
    expect(await view(response.headers.get("Location")!)).toContain(">Undo</button>");

    await post("/console/checks/undo", ids);
    expect((await memories())[0]!.deleted_at).toBeNull();
    expect(await pairs()).toHaveLength(1);
  });

  const seenNow = async ({ keep, drop }: { keep: string; drop: string }) => {
    const at = async (id: string) => (await all(`SELECT updated_at FROM memories WHERE id = '${id}'`))[0]!.updated_at!;
    return { keep, drop, keep_at: await at(keep), drop_at: await at(drop) };
  };

  it("never deletes both when the newer one has gone meanwhile", async () => {
    const ids = await twoAlike();
    const fields = await seenNow(ids);
    await deleteMemory(env.DB, ids.keep);
    const response = await post("/console/checks/keep-newer", fields);
    expect(response.headers.get("Location")).toContain("done=gone");
    expect((await memories()).find(({ id }) => id === ids.drop)!.deleted_at).toBeNull();
  });

  it.each(["keep", "drop"] as const)("deletes nothing when the %s side was edited meanwhile", async (side) => {
    const ids = await twoAlike();
    const fields = await seenNow(ids);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await updateMemory(env.DB, ids[side], { content: "Broadband contract now ends in July" });
    const response = await post("/console/checks/keep-newer", fields);
    expect(response.headers.get("Location")).toContain("done=changed");
    expect((await memories()).every((memory) => memory.deleted_at === null)).toBe(true);
    expect(await pairs()).toHaveLength(1);
  });

  it("keeps both, and doesn't ask again", async () => {
    const ids = await twoAlike();
    const fields = await seenNow(ids);
    await post("/console/checks/keep-both", ids);
    expect(await view()).toContain("Nothing to sort out");
    expect((await memories()).every((memory) => memory.deleted_at === null)).toBe(true);
    // A form sent twice deletes nothing.
    expect((await post("/console/checks/keep-newer", fields)).headers.get("Location")).toContain("done=gone");
    expect((await memories())[0]!.deleted_at).toBeNull();
  });

  it("forgets a pair when either memory is erased", async () => {
    const { drop } = await twoAlike();
    await post("/console/memories/erase", { id: drop });
    expect(await pairs()).toEqual([]);
  });

  it("turns each check off and on", async () => {
    await openConsole();
    expect([...(await view()).matchAll(/name="on" autocomplete="off" checked/g)]).toHaveLength(2);
    // An unticked box isn't sent at all.
    await post("/console/checks/set", { check: "secrets" });
    expect([...(await view()).matchAll(/name="on" autocomplete="off" checked/g)]).toHaveLength(1);
    await post("/console/checks/set", { check: "secrets", on: "on" });
    expect([...(await view()).matchAll(/name="on" autocomplete="off" checked/g)]).toHaveLength(2);
    expect((await post("/console/checks/set", { check: "made-up" })).status).toBe(404);
  });
});
