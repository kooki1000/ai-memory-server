import { OAuthError, OAuthProvider, type OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { originValidationResponse } from "@modelcontextprotocol/server";
import { type AppProps, authorize, page } from "./authorize";
import { clientAddress, takeAttempt } from "./limits";
import { handleMcp } from "./mcp";
import { passwordVersion } from "./password";

const THIRTY_DAYS = 30 * 24 * 60 * 60;

/** Signed-in requests to /mcp end up here. The provider has already checked the token. */
async function mcp(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  // MCP asks servers to refuse other websites. Apps and command-line tools send no Origin.
  const rejected = originValidationResponse(request, [url.hostname]);
  if (rejected) return rejected;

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

/** Everything that doesn't need a token: the sign-in page and a short landing page. */
async function site(request: Request, env: Env): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname === "/authorize") {
    return authorize(request, env, (env as Env & { OAUTH_PROVIDER: OAuthHelpers }).OAUTH_PROVIDER);
  }
  if (pathname === "/") {
    return page("AI Memory Server", "<p>Add this address, ending in <code>/mcp</code>, to your AI app.</p>");
  }
  return new Response("Not found", { status: 404 });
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

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    // Anyone may register an app, and each one is stored, so limit how often.
    if (url.pathname === "/oauth/register" && request.method === "POST") {
      const key = `register:${clientAddress(request)}`;
      if (!(await takeAttempt(env.DB, { key, max: 10, windowSeconds: 60 * 60 }))) {
        return Response.json({ error: "temporarily_unavailable" }, { status: 429 });
      }
    }
    return createProvider(url.origin, env).fetch(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
