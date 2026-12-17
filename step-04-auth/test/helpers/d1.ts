import { applyD1Migrations, env, reset, type D1Migration } from "cloudflare:test";
import { buildAuth } from "../../src/auth";

// Loopback HTTP is allowed for mcp()'s `resource` in local development.
export const BASE_URL = "http://localhost:8787";

// TEST_MIGRATIONS is injected by vitest.config.ts, not declared in
// wrangler.jsonc, so it isn't on the generated Cloudflare.Env type. Typed
// here once instead of widening Cloudflare.Env for the whole project.
const migrations = (env as unknown as { TEST_MIGRATIONS: D1Migration[] }).TEST_MIGRATIONS;

// The plugin isolates storage per test FILE, not per test, so a test would
// otherwise see rows left by the one before it. reset() drops D1 tables AND
// the d1_migrations history, so reapplying every migration afterwards is
// idempotent by construction: it always starts from an empty database.
export async function freshDatabase(): Promise<D1Database> {
  await reset();
  await applyD1Migrations(env.DATABASE, migrations);
  return env.DATABASE;
}

// The real auth config from src/auth.ts against the real (local) D1 binding.
// Not the in-memory test helper: these tests exist to check the production
// plugin list, hooks and flags.
export function buildTestAuth() {
  return buildAuth({
    BETTER_AUTH_SECRET: "test-only-secret-at-least-32-characters-long",
    BETTER_AUTH_URL: BASE_URL,
    DATABASE: env.DATABASE,
  });
}
