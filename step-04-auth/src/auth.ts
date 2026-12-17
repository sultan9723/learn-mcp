import { betterAuth } from "better-auth";
import { organization, jwt } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { createPersonalCompany, getPersonalOrgId, getRole } from "./members";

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
    // How people prove who they are on our /sign-in page. Email and password
    // for now; the optional SSO plugin (README step 9) can sit beside it.
    emailAndPassword: { enabled: true },
    databaseHooks: {
      user: {
        create: {
          // Every user belongs to a company. A brand-new user gets a
          // personal one, with them as admin. Plain D1 rather than the
          // hook's context, whose type allows null, and as one batch so
          // the company and the membership are written together. If it
          // throws, the user exists without a company, and getting an org
          // for the token (consentReferenceId below) then fails closed.
          after: async (user) => {
            await createPersonalCompany(env.DATABASE, user);
          },
        },
      },
    },
    plugins: [
      // Every user belongs to a company (a tenant) with a role. It doesn't
      // create one on sign-up by itself: databaseHooks above does that.
      organization(),
      // mcp() is itself the OAuth 2.1 provider (built on oauthProvider()) —
      // do not also register oauthProvider() separately.
      mcp({
        // The canonical MCP resource URL (RFC 8707/9728): issued tokens are
        // audience-bound to it. Must match the deployed /mcp endpoint.
        resource: `${env.BETTER_AUTH_URL}/mcp`,
        // Our own pages, served by src/index.ts (HTML in src/pages.ts).
        // Authorize redirects here with a signed query that the pages post
        // back as oauth_query.
        loginPage: "/sign-in",
        consentPage: "/consent",
        // cimd() (Client ID Metadata Documents) is parked: its one shipped
        // fetch implementation (@better-auth/cimd/node) depends on Node's
        // getaddrinfo DNS API for connection pinning, which Cloudflare
        // Workers' fetch() has no equivalent for. Until that's resolved,
        // Dynamic Client Registration is the fallback the MCP spec still
        // allows, so it's turned on here instead.
        //
        // allowDynamicClientRegistration only opens POST /oauth2/register to
        // a signed-in user or a holder of an initial access token. Claude and
        // ChatGPT register with neither, so they also need
        // allowUnauthenticatedClientRegistration.
        //
        // Tradeoff, for NOTES.md: the second flag makes registration open
        // and unreviewed. Any app can register under any name and redirect
        // URI with no approval step. It doesn't weaken sign-in or consent,
        // but the client name on the consent page is unverified, which is
        // why /consent also shows the redirect URI. CIMD would close the
        // gap by making the client prove its identity with a document it
        // publishes on its own domain.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        // Which company this connection is for. Picked once, at consent,
        // and stored with the consent as its reference. The session's active
        // company if the user is (still) a member of it, else their personal
        // one. No company means no token: throwing fails the flow closed.
        postLogin: {
          // Required by the type but never visited: shouldRedirect is always
          // false because there's no company picker yet.
          page: "/sign-in",
          shouldRedirect: () => false,
          consentReferenceId: async ({ user, session }) => {
            const active = (session as { activeOrganizationId?: string | null }).activeOrganizationId;
            if (active && (await getRole(env.DATABASE, { userId: user.id, orgId: active }))) return active;
            const personal = await getPersonalOrgId(env.DATABASE, user.id);
            if (!personal) throw new Error(`user ${user.id} has no company; refusing to issue a token`);
            return personal;
          },
        },
        // Puts that company in the signed access token as org_id. The role is
        // deliberately NOT a claim: it would stay stale until the token
        // expires, so /mcp reads it from the member table on every request.
        customAccessTokenClaims: ({ referenceId }) => (referenceId ? { org_id: referenceId } : {}),
      }),
      // Signs the access tokens MCP clients send on every request.
      jwt(),
    ],
  });
}

// Thrown when the Worker is missing its auth settings, so the entry point can
// answer with a clear 500 instead of running with an undefined secret.
export class AuthConfigError extends Error {}

// BETTER_AUTH_SECRET and BETTER_AUTH_URL come from .dev.vars locally and from
// a Worker secret and var in production. They're checked here at runtime
// rather than trusted from generated types, because the types only know
// about them when a .dev.vars file happens to exist.
function readAuthSettings(env: Cloudflare.Env): Pick<AuthEnv, "BETTER_AUTH_SECRET" | "BETTER_AUTH_URL"> {
  const vars = env as unknown as Record<string, unknown>;
  const secret = vars.BETTER_AUTH_SECRET;
  const url = vars.BETTER_AUTH_URL;
  if (typeof secret !== "string" || secret.length < 32) {
    throw new AuthConfigError("BETTER_AUTH_SECRET is missing or shorter than 32 characters.");
  }
  if (typeof url !== "string" || !URL.canParse(url)) {
    throw new AuthConfigError("BETTER_AUTH_URL is missing or not a URL (e.g. http://localhost:8787).");
  }
  return { BETTER_AUTH_SECRET: secret, BETTER_AUTH_URL: url.replace(/\/$/, "") };
}

// A fresh Better Auth instance for THIS request. Deliberately not cached.
//
// Better Auth starts up asynchronously: betterAuth() creates a promise
// (auth.$context) that every later call awaits. A Worker may only settle a
// promise in the request that created it, so an instance cached in a module
// variable and built by request 1 breaks request 2 whenever request 1 ended
// before that promise settled ("This promise was created by a request that has
// since ended", surfacing as a 500 on /token and /mcp). Only plain values may
// live across requests; the settings are re-read here, which is cheap.
export function authFromEnv(env: Cloudflare.Env): ReturnType<typeof buildAuth> {
  return buildAuth({ ...readAuthSettings(env), DATABASE: env.DATABASE });
}
