import { OAuthError, OAuthProvider, type OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { originValidationResponse } from "@modelcontextprotocol/server";
import { passedAccess } from "./access";
import { authorize } from "./authorize";
import { type AppProps, connectionAccess, purgeActivity } from "./connections";
import { adminConsole, isConsolePath } from "./console";
import { allowStorageWrite } from "./limits";
import { logSecurityEvent } from "./log";
import { handleMcp } from "./mcp";
import { purgeExpired } from "./memory";
import { passwordVersion } from "./password";
import { purgeSessions } from "./session";
import { FONT_PATH, ICON_PATH, message, serveFont, serveIcon } from "./ui";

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
  // Null once the password changes, or the app is disconnected in the console.
  const access = props.passwordVersion === (await passwordVersion(env)) ? await connectionAccess(env.DB, props) : null;
  if (access === null) {
    return new Response("Sign in again", {
      status: 401,
      headers: {
        "WWW-Authenticate": `Bearer error="invalid_token", resource_metadata="${url.origin}/.well-known/oauth-protected-resource/mcp"`,
      },
    });
  }
  return handleMcp(request, env.DB, props, access);
}

/** Everything that doesn't need a token: the sign-in page, the console, and "Not found" for the rest. */
async function site(request: Request, env: Env): Promise<Response> {
  const { pathname } = new URL(request.url);
  const oauth = () => (env as Env & { OAUTH_PROVIDER: OAuthHelpers }).OAUTH_PROVIDER;
  // The pages can't load these from anywhere else.
  if (pathname === FONT_PATH) return serveFont();
  if (pathname === ICON_PATH) return serveIcon();
  if (isConsolePath(pathname)) return adminConsole(request, env, oauth());
  if (pathname === "/authorize") {
    // Checked before anything is stored or counted, so strangers can't cause either.
    if (!(await passedAccess(request, env))) {
      return message("Not allowed", "<p>This sign-in page is protected by Cloudflare Access.</p>", 403);
    }
    return authorize(request, env, oauth());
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
    async tokenExchangeCallback({ props, grantId }) {
      const current = props as AppProps;
      if (current.passwordVersion !== (await passwordVersion(env))) {
        throw new OAuthError("invalid_grant", { description: "The password changed. Sign in again." });
      }
      // Tokens carry the sign-in's id, so the console can change what it may do.
      const accessTokenProps: AppProps = { ...current, connection: grantId };
      if ((await connectionAccess(env.DB, accessTokenProps)) === null) {
        throw new OAuthError("invalid_grant", { description: "This app was disconnected. Connect it again." });
      }
      return { accessTokenProps };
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
    await Promise.all([purgeExpired(env.DB), purgeActivity(env.DB), purgeSessions(env.DB)]);
  },
} satisfies ExportedHandler<Env>;
