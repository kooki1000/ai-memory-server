// The font and icon, bundled with the code (see "rules" in wrangler.jsonc).
declare module "*.woff2" {
  const bytes: ArrayBuffer;
  export default bytes;
}

declare module "*.png" {
  const bytes: ArrayBuffer;
  export default bytes;
}

// Secrets aren't listed in wrangler.jsonc, so `wrangler types` can't know about them.
interface Env {
  OWNER_PASSWORD?: string;
  /** Both optional: set them to require Cloudflare Access on the sign-in page. */
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  /** Optional: sign-in addresses of apps besides Claude and ChatGPT, separated by commas. */
  ALLOWED_REDIRECT_URIS?: string;
}
