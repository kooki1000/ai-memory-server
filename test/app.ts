import { applyD1Migrations, createExecutionContext, reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { expect, vi } from "vitest";
import worker from "../src/index";
import { TEST_PASSWORD } from "./password";

// Walks the same path an AI app does. All data here is made up.
export const ORIGIN = "https://memory.example";
export const CALLBACK = "https://app.example/callback";

/** An empty database and key store with the tables in place. */
export async function freshDatabase(): Promise<void> {
  await reset();
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
}

export function call(path: string, init: RequestInit = {}, overrides: Partial<Env> = {}): Promise<Response> {
  const request = new Request(new URL(path, ORIGIN), { redirect: "manual", ...init });
  return Promise.resolve(worker.fetch(request as never, { ...env, ...overrides }, createExecutionContext()));
}

export function registration(ip?: string, name = "Test App"): Promise<Response> {
  return call("/oauth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(ip ? { "CF-Connecting-IP": ip } : {}) },
    body: JSON.stringify({ client_name: name, redirect_uris: [CALLBACK], token_endpoint_auth_method: "none" }),
  });
}

export async function register(name = "Test App"): Promise<string> {
  const response = await registration(undefined, name);
  expect(response.status).toBe(201);
  return ((await response.json()) as { client_id: string }).client_id;
}

export async function pkce() {
  const verifier = `${crypto.randomUUID()}${crypto.randomUUID()}`;
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = btoa(String.fromCharCode(...new Uint8Array(hash)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return { verifier, challenge };
}

/** Opens the sign-in page and returns what a browser would hold on to. */
export async function openSignIn(clientId: string) {
  const { verifier, challenge } = await pkce();
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: CALLBACK,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "xyz",
    resource: `${ORIGIN}/mcp`,
  });
  const path = `/authorize?${query}`;
  const response = await call(path);
  expect(response.status).toBe(200);
  const html = await response.text();
  const handle = /name="handle" value="([^"]+)"/.exec(html)?.[1] ?? "";
  const cookie = response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  return { path, html, handle, cookie, verifier, response };
}

export type SignIn = Awaited<ReturnType<typeof openSignIn>>;

export function submit(
  signIn: SignIn,
  password: string,
  extra: Record<string, string> = {},
  ip = "203.0.113.1",
  headers: Record<string, string> = {},
) {
  return call(signIn.path, {
    method: "POST",
    headers: { Cookie: signIn.cookie, "CF-Connecting-IP": ip, ...headers },
    body: new URLSearchParams({ handle: signIn.handle, password, decision: "allow", access: "full", ...extra }),
  });
}

export function token(body: Record<string, string>, overrides: Partial<Env> = {}) {
  return call("/oauth/token", { method: "POST", body: new URLSearchParams(body) }, overrides);
}

export async function signInAs(name = "Test App") {
  const clientId = await register(name);
  const signIn = await openSignIn(clientId);
  const approved = await submit(signIn, TEST_PASSWORD);
  expect(approved.status).toBe(302);
  const code = new URL(approved.headers.get("Location")!).searchParams.get("code")!;
  const response = await token({
    grant_type: "authorization_code",
    code,
    client_id: clientId,
    redirect_uri: CALLBACK,
    code_verifier: signIn.verifier,
  });
  expect(response.status).toBe(200);
  const tokens = (await response.json()) as { access_token: string; refresh_token: string };
  return { clientId, ...tokens };
}

export async function connect(accessToken: string, mode: "legacy" | "auto") {
  const client = new Client({ name: "test", version: "1.0.0" }, { versionNegotiation: { mode } });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("/mcp", ORIGIN), {
      requestInit: { headers: { Authorization: `Bearer ${accessToken}` } },
      fetch: (url, init) => call(String(url), init as RequestInit),
    }),
  );
  return client;
}

export function mcpRequest(accessToken: string | null, headers: Record<string, string> = {}, overrides: Partial<Env> = {}) {
  return call(
    "/mcp",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    },
    overrides,
  );
}

export const textOf = (result: unknown) => JSON.parse((result as { content: { text: string }[] }).content[0]!.text);

export const TEAM = "https://made-up.cloudflareaccess.com";
export const AUD = "made-up-audience";
export const ACCESS_SETTINGS = { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD };

/** Stands in for Access: a signing key, and its public half at the team's address. */
export async function fakeAccess() {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwks = { keys: [{ ...(await exportJWK(publicKey)), kid: "test", alg: "RS256" }] };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    expect(String(input instanceof Request ? input.url : input)).toBe(`${TEAM}/cdn-cgi/access/certs`);
    return Response.json(jwks);
  });
  return (claims: { iss?: string; aud?: string; exp?: string } = {}, key = privateKey) =>
    new SignJWT({ email: "owner@example.com" })
      .setProtectedHeader({ alg: "RS256", kid: "test" })
      .setIssuer(claims.iss ?? TEAM)
      .setAudience(claims.aud ?? AUD)
      .setExpirationTime(claims.exp ?? "5m")
      .sign(key);
}
