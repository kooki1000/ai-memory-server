import { createScheduledController } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import {
  ACCESS_SETTINGS,
  ORIGIN,
  call,
  connect,
  fakeAccess,
  freshDatabase,
  mcpRequest,
  openSignIn,
  register,
  signInAs,
  submit,
  textOf,
  token,
} from "./app";
import { TEST_PASSWORD } from "./password";

// All data here is made up.
beforeEach(freshDatabase);

function post(path: string, fields: Record<string, string>, cookie = "", headers: Record<string, string> = {}) {
  return call(path, {
    method: "POST",
    headers: { Origin: ORIGIN, "CF-Connecting-IP": "203.0.113.1", ...(cookie ? { Cookie: cookie } : {}), ...headers },
    body: new URLSearchParams(fields),
  });
}

async function openConsole(): Promise<string> {
  const response = await post("/console/sign-in", { password: TEST_PASSWORD });
  expect(response.status).toBe(303);
  return response.headers.get("Set-Cookie")!.split(";")[0]!;
}

async function view(cookie: string, path = "/console/apps"): Promise<string> {
  const response = await call(path, { headers: { Cookie: cookie } });
  expect(response.status).toBe(200);
  return response.text();
}

/** The sign-in ids the console shows, in the order it shows them. */
const idsOn = (html: string) => [...html.matchAll(/name="id" value="([^"]+)"/g)].map((match) => match[1]!);

async function app(name: string) {
  const tokens = await signInAs(name);
  const client = await connect(tokens.access_token, "auto");
  const run = async (tool: string, args: Record<string, unknown> = {}) =>
    client.callTool({ name: tool, arguments: args });
  return { ...tokens, run };
}

const refresh = (signedIn: { clientId: string; refresh_token: string }) =>
  token({ grant_type: "refresh_token", refresh_token: signedIn.refresh_token, client_id: signedIn.clientId });

describe("the console's sign-in", () => {
  it("shows nothing and changes nothing until signed in", async () => {
    const home = await view("", "/console");
    expect(home).toContain('type="password"');
    const apps = await call("/console/apps");
    expect([apps.status, apps.headers.get("Location")]).toEqual([303, "/console"]);

    const signedIn = await app("Notebook App");
    const cookie = await openConsole();
    const [id] = idsOn(await view(cookie));
    for (const path of ["/console/apps/access", "/console/apps/disconnect"]) {
      for (const forged of ["", "__Host-console=made-up"]) {
        expect((await post(path, { id: id!, access: "read" }, forged)).headers.get("Location")).toBe("/console");
      }
    }
    expect((await signedIn.run("save_memory", { content: "Six beds" })).isError).toBeFalsy();
  });

  it("sets a cookie that only this site, and no script, can use", async () => {
    const response = await post("/console/sign-in", { password: TEST_PASSWORD });
    expect(response.headers.get("Set-Cookie")).toMatch(
      /^__Host-console=[0-9a-f]{64}; Path=\/; Secure; HttpOnly; SameSite=Strict$/,
    );
  });

  it("refuses forms from other websites", async () => {
    const cookie = await openConsole();
    for (const Origin of ["https://evil.example", "null"]) {
      expect((await post("/console/sign-in", { password: TEST_PASSWORD }, "", { Origin })).status).toBe(403);
      expect((await post("/console/apps/disconnect", { id: "all" }, cookie, { Origin })).status).toBe(403);
    }
    // A browser always sends Origin with a form, so one without it is refused too.
    const bare = await call("/console/sign-in", { method: "POST", body: new URLSearchParams({ password: TEST_PASSWORD }) });
    expect(bare.status).toBe(403);
  });

  it("shares its lockout with the apps' sign-in page", async () => {
    for (let i = 0; i < 5; i++) expect((await post("/console/sign-in", { password: "wrong" })).status).toBe(401);
    expect((await post("/console/sign-in", { password: TEST_PASSWORD })).status).toBe(429);
    const signIn = await openSignIn(await register());
    expect((await submit(signIn, TEST_PASSWORD)).status).toBe(429);
  });

  it("ends after 30 idle minutes, on sign out, or when the password changes", async () => {
    const idle = await openConsole();
    await env.DB.prepare("UPDATE console_sessions SET last_seen_at = last_seen_at - 1801").run();
    expect((await call("/console/apps", { headers: { Cookie: idle } })).status).toBe(303);

    const old = await openConsole();
    await env.DB.prepare("UPDATE console_sessions SET created_at = created_at - 43201").run();
    expect((await call("/console/apps", { headers: { Cookie: old } })).status).toBe(303);

    const cookie = await openConsole();
    const changed = { OWNER_PASSWORD: "a-completely-new-password" };
    expect((await call("/console/apps", { headers: { Cookie: cookie } }, changed)).status).toBe(303);
    const out = await post("/console/sign-out", {}, cookie);
    expect(out.headers.get("Set-Cookie")).toContain("Max-Age=0");
    expect((await call("/console/apps", { headers: { Cookie: cookie } })).status).toBe(303);
  });

  it("is not there at all until Access covers it, where Access is set up", async () => {
    const sign = await fakeAccess();
    for (const path of ["/console", "/console/apps", "/console/sign-in"]) {
      const response = await call(path, {}, ACCESS_SETTINGS);
      expect([response.status, await response.text()]).toEqual([404, "Not found"]);
    }
    const guess = await call(
      "/console/sign-in",
      { method: "POST", headers: { Origin: ORIGIN }, body: new URLSearchParams({ password: TEST_PASSWORD }) },
      ACCESS_SETTINGS,
    );
    expect(guess.status).toBe(404);

    const passed = await call("/console", { headers: { "Cf-Access-Jwt-Assertion": await sign() } }, ACCESS_SETTINGS);
    expect(passed.status).toBe(200);

    // The console says when the password is the only check, and only after signing in.
    const warning = "Your password is the only check";
    const cookie = await openConsole();
    expect(await view(cookie)).toContain(warning);
    expect(await (await call("/console")).text()).not.toContain(warning);
    const headers = { Cookie: cookie, "Cf-Access-Jwt-Assertion": await sign() };
    const behind = await (await call("/console/apps", { headers }, ACCESS_SETTINGS)).text();
    expect(behind).toContain("Connected apps");
    expect(behind).not.toContain(warning);
    vi.restoreAllMocks();
  });

  it("runs only its own script and can't be framed", async () => {
    const response = await call("/console/apps", { headers: { Cookie: await openConsole() } });
    const script = /<script>([\s\S]*?)<\/script>/.exec(await response.text())![1]!;
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(script));
    const policy = response.headers.get("Content-Security-Policy")!;
    expect(policy).toContain(`script-src 'sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}'`);
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("connect-src 'self'");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("serves its own font", async () => {
    const response = await call("/fonts/geist.woff2");
    expect(response.headers.get("Content-Type")).toBe("font/woff2");
    expect(new TextDecoder().decode((await response.arrayBuffer()).slice(0, 4))).toBe("wOF2");
  });
});

describe("connected apps", () => {
  it("lists the apps that got their tokens, with names made safe", async () => {
    await app('<img src=x onerror="alert(1)">');
    // Allowed, but the app never came back for its tokens.
    await submit(await openSignIn(await register("Half Done")), TEST_PASSWORD);

    const html = await view(await openConsole());
    expect(html).not.toContain("<img");
    expect(html).toContain("&#60;img");
    expect(html).toContain("app.example");
    expect(html).not.toContain("Half Done");
    expect(html).toContain(`${ORIGIN}/mcp`);
  });

  it("can make one app read only, and back", async () => {
    const notebook = await app("Notebook App");
    const phone = await app("Phone App");
    const cookie = await openConsole();
    const [id] = idsOn(await view(cookie));

    const changed = await post("/console/apps/access", { id: id!, access: "read" }, cookie);
    expect(changed.headers.get("Location")).toBe("/console/apps?done=access");

    const saved = textOf(await phone.run("save_memory", { content: "Six beds" }));
    for (const [tool, args] of [
      ["save_memory", { content: "Seven beds" }],
      ["update_memory", { id: saved.id, still_true: true }],
      ["delete_memory", { id: saved.id, forever: true }],
    ] as const) {
      const refused = await notebook.run(tool, args);
      expect(refused.isError).toBe(true);
      expect(textOf(refused).error).toContain("read only");
    }
    expect(textOf(await notebook.run("search_memories")).memories).toMatchObject([{ content: "Six beds" }]);
    expect((await notebook.run("resume_project")).isError).toBeFalsy();

    // It stays read only through a token refresh.
    const tokens = (await (await refresh(notebook)).json()) as { access_token: string };
    const again = await connect(tokens.access_token, "auto");
    expect((await again.callTool({ name: "save_memory", arguments: { content: "Seven beds" } })).isError).toBe(true);

    await post("/console/apps/access", { id: id!, access: "full" }, cookie);
    expect((await notebook.run("save_memory", { content: "Seven beds" })).isError).toBeFalsy();
  });

  it("can be chosen as read only when signing in", async () => {
    const signIn = await openSignIn(await register("Reader"));
    const approved = await submit(signIn, TEST_PASSWORD, { access: "read" });
    const code = new URL(approved.headers.get("Location")!).searchParams.get("code")!;
    const clientId = new URL(signIn.path, ORIGIN).searchParams.get("client_id")!;
    const response = await token({
      grant_type: "authorization_code",
      code,
      client_id: clientId,
      redirect_uri: "https://app.example/callback",
      code_verifier: signIn.verifier,
    });
    const { access_token } = (await response.json()) as { access_token: string };
    const client = await connect(access_token, "auto");
    expect((await client.callTool({ name: "save_memory", arguments: { content: "Six beds" } })).isError).toBe(true);
    expect(await view(await openConsole())).toContain('<option value="read" selected>');
  });

  it("keeps the choice after a wrong password", async () => {
    const signIn = await openSignIn(await register());
    const wrong = await submit(signIn, "wrong", { access: "read" });
    const html = await wrong.text();
    expect(html).toContain("Wrong password");
    expect(html).toContain('value="read" checked');
    expect(html).toContain(`value="${signIn.handle}"`);
  });

  it("cuts off a disconnected app at once, and only that one", async () => {
    const notebook = await app("Notebook App");
    const phone = await app("Phone App");
    const cookie = await openConsole();
    const [id] = idsOn(await view(cookie));

    const dialog = await view(cookie, `/console/apps?disconnect=${id}`);
    expect(dialog).toContain("Disconnect Notebook App?");
    // Opening the question changes nothing.
    expect((await mcpRequest(notebook.access_token)).status).toBe(200);

    await post("/console/apps/disconnect", { id: id! }, cookie);
    expect((await mcpRequest(notebook.access_token)).status).toBe(401);
    expect((await refresh(notebook)).status).toBe(400);
    expect((await mcpRequest(phone.access_token)).status).toBe(200);
    expect(await view(cookie)).not.toContain("Notebook App</strong>\n    <div");
    expect(idsOn(await view(cookie))).not.toContain(id);
  });

  it("shows only its own words after a change", async () => {
    const cookie = await openConsole();
    expect(await view(cookie, "/console/apps?done=constructor")).not.toContain('role="status"');
    expect(await view(cookie, "/console/apps?done=access")).toContain("Access changed.");
  });

  it("can disconnect everything, including a sign-in still on its way", async () => {
    const notebook = await app("Notebook App");
    const signIn = await openSignIn(await register("Half Done"));
    const approved = await submit(signIn, TEST_PASSWORD);
    const cookie = await openConsole();

    const done = await post("/console/apps/disconnect", { id: "all" }, cookie);
    expect(done.headers.get("Location")).toBe("/console/apps?done=disconnected-all");

    expect((await mcpRequest(notebook.access_token)).status).toBe(401);
    expect((await refresh(notebook)).status).toBe(400);
    const late = await token({
      grant_type: "authorization_code",
      code: new URL(approved.headers.get("Location")!).searchParams.get("code")!,
      client_id: new URL(signIn.path, ORIGIN).searchParams.get("client_id")!,
      redirect_uri: "https://app.example/callback",
      code_verifier: signIn.verifier,
    });
    expect(late.status).toBe(400);
    expect(await view(cookie)).toContain("No apps are connected");

    // Connecting again works.
    const back = await app("Notebook App");
    expect((await mcpRequest(back.access_token)).status).toBe(200);
  });
});

describe("recent activity", () => {
  const activity = async () =>
    (await env.DB.prepare("SELECT * FROM activity ORDER BY id").all<Record<string, unknown>>()).results;

  it("records the app, the action and the time, and nothing else", async () => {
    const notebook = await app("Notebook App");
    const { id, updated_at } = textOf(await notebook.run("save_memory", { content: "Zucchini", about: "Garden" }));
    await notebook.run("search_memories", { query: "Zucchini" });
    await notebook.run("resume_project", { project: "Garden" });
    await notebook.run("update_memory", { id, content: "Courgette", updated_at });
    await notebook.run("update_memory", { id, still_true: true });
    await notebook.run("delete_memory", { id });
    await notebook.run("delete_memory", { id, forever: true });
    // A call that does nothing isn't listed.
    await notebook.run("delete_memory", { id });

    const rows = await activity();
    expect(rows.map((row) => row.action)).toEqual([
      "saved",
      "searched",
      "resumed",
      "edited",
      "confirmed",
      "deleted",
      "erased",
    ]);
    expect(Object.keys(rows[0]!).sort()).toEqual(["action", "app", "at", "id"]);
    expect(JSON.stringify(rows)).not.toMatch(/Zucchini|Courgette|Garden/);

    const html = await view(await openConsole(), "/console/apps?show=50");
    expect(html).toContain("Searched memories");
    expect(html).toContain("Deleted a memory forever");
    expect(html).toContain("Last used <time");
  });

  it("shows the newest few until asked for more", async () => {
    const notebook = await app("Notebook App");
    await notebook.run("save_memory", { content: "Six beds" });
    for (let i = 0; i < 5; i++) await notebook.run("search_memories");

    const cookie = await openConsole();
    const short = await view(cookie);
    expect(short).not.toContain("Saved a memory");
    expect(short).toContain('href="/console/apps?show=55"');
    const long = await view(cookie, "/console/apps?show=55");
    expect(long).toContain("Saved a memory");
    expect(long).not.toContain("Show older");
  });

  it("erases entries after 30 days", async () => {
    const day = 24 * 60 * 60 * 1000;
    for (const [name, age] of [["Old App", 31], ["New App", 29]] as const) {
      await env.DB.prepare("INSERT INTO activity (app, action, at) VALUES (?, 'searched', ?)")
        .bind(name, new Date(Date.now() - age * day).toISOString())
        .run();
    }
    // Not shown, even before the daily job runs.
    expect(await view(await openConsole())).not.toContain("Old App");
    await worker.scheduled(createScheduledController(), env);
    expect((await activity()).map((row) => row.app)).toEqual(["New App"]);
  });
});
