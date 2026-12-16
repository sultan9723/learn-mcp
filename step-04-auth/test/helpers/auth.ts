import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { organization, testUtils } from "better-auth/plugins";

// Test-only Better Auth instance: in-memory, with testUtils() so a test can
// mint real users, organizations, memberships and sessions with no HTTP
// round trip (https://better-auth.com/docs/plugins/test-utils). This lives
// under test/helpers, not src/, because src/index.ts never constructs or
// imports a concrete auth implementation — it only declares the shape it
// needs (see `AuthLike` in src/index.ts) and takes one as a parameter to
// `createHandler`. A test builds its own instance with this factory and
// passes it to `createHandler` directly, so it never touches the Worker's
// (currently nonexistent) default export.
//
// The store must be pre-seeded with every table Better Auth's core and the
// organization plugin can touch, not just the ones a test's own setup
// writes to: `deleteUser` always cascades into `account` even when nothing
// ever created one (no email/password or OAuth provider is configured
// here), and the memory adapter throws "Model X not found" for any table
// it was never seeded with — it only auto-creates a table on its first
// insert, not on lookup or delete.
export function createTestAuth() {
  return betterAuth({
    secret: "test-only-secret-do-not-use-in-production",
    baseURL: "http://example.com",
    database: memoryAdapter({
      user: [],
      session: [],
      account: [],
      verification: [],
      organization: [],
      member: [],
      invitation: [],
    }),
    plugins: [organization(), testUtils()],
  });
}
