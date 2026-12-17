import { betterAuth } from "better-auth";
import { organization, jwt } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";

// What buildAuth needs from an environment: just enough to configure
// Better Auth, not the whole Cloudflare.Env. This lets the (separate,
// not-yet-written) schema-generation script call this exact function with a
// fake env — a local-sqlite stand-in for DATABASE, plain strings for the
// rest — so the schema it generates always matches the real plugin list,
// with no second copy of that list anywhere.
export interface AuthEnv {
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL: string;
  DATABASE: D1Database;
}

export function buildAuth(env: AuthEnv) {
  return betterAuth({
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    database: env.DATABASE,
    plugins: [
      // Every user belongs to a company (a tenant) with a role. Does not
      // create one on sign-up by itself — that still needs an explicit
      // databaseHooks.user.create.after hook, not written yet.
      organization(),
      // mcp() is itself the OAuth 2.1 provider (built on oauthProvider()) —
      // do not also register oauthProvider() separately.
      mcp({
        // The canonical MCP resource URL (RFC 8707/9728): issued tokens are
        // audience-bound to it. Must match the deployed /mcp endpoint.
        resource: `${env.BETTER_AUTH_URL}/mcp`,
        // Required by McpOptions (built on oauth-provider's OAuthOptions).
        // Placeholders: these routes don't exist in this Worker yet — that's
        // "Protect the MCP endpoint" / OAuth metadata work, a later step,
        // not part of auth.ts.
        loginPage: "/sign-in",
        consentPage: "/consent",
        // cimd() (Client ID Metadata Documents) is parked: its one shipped
        // fetch implementation (@better-auth/cimd/node) depends on Node's
        // getaddrinfo DNS API for connection pinning, which Cloudflare
        // Workers' fetch() has no equivalent for. Until that's resolved,
        // Dynamic Client Registration is the fallback the MCP spec still
        // allows, so it's turned on here instead.
        //
        // Tradeoff, for NOTES.md: this makes client registration open and
        // unreviewed — any app can self-register under any name/redirect
        // URI, with no owner-side approval step (no token-validator
        // callback is defined below, which is what would gate it). This
        // does not affect user sign-in or consent, only which app is
        // allowed to ask for it. CIMD would close this gap by having the
        // client prove its identity via a document it publishes, rather
        // than just asserting one.
        allowDynamicClientRegistration: true,
      }),
      // Signs the access tokens MCP clients send on every request.
      jwt(),
    ],
  });
}

// Lazy per-isolate singleton: env isn't bound until the first request
// reaches this isolate, so this can't be built at module top level. Built
// once, then reused for the isolate's lifetime — not rebuilt per request —
// because createHandler's mcpHandler.notify (index.ts) must persist across
// requests on this isolate.
let instance: ReturnType<typeof buildAuth> | undefined;

// BETTER_AUTH_SECRET/BETTER_AUTH_URL aren't bindings, so `wrangler types`
// doesn't know about them yet — they'll be set as a Worker secret and a var
// (wrangler.jsonc/.dev.vars) in a later step, not this one. The intersection
// type documents what getAuth needs beyond today's Cloudflare.Env without
// touching secrets configuration now.
export function getAuth(
  env: Cloudflare.Env & { BETTER_AUTH_SECRET: string; BETTER_AUTH_URL: string },
): ReturnType<typeof buildAuth> {
  if (!instance) {
    instance = buildAuth({
      BETTER_AUTH_SECRET: env.BETTER_AUTH_SECRET,
      BETTER_AUTH_URL: env.BETTER_AUTH_URL,
      DATABASE: env.DATABASE,
    });
  }
  return instance;
}
