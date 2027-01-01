import { createScheduledController } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { generateKeyPair } from "jose";
import { beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { clientAddress } from "../src/limits";
import {
  CALLBACK,
  ORIGIN,
  ACCESS_SETTINGS as settings,
  AUD,
  TEAM,
  call,
  connect,
  fakeAccess,
  freshDatabase,
  mcpRequest,
  openSignIn,
  pkce,
  register,
  registration,
  signInAs,
  submit,
  textOf,
  token,
} from "./app";
import { TEST_PASSWORD } from "./password";

// Walks the same path an AI app does, from the first refused request to tool calls.
// All data here is made up.
beforeEach(freshDatabase);

describe("signing in", () => {
  it("refuses requests without a token and says where to sign in", async () => {
    const response = await mcpRequest(null);
    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toContain(
      `resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`,
    );
    expect((await mcpRequest("made-up")).status).toBe(401);

    const metadata = await (await call("/.well-known/oauth-authorization-server")).json();
    expect(metadata).toMatchObject({
      issuer: ORIGIN,
      registration_endpoint: `${ORIGIN}/oauth/register`,
      client_id_metadata_document_supported: true,
      code_challenge_methods_supported: ["S256"],
    });
  });

  it("escapes the app's name and can't be framed", async () => {
    const signIn = await openSignIn(await register('<script>alert("x")</script>'));
    expect(signIn.html).not.toContain("<script>");
    expect(signIn.html).toContain("app.example");
    expect(signIn.response.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
  });

  it("rejects a wrong password, then accepts the right one", async () => {
    const signIn = await openSignIn(await register());
    const wrong = await submit(signIn, "not-the-password-at-all");
    expect(wrong.status).toBe(401);
    expect(wrong.headers.get("Location")).toBeNull();
    const right = await submit(signIn, TEST_PASSWORD);
    expect(new URL(right.headers.get("Location")!).searchParams.get("state")).toBe("xyz");
  });

  it("sends the app away when the owner says no", async () => {
    const signIn = await openSignIn(await register());
    const denied = await submit(signIn, "", { decision: "deny" });
    expect(new URL(denied.headers.get("Location")!).searchParams.get("error")).toBe("access_denied");
  });

  it("won't accept the form from a browser that didn't open the page", async () => {
    const signIn = await openSignIn(await register());
    const forged = await submit({ ...signIn, cookie: "" }, TEST_PASSWORD);
    expect(forged.status).toBe(400);
    expect(forged.headers.get("Location")).toBeNull();
  });

  it("locks an address out after five tries, without affecting others", async () => {
    const signIn = await openSignIn(await register());
    for (let i = 0; i < 5; i++) expect((await submit(signIn, "wrong")).status).toBe(401);
    expect((await submit(signIn, TEST_PASSWORD)).status).toBe(429);
    expect((await submit(signIn, TEST_PASSWORD, {}, "203.0.113.2")).status).toBe(302);
  });

  it("stops everyone after a hundred tries in an hour", async () => {
    const signIn = await openSignIn(await register());
    for (let i = 0; i < 100; i++) await submit(signIn, "wrong", {}, `198.51.100.${i}`);
    expect((await submit(signIn, TEST_PASSWORD, {}, "203.0.113.9")).status).toBe(429);
  });

  it("ignores sign-in forms posted by other websites, without counting them", async () => {
    const signIn = await openSignIn(await register());
    for (const Origin of ["https://evil.example", "null"]) {
      for (let i = 0; i < 5; i++) {
        expect((await submit(signIn, "wrong", {}, "203.0.113.1", { Origin })).status).toBe(403);
      }
    }
    expect((await submit(signIn, TEST_PASSWORD, {}, "203.0.113.1", { Origin: ORIGIN })).status).toBe(302);
  });

  it("limits what one address can make the server store", async () => {
    for (let i = 0; i < 40; i++) await register();
    expect((await registration("203.0.113.1")).status).toBe(201);
    expect((await registration()).status).toBe(429);
  });

  it("caps what everyone together can make the server store, without stopping refreshes", async () => {
    const { clientId, refresh_token } = await signInAs();
    for (let i = 0; i < 200; i++) await registration(`198.51.100.${i}`);
    expect((await registration("203.0.113.50")).status).toBe(429);
    expect((await call("/authorize", { headers: { "CF-Connecting-IP": "203.0.113.51" } })).status).toBe(429);
    const response = await token({ grant_type: "refresh_token", refresh_token, client_id: clientId });
    expect(response.status).toBe(200);
  });

  it("limits signed token requests", async () => {
    let status = 0;
    for (let i = 0; i < 101; i++) status = (await token({ client_assertion: "x", client_id: "nobody" })).status;
    expect(status).toBe(429);
  });

  it("signs in an app that identifies itself with a metadata document, keeping no copy", async () => {
    const clientId = "https://client.example/metadata.json";
    vi.stubGlobal("fetch", async () =>
      Response.json(
        { client_id: clientId, client_name: "Document App", redirect_uris: [CALLBACK] },
        { headers: { "Cache-Control": "no-store" } },
      ),
    );
    try {
      const signIn = await openSignIn(clientId);
      expect(signIn.html).toContain("client.example");
      expect((await submit(signIn, TEST_PASSWORD)).status).toBe(302);
      const { keys } = await env.OAUTH_KV.list();
      expect(keys.map((key) => key.name.split(":")[0]).sort()).toEqual(["grant"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("stays closed until a long enough password is set", async () => {
    for (const OWNER_PASSWORD of [undefined, "", "too-short"]) {
      expect((await call("/authorize", {}, { OWNER_PASSWORD })).status).toBe(503);
    }
  });

  it("groups IPv6 addresses by network", () => {
    const address = (ip: string) =>
      clientAddress(new Request(ORIGIN, { headers: { "CF-Connecting-IP": ip } }));
    expect(address("2001:db8:1:2:aaaa::1")).toBe(address("2001:0db8:0001:0002:ffff:ffff:ffff:ffff"));
    expect(address("2001:db8:1:3::1")).not.toBe(address("2001:db8:1:2::1"));
    expect(address("203.0.113.1")).toBe("203.0.113.1");
  });
});

describe("a signed-in app", () => {
  it.each(["legacy", "auto"] as const)("saves, searches, edits and deletes (%s protocol)", async (mode) => {
    const { access_token } = await signInAs("Notebook App");
    const client = await connect(access_token, mode);
    expect(client.getProtocolEra()).toBe(mode === "auto" ? "modern" : "legacy");

    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "delete_memory",
      "resume_project",
      "save_memory",
      "search_memories",
      "update_memory",
    ]);

    const saved = textOf(
      await client.callTool({ name: "save_memory", arguments: { content: "The demo garden has six beds" } }),
    );
    expect(saved.source).toBe("Notebook App");

    const found = textOf(await client.callTool({ name: "search_memories", arguments: { query: "garden" } }));
    expect(found.memories).toEqual([saved]);

    const edited = textOf(
      await client.callTool({
        name: "update_memory",
        arguments: { id: saved.id, content: "The demo garden has eight beds", updated_at: saved.updated_at },
      }),
    );
    expect(edited).toMatchObject({ id: saved.id, content: "The demo garden has eight beds" });
    expect(textOf(await client.callTool({ name: "search_memories", arguments: {} })).memories).toEqual([edited]);

    await client.callTool({ name: "delete_memory", arguments: { id: saved.id } });
    const after = textOf(await client.callTool({ name: "search_memories", arguments: {} }));
    expect(after.memories).toEqual([]);

    const missing = await client.callTool({ name: "delete_memory", arguments: { id: saved.id } });
    expect(missing.isError).toBe(true);
    await client.close();
  });

  it("records who wrote the text, and refuses edits that change nothing", async () => {
    const first = await connect((await signInAs("Notebook App")).access_token, "auto");
    const second = await connect((await signInAs("Phone App")).access_token, "auto");
    const { id, updated_at } = textOf(
      await first.callTool({ name: "save_memory", arguments: { content: "Six beds" } }),
    );
    const edit = (arguments_: Record<string, unknown>) =>
      second.callTool({ name: "update_memory", arguments: arguments_ });

    const moved = textOf(await edit({ id, about: "Garden" }));
    expect(moved.source).toBe("Notebook App");

    // Without saying what was read, or having read an older version, the text stays.
    expect((await edit({ id, content: "Seven beds" })).isError).toBe(true);
    const outdated = "2000-01-01T00:00:00.000Z";
    expect(textOf(await edit({ id, content: "Seven beds", updated_at: outdated })).error).toContain("changed since");

    const edited = textOf(await edit({ id, content: "Eight beds", updated_at: moved.updated_at }));
    expect(edited.source).toBe("Phone App");

    for (const arguments_ of [{ id }, { id, content: "  ", updated_at }, { id: "made-up-id", about: "x" }]) {
      expect((await edit(arguments_)).isError).toBe(true);
    }
    expect(textOf(await first.callTool({ name: "search_memories", arguments: {} })).memories).toMatchObject([
      { content: "Eight beds", about: "Garden" },
    ]);
    await first.close();
    await second.close();
  });

  it("can pick up a project where another app left it", async () => {
    const first = await connect((await signInAs("Notebook App")).access_token, "auto");
    const second = await connect((await signInAs("Phone App")).access_token, "auto");
    const state = textOf(
      await first.callTool({
        name: "save_memory",
        arguments: { content: "Beds built. Next: buy soil", type: "project", about: "Garden" },
      }),
    );
    const resume = async (arguments_: Record<string, unknown>) =>
      textOf(await second.callTool({ name: "resume_project", arguments: arguments_ }));

    expect(await resume({})).toEqual({ projects: [{ name: "Garden", updated_at: state.updated_at }] });
    expect(await resume({ project: "garden" })).toEqual({
      project: "garden",
      state: [state],
      decisions: [],
      recent: [],
    });
    expect((await resume({ project: "Gardens" })).projects).toMatchObject([{ name: "Garden" }]);
    await first.close();
    await second.close();
  });

  it("asks about old facts until they are confirmed", async () => {
    const client = await connect((await signInAs()).access_token, "auto");
    const { id } = textOf(await client.callTool({ name: "save_memory", arguments: { content: "Six beds" } }));
    const oneYearAgo = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000).toISOString();
    await env.DB.prepare("UPDATE memories SET updated_at = ? WHERE id = ?").bind(oneYearAgo, id).run();
    const due = async () =>
      textOf(await client.callTool({ name: "search_memories", arguments: { stale: true } })).memories;

    expect(await due()).toMatchObject([{ id, stale: true }]);
    const confirmed = textOf(await client.callTool({ name: "update_memory", arguments: { id, still_true: true } }));
    expect(confirmed).toMatchObject({ content: "Six beds", source: "Test App" });
    expect(await due()).toEqual([]);
    await client.close();
  });

  it("can't read or bring back anything deleted or replaced", async () => {
    const client = await connect((await signInAs()).access_token, "auto");
    const answers: string[] = [];
    const run = async (name: string, arguments_: Record<string, unknown> = {}) => {
      const result = await client.callTool({ name, arguments: arguments_ });
      answers.push(JSON.stringify(result));
      return result;
    };
    const saved = textOf(await run("save_memory", { content: "Zucchini bed", type: "project", about: "Garden" }));
    const { id } = saved;
    answers.length = 0;

    // Once replaced, the earlier text is out of reach.
    await run("update_memory", { id, content: "Courgette bed", updated_at: saved.updated_at });
    await run("search_memories", { query: "zucchini courgette" });
    await run("resume_project", { project: "Garden" });
    expect(answers.join()).not.toMatch(/Zucchini/);

    expect(textOf(await run("delete_memory", { id }))).toEqual({ deleted: id, restorable_for_days: 30, restore_in: "console" });
    answers.length = 0;

    // An app with an old tool list still asks for deleted memories this way.
    expect((await run("search_memories", { deleted: true })).isError).toBe(true);
    expect(textOf(await run("search_memories")).memories).toEqual([]);
    expect(textOf(await run("search_memories", { query: "courgette zucchini" })).memories).toEqual([]);
    await run("resume_project");
    await run("resume_project", { project: "Garden" });
    expect((await run("update_memory", { id, still_true: true })).isError).toBe(true);
    const again = textOf(await run("save_memory", { content: "Courgette bed again", about: "Garden" }));
    expect(again.similar).toBeUndefined();
    answers.pop();
    expect(answers.join()).not.toMatch(/Zucchini|Courgette/);

    // The tools an old list may still offer are gone.
    for (const name of ["memory_history", "restore_memory"]) {
      const answer = await client.callTool({ name, arguments: { id, version: 1 } }).catch((error: unknown) => error);
      expect(answer instanceof Error || (answer as { isError?: boolean }).isError).toBe(true);
      expect(String(JSON.stringify(answer))).not.toMatch(/Zucchini|Courgette/);
    }
    const row = await env.DB.prepare("SELECT content, deleted_at FROM memories WHERE id = ?").bind(id).first();
    expect(row).toEqual({ content: "Courgette bed", deleted_at: expect.any(String) });
    // Saying it must be gone for good still works, and takes the history with it.
    expect(textOf(await run("delete_memory", { id, forever: true }))).toEqual({ deleted: id, forever: true });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM memory_history").first()).toEqual({ n: 0 });
    await client.close();
  });

  it("purges on its daily schedule", async () => {
    await env.DB.prepare(
      `INSERT INTO memories (id, content, created_at, updated_at, deleted_at)
       VALUES ('made-up', 'Six beds', '2000-01-01', '2000-01-01', '2000-01-02T00:00:00.000Z')`,
    ).run();
    await worker.scheduled(createScheduledController(), env);
    expect(await env.DB.prepare("SELECT id FROM memories").first()).toBeNull();
  });

  it("is refused oversized input", async () => {
    const { access_token } = await signInAs();
    const client = await connect(access_token, "auto");
    const result = await client.callTool({ name: "save_memory", arguments: { content: "x".repeat(8001) } });
    expect(result.isError).toBe(true);
    await expect(
      client.callTool({ name: "save_memory", arguments: { content: "x".repeat(70_000) } }),
    ).rejects.toThrow();
  });

  it("can't be driven by another website", async () => {
    const { access_token } = await signInAs();
    expect((await mcpRequest(access_token, { Origin: "https://evil.example" })).status).toBe(403);
    expect((await mcpRequest(access_token, { Origin: ORIGIN })).status).toBe(200);
  });

  it("can refresh its token", async () => {
    const { clientId, refresh_token } = await signInAs();
    const response = await token({ grant_type: "refresh_token", refresh_token, client_id: clientId });
    expect(response.status).toBe(200);
  });

  it("is signed out when the password changes", async () => {
    const changed = { OWNER_PASSWORD: "a-completely-new-password" };
    const { clientId, access_token, refresh_token } = await signInAs();
    expect((await mcpRequest(access_token, {}, changed)).status).toBe(401);
    const response = await token({ grant_type: "refresh_token", refresh_token, client_id: clientId }, changed);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "invalid_grant" });
  });
});

describe("transport", () => {
  it("refuses plain HTTP and tells browsers to keep using HTTPS", async () => {
    const plain = await call("http://memory.example/mcp", { method: "POST" });
    expect(plain.status).toBe(403);

    const secure = await call("/");
    expect(secure.headers.get("Strict-Transport-Security")).toBe("max-age=31536000");

    const local = await call("http://localhost:8787/");
    expect(local.status).toBe(404);
  });
});

describe("visitors", () => {
  it("only see a bare Not found", async () => {
    for (const path of ["/", "/anything", "/authorize/anything", "/mcp-anything", "/favicon.ico"]) {
      const response = await call(path);
      expect(response.status).toBe(404);
      expect(await response.text()).toBe("Not found");
    }
  });
});

describe("the icon", () => {
  it("is linked from the pages, allowed by their policy and served as a PNG", async () => {
    const page = await call("/authorize");
    expect(page.headers.get("Content-Security-Policy")).toContain("img-src 'self'");

    const icon = await call("/favicon.png");
    expect([icon.status, icon.headers.get("Content-Type")]).toEqual([200, "image/png"]);
    expect([...new Uint8Array(await icon.arrayBuffer()).slice(1, 4)]).toEqual([0x50, 0x4e, 0x47]);
  });
});

describe("Cloudflare Access on the sign-in page", () => {
  const view = (token?: string, overrides: Partial<Env> = settings) =>
    call("/authorize", token ? { headers: { "Cf-Access-Jwt-Assertion": token } } : {}, overrides);

  it("lets through only tokens that Access signed for this app", async () => {
    const sign = await fakeAccess();
    const stranger = await generateKeyPair("RS256");

    for (const token of [
      undefined,
      "not-a-token",
      await sign({ aud: "another-app" }),
      await sign({ iss: "https://other.cloudflareaccess.com" }),
      await sign({ exp: "-1m" }),
      await sign({}, stranger.privateKey),
    ]) {
      expect((await view(token)).status).toBe(403);
    }

    // Past the check, this bare request fails for having no sign-in details.
    expect((await view(await sign())).status).toBe(400);
    vi.restoreAllMocks();
  });

  it("refuses everyone when only half set up", async () => {
    expect((await view(undefined, { ACCESS_AUD: AUD })).status).toBe(403);
  });

  it("leaves the paths apps call open", async () => {
    const response = await call("/.well-known/oauth-authorization-server", {}, settings);
    expect(response.status).toBe(200);
  });
});

describe("which apps can be given access", () => {
  async function signInPage(redirectUri: string, extra: Record<string, string> = {}) {
    const registered = await call("/oauth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_name: "Claude", redirect_uris: [redirectUri], token_endpoint_auth_method: "none" }),
    });
    const { client_id } = (await registered.json()) as { client_id: string };
    const { challenge } = await pkce();
    const query = new URLSearchParams({
      response_type: "code",
      client_id,
      redirect_uri: redirectUri,
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: `${ORIGIN}/mcp`,
      ...extra,
    });
    return call(`/authorize?${query}`);
  }

  it("allows Claude, ChatGPT and programs on your own computer", async () => {
    for (const uri of [
      "https://claude.ai/api/mcp/auth_callback",
      "https://chatgpt.com/connector_platform_oauth_redirect",
      "http://localhost:3118/callback",
      "http://127.0.0.1:52011/callback",
    ]) {
      expect((await signInPage(uri)).status).toBe(200);
    }
  });

  it("refuses an app that only calls itself Claude", async () => {
    for (const uri of ["https://attacker.example/callback", "https://claude.ai.attacker.example/api/mcp/auth_callback"]) {
      const response = await signInPage(uri);
      expect(response.status).toBe(403);
      expect(await response.text()).not.toContain('type="password"');
    }
  });

  it("warns against allowing a sign-in you didn't start", async () => {
    const page = await signInPage("https://chatgpt.com/connector_platform_oauth_redirect");
    expect(await page.text()).toContain("Continue only if you just started");
  });

  it("allows ChatGPT's one address and nothing near it", async () => {
    for (const uri of [
      "https://chatgpt.com/connector/oauth/some-other-id",
      "https://chatgpt.com/connector_platform_oauth_redirect/extra",
      "https://chatgpt.com/connector_platform_oauth_redirect?next=1",
      "https://chatgpt.com.attacker.example/connector_platform_oauth_redirect",
    ]) {
      expect((await signInPage(uri)).status).toBe(403);
    }
  });

  // ChatGPT only uses the address above if every sign-in reply names the server.
  it("names itself in sign-in replies, approved or denied", async () => {
    const metadata = (await (await call("/.well-known/oauth-authorization-server")).json()) as {
      issuer: string;
      authorization_response_iss_parameter_supported: boolean;
    };
    expect(metadata.authorization_response_iss_parameter_supported).toBe(true);
    const clientId = await register();
    for (const decision of ["allow", "deny"]) {
      const response = await submit(await openSignIn(clientId), TEST_PASSWORD, { decision });
      expect(new URL(response.headers.get("Location")!).searchParams.get("iss")).toBe(metadata.issuer);
    }
  });

  it("refuses a sign-in without PKCE", async () => {
    const response = await signInPage("https://claude.ai/api/mcp/auth_callback", {
      code_challenge: "",
      code_challenge_method: "",
    });
    expect(response.status).not.toBe(200);
  });
});
