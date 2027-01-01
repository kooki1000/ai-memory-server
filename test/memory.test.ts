import { applyD1Migrations, reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  deleteMemory,
  eraseMemory,
  listProjects,
  memoryHistory,
  purgeExpired,
  restoreVersion,
  resumeProject,
  saveMemory,
  searchMemories,
  toFtsQuery,
  undeleteMemory,
  updateMemory,
} from "../src/memory";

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

  it("gathers a project's state, decisions and other recent memories", async () => {
    const about = "Garden";
    await saveMemory(env.DB, { content: "Beds built. Next: buy soil", type: "project", about });
    await saveMemory(env.DB, { content: "Use raised beds, the ground is clay", type: "decision", about });
    await saveMemory(env.DB, { content: "Talked about tomatoes", type: "chat", about: "garden" });
    await saveMemory(env.DB, { content: "Unrelated", type: "project", about: "Shed" });

    const { state, decisions, recent } = await resumeProject(env.DB, "GARDEN");
    expect(state.map((memory) => memory.content)).toEqual(["Beds built. Next: buy soil"]);
    expect(decisions.map((memory) => memory.content)).toEqual(["Use raised beds, the ground is clay"]);
    expect(recent.map((memory) => memory.content)).toEqual(["Talked about tomatoes"]);

    // Decisions past the newest ten don't turn up as other memories.
    // Nor do they crowd out the older ones that are.
    for (let i = 0; i < 20; i++) await saveMemory(env.DB, { content: `choice ${i}`, type: "decision", about });
    const later = await resumeProject(env.DB, about);
    expect(later.decisions).toHaveLength(10);
    expect(later.recent.map((memory) => memory.type)).toEqual(["chat"]);
  });

  it("lists projects once each, latest first, and leaves out people", async () => {
    vi.useFakeTimers({ now: new Date("2026-01-01T00:00:00Z") });
    await saveMemory(env.DB, { content: "a", type: "project", about: "garden" });
    vi.advanceTimersByTime(60_000);
    await saveMemory(env.DB, { content: "b", type: "project", about: "Shed" });
    vi.advanceTimersByTime(60_000);
    await saveMemory(env.DB, { content: "c", type: "decision", about: "Garden" });
    await saveMemory(env.DB, { content: "d", type: "person", about: "Sam" });
    await saveMemory(env.DB, { content: "e", type: "project" });
    vi.useRealTimers();

    expect((await listProjects(env.DB)).map((project) => project.name)).toEqual(["Garden", "Shed"]);

    // A deleted memory no longer counts.
    const [shed] = await searchMemories(env.DB, { about: "Shed" });
    await deleteMemory(env.DB, shed!.id);
    expect((await listProjects(env.DB)).map((project) => project.name)).toEqual(["Garden"]);
    expect((await resumeProject(env.DB, "Shed")).state).toEqual([]);
  });

  it("flags memories left unchanged for too long, except chat summaries", async () => {
    vi.useFakeTimers({ now: new Date("2026-01-01T00:00:00Z") });
    const old = await saveMemory(env.DB, { content: "Sam works at the library" });
    vi.advanceTimersByTime(1000);
    await saveMemory(env.DB, { content: "Sam cycles to work" });
    await saveMemory(env.DB, { content: "Talked with Sam about work", type: "chat" });
    vi.advanceTimersByTime(181 * 24 * 60 * 60 * 1000);
    await saveMemory(env.DB, { content: "Sam now works from home" });

    const flagged = async (options: Parameters<typeof searchMemories>[1]) =>
      (await searchMemories(env.DB, options)).filter((memory) => memory.stale).map((memory) => memory.content);
    expect((await flagged({ query: "work" })).sort()).toEqual(["Sam cycles to work", "Sam works at the library"]);
    expect(await contents({ stale: true })).toEqual(["Sam works at the library", "Sam cycles to work"]);

    await updateMemory(env.DB, old.id, {});
    expect(await contents({ stale: true, query: "library" })).toEqual([]);
    vi.useRealTimers();
  });

  it("hides a deleted memory until it is restored", async () => {
    const saved = await saveMemory(env.DB, { content: "temporary secret" });
    expect(await deleteMemory(env.DB, saved.id)).toBe(true);
    expect(await deleteMemory(env.DB, saved.id)).toBe(false);
    expect(await contents({ query: "secret" })).toEqual([]);
    expect(await contents({})).toEqual([]);
    expect(await updateMemory(env.DB, saved.id, { content: "x" })).toBeNull();

    const [gone] = await searchMemories(env.DB, { query: "secret", deleted: true });
    expect(gone).toMatchObject({ id: saved.id, deleted_at: expect.any(String) });
    expect(await undeleteMemory(env.DB, saved.id)).toEqual(saved);
    expect(await undeleteMemory(env.DB, saved.id)).toBeNull();
    expect(await contents({ query: "secret" })).toEqual(["temporary secret"]);
  });

  const rows = async (table: string) =>
    (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n;

  it("keeps what an edit replaced, and can put it back", async () => {
    const saved = await saveMemory(env.DB, { content: "Six beds", about: "Garden", source: "First App" });
    await updateMemory(env.DB, saved.id, { content: "Eight beds", source: "Second App" });
    // Nothing changes here, so there is nothing to keep.
    await updateMemory(env.DB, saved.id, {});
    await updateMemory(env.DB, saved.id, { content: "Eight beds" });

    const [earlier, ...others] = (await memoryHistory(env.DB, saved.id)).versions;
    expect(others).toEqual([]);
    expect(earlier).toMatchObject({ content: "Six beds", about: "Garden", source: "First App" });

    const restored = await restoreVersion(env.DB, saved.id, earlier!.version);
    expect(restored).toMatchObject({ content: "Six beds", source: "First App" });
    expect(await contents({ query: "six" })).toEqual(["Six beds"]);
    expect(await contents({ query: "eight" })).toEqual([]);
    // The restore can be undone too.
    expect((await memoryHistory(env.DB, saved.id)).versions.map((v) => v.content)).toEqual(["Eight beds", "Six beds"]);

    // Only the owner's console can bring a deleted memory back this way.
    await deleteMemory(env.DB, saved.id);
    expect(await restoreVersion(env.DB, saved.id, earlier!.version)).toBeNull();
    expect(await contents({})).toEqual([]);
    expect(await restoreVersion(env.DB, saved.id, earlier!.version, { revive: true })).toMatchObject({ content: "Six beds" });

    const other = await saveMemory(env.DB, { content: "Unrelated" });
    expect(await restoreVersion(env.DB, other.id, earlier!.version)).toBeNull();
    expect(await contents({ query: "unrelated" })).toEqual(["Unrelated"]);
  });

  it("can page back to the first version after many edits", async () => {
    const saved = await saveMemory(env.DB, { content: "version 0" });
    for (let i = 1; i <= 25; i++) await updateMemory(env.DB, saved.id, { content: `version ${i}` });

    const newest = await memoryHistory(env.DB, saved.id);
    expect(newest.versions).toHaveLength(20);
    expect(newest.more).toBe(true);
    const oldest = await memoryHistory(env.DB, saved.id, newest.versions.at(-1)!.version);
    expect(oldest.more).toBe(false);
    expect(oldest.versions.at(-1)!.content).toBe("version 0");
    expect(oldest.versions).toHaveLength(5);
  });

  it("erases a memory and its earlier versions for good", async () => {
    const saved = await saveMemory(env.DB, { content: "temporary secret" });
    await updateMemory(env.DB, saved.id, { content: "temporary" });
    await deleteMemory(env.DB, saved.id);
    expect(await eraseMemory(env.DB, saved.id)).toBe(true);
    expect(await eraseMemory(env.DB, saved.id)).toBe(false);
    expect(await rows("memories")).toBe(0);
    expect(await rows("memory_history")).toBe(0);
    expect(await contents({ query: "secret", deleted: true })).toEqual([]);
  });

  it("purges what was deleted or replaced more than 30 days ago", async () => {
    const day = 24 * 60 * 60 * 1000;
    vi.useFakeTimers({ now: new Date("2026-01-01T00:00:00Z") });
    const old = await saveMemory(env.DB, { content: "old" });
    const recent = await saveMemory(env.DB, { content: "recent" });
    const kept = await saveMemory(env.DB, { content: "first text" });
    await updateMemory(env.DB, kept.id, { content: "second text" });
    await deleteMemory(env.DB, old.id);
    vi.advanceTimersByTime(2 * day);
    await deleteMemory(env.DB, recent.id);
    vi.advanceTimersByTime(29 * day);
    await purgeExpired(env.DB);
    vi.useRealTimers();

    expect(await contents({ deleted: true })).toEqual(["recent"]);
    expect(await contents({})).toEqual(["second text"]);
    expect(await rows("memory_history")).toBe(0);
  });
});
