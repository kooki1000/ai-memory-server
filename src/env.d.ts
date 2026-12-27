// Secrets aren't listed in wrangler.jsonc, so `wrangler types` can't know about them.
interface Env {
  OWNER_PASSWORD?: string;
}
