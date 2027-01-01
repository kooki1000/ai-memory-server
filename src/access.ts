import { createRemoteJWKSet, jwtVerify } from "jose";

// Optional second check on the sign-in page: Cloudflare Access sits in front of
// /authorize and signs every request it lets through. Checking that signature
// here means nobody can get round Access by reaching the Worker another way.

const keySets = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function keysFor(issuer: string) {
  let keys = keySets.get(issuer);
  if (!keys) {
    keys = createRemoteJWKSet(new URL("/cdn-cgi/access/certs", issuer));
    keySets.set(issuer, keys);
  }
  return keys;
}

/** Whether either Access secret is set, so the pages behind it expect Access. */
export function usesAccess(env: Env): boolean {
  return Boolean(env.ACCESS_TEAM_DOMAIN?.trim() || env.ACCESS_AUD?.trim());
}

/**
 * True when Access isn't set up, or the request carries a valid Access token.
 * Setting only one of the two secrets is a mistake, so it refuses everyone.
 */
export async function passedAccess(request: Request, env: Env): Promise<boolean> {
  if (!usesAccess(env)) return true;
  const team = env.ACCESS_TEAM_DOMAIN?.trim() ?? "";
  const audience = env.ACCESS_AUD?.trim() ?? "";
  if (!team || !audience) return false;

  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token) return false;
  try {
    // Accept the team domain with or without "https://" and a trailing slash.
    const issuer = new URL(team.includes("://") ? team : `https://${team}`).origin;
    await jwtVerify(token, keysFor(issuer), {
      issuer,
      audience,
      algorithms: ["RS256"],
      requiredClaims: ["exp"],
    });
    return true;
  } catch {
    return false;
  }
}
