import { OAuthError, OAuthProvider, type OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { originValidationResponse } from "@modelcontextprotocol/server";
import { passedAccess } from "./access";
import { type AppProps, authorize, page } from "./authorize";
import { allowStorageWrite } from "./limits";
import { logSecurityEvent } from "./log";
import { handleMcp } from "./mcp";
import { purgeExpired } from "./memory";
import { passwordVersion } from "./password";

const THIRTY_DAYS = 30 * 24 * 60 * 60;

/** Signed-in requests to /mcp end up here. The provider has already checked the token. */
async function mcp(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  // MCP asks servers to refuse other websites. Apps and command-line tools send no Origin.
  const rejected = originValidationResponse(request, [url.hostname]);
  if (rejected) {
    logSecurityEvent("origin_refused", { origin: request.headers.get("Origin")?.slice(0, 300) ?? "" });
    return rejected;
  }

  const props = ctx.props as AppProps;
  if (props.passwordVersion !== (await passwordVersion(env))) {
    return new Response("Sign in again", {
      status: 401,
      headers: {
        "WWW-Authenticate": `Bearer error="invalid_token", resource_metadata="${url.origin}/.well-known/oauth-protected-resource/mcp"`,
      },
    });
  }
  return handleMcp(request, env.DB, props.app);
}

/** Everything that doesn't need a token: the sign-in page, and "Not found" for the rest. */
async function site(request: Request, env: Env): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname === "/authorize") {
    // Checked before anything is stored or counted, so strangers can't cause either.
    if (!(await passedAccess(request, env))) {
      return page("Not allowed", "<p>This sign-in page is protected by Cloudflare Access.</p>", 403);
    }
    return authorize(request, env, (env as Env & { OAUTH_PROVIDER: OAuthHelpers }).OAUTH_PROVIDER);
  }
  // Visitors aren't told what runs here.
  return new Response("Not found", { status: 404 });
}

/** Whether an anonymous request that would store something is still allowed to. */
async function withinAllowance(request: Request, env: Env): Promise<boolean> {
  const { pathname } = new URL(request.url);
  if (request.method !== "POST") return true;
  if (pathname === "/oauth/register") return allowStorageWrite(env.DB, request, "sign-in");
  if (pathname === "/oauth/token") {
    const form = await request.clone().formData().catch(() => null);
    if (form?.has("client_assertion")) return allowStorageWrite(env.DB, request, "signed-token");
  }
  return true;
}

/**
 * Built per request so that nobody has to configure the server's address: it is
 * whatever address the request came in on.
 */
function createProvider(origin: string, env: Env): OAuthProvider<Env> {
  return new OAuthProvider<Env>({
    apiRoute: "/mcp",
    apiHandler: { fetch: mcp },
    defaultHandler: { fetch: site },
    authorizeEndpoint: "/authorize",
    tokenEndpoint: "/oauth/token",
    // Apps identify themselves with a metadata document (CIMD), or register
    // themselves (DCR, older but still widely used).
    clientIdMetadataDocumentEnabled: true,
    // Keeping a backup copy of those documents would let anyone cause a KV write
    // with each request, so don't.
    clientIdMetadataDocumentFallback: false,
    clientRegistrationEndpoint: "/oauth/register",
    resourceMetadata: {
      resource: `${origin}/mcp`,
      authorization_servers: [origin],
      resource_name: "AI Memory",
    },
    accessTokenTTL: 60 * 60,
    // An app stays signed in while it is used, and drops off after 30 idle days.
    refreshTokenTTL: THIRTY_DAYS,
    refreshTokenIdleTTL: THIRTY_DAYS,
    async tokenExchangeCallback({ props }) {
      if ((props as AppProps).passwordVersion !== (await passwordVersion(env))) {
        throw new OAuthError("invalid_grant", { description: "The password changed. Sign in again." });
      }
    },
  });
}

const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

/** Passwords and tokens must never travel unencrypted, except to your own computer. */
function insecure(url: URL): boolean {
  return url.protocol !== "https:" && !LOOPBACK_HOSTS.includes(url.hostname);
}

/** Tells browsers to use only HTTPS for this address from now on. */
function withHsts(response: Response): Response {
  const secured = new Response(response.body, response);
  secured.headers.set("Strict-Transport-Security", "max-age=31536000");
  return secured;
}

async function respond(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  if (!(await withinAllowance(request, env))) {
    return Response.json({ error: "temporarily_unavailable" }, { status: 429 });
  }
  return createProvider(new URL(request.url).origin, env).fetch(request, env, ctx);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (insecure(url)) return new Response("Use https", { status: 403 });
    const response = await respond(request, env, ctx);
    return url.protocol === "https:" ? withHsts(response) : response;
  },
  /** Runs daily, on the schedule in wrangler.jsonc. */
  async scheduled(_controller, env) {
    await purgeExpired(env.DB);
  },
} satisfies ExportedHandler<Env>;
