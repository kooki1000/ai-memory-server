declare namespace Cloudflare {
  interface Env {
    OWNER_PASSWORD?: string;
    TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
  }
}
