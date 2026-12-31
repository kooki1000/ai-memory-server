import { applyD1Migrations, reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { deleteMemory, saveMemory, searchMemories, toFtsQuery, updateMemory } from "../src/memory";

// All data here is made up.
beforeEach(async () => {
  await reset();
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

const contents = async (options: Parameters<typeof searchMemories>[1]) =>
  (await searchMemories(env.DB, options)).map((memory) => memory.content);

describe("memory store", () => {
  it("saves with defaults and finds by keyword, including word endings", async () => {
    const saved = await saveMemory(env.DB, { content: "Sam is planning the launch party" });
    expect(saved).toMatchObject({ type: "note", about: null, source: null });
    expect(await contents({ query: "plans" })).toEqual(["Sam is planning the launch party"]);
    expect(await contents({ query: "giraffe" })).toEqual([]);
  });

  it("ranks memories that match more words first", async () => {
    await saveMemory(env.DB, { content: "The garden project needs soil" });
    await saveMemory(env.DB, { content: "The garden project database is SQLite" });
    expect((await contents({ query: "what database does the garden project use?" }))[0]).toBe(
      "The garden project database is SQLite",
    );
  });

  it("filters by type and about, ignoring case", async () => {
    await saveMemory(env.DB, { content: "Likes hiking", type: "person", about: "Sam" });
    await saveMemory(env.DB, { content: "Ship on Friday", type: "decision", about: "Garden" });
    expect(await contents({ about: "sam" })).toEqual(["Likes hiking"]);
    expect(await contents({ type: "decision" })).toEqual(["Ship on Friday"]);
    expect(await contents({ type: "decision", about: "Sam" })).toEqual([]);
    expect(await contents({ query: "garden" })).toEqual(["Ship on Friday"]);
  });

  it("lists newest first without a query and respects the limit", async () => {
    await saveMemory(env.DB, { content: "first" });
    await saveMemory(env.DB, { content: "second" });
    expect(await contents({ limit: 1 })).toEqual(["second"]);
  });

  it("treats search syntax as plain words", async () => {
    await saveMemory(env.DB, { content: "Café notes" });
    for (const query of ['"cafe', "cafe) OR (", "content:cafe", "NOT cafe", "cafe*; DROP TABLE memories"]) {
      expect(await contents({ query })).toEqual(["Café notes"]);
    }
    expect(await contents({ query: "?!" })).toEqual([]);
    expect(toFtsQuery("?!")).toBeNull();
  });

  it("ignores the endings of contractions", async () => {
    await saveMemory(env.DB, { content: "Sam's dog is called Biscuit" });
    await saveMemory(env.DB, { content: "The weather station is on the roof" });
    for (const query of ["what's the weather", "what’s the weather", "isn't the weather"]) {
      expect(await contents({ query })).toEqual(["The weather station is on the roof"]);
    }
    expect(await contents({ query: "Sam's" })).toEqual(["Sam's dog is called Biscuit"]);
  });

  it("changes only what is given, and searches the new text", async () => {
    const saved = await saveMemory(env.DB, { content: "The fence is blue", about: "Garden", source: "First App" });
    vi.useFakeTimers({ now: Date.now() + 60_000 });
    const edited = await updateMemory(env.DB, saved.id, { content: "The fence is green", source: "Second App" });
    vi.useRealTimers();

    expect(edited).toMatchObject({ id: saved.id, about: "Garden", source: "Second App", created_at: saved.created_at });
    expect(edited!.updated_at > saved.updated_at).toBe(true);
    expect(await contents({ query: "blue" })).toEqual([]);
    expect(await contents({ query: "green" })).toEqual(["The fence is green"]);

    const retyped = await updateMemory(env.DB, saved.id, { type: "project", about: "" });
    expect(retyped).toMatchObject({ content: "The fence is green", type: "project", about: null, source: "Second App" });
    expect(await contents({ query: "garden" })).toEqual([]);
    expect(await updateMemory(env.DB, "made-up-id", { content: "x" })).toBeNull();
    // An edit made from an older reading changes nothing.
    expect(await updateMemory(env.DB, saved.id, { content: "The fence is red" }, saved.updated_at)).toBeNull();
    expect(await contents({})).toEqual(["The fence is green"]);
  });

  it("deletes a memory from the table and the index", async () => {
    const saved = await saveMemory(env.DB, { content: "temporary secret" });
    expect(await deleteMemory(env.DB, saved.id)).toBe(true);
    expect(await deleteMemory(env.DB, saved.id)).toBe(false);
    expect(await contents({ query: "secret" })).toEqual([]);
    expect(await contents({})).toEqual([]);
  });
});
