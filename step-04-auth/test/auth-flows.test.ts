import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { createHandler } from "../src/index";
import { BASE_URL, buildTestAuth, freshDatabase } from "./helpers/d1";

// Written BEFORE the code (step 4 plan, 2026-12-17). Every test here runs the
// real src/auth.ts config against a real local D1 database with the real
// migration applied, so it checks what will actually be deployed.

const MCP_RESOURCE = `${BASE_URL}/mcp`;
// https: Better Auth rejects http redirect URIs for web clients unless the
// host is a loopback IP. Claude and ChatGPT use https callbacks too.
const REDIRECT_URI = "https://client.example.com/oauth/callback";
const CLIENT_NAME = "Test MCP Client";
const PASSWORD = "correct-horse-battery-staple";

let auth: ReturnType<typeof buildTestAuth>;
let handler: ReturnType<typeof createHandler>;

beforeEach(async () => {
  await freshDatabase();
  auth = buildTestAuth();
  handler = createHandler(() => auth);
});

// --- helpers --------------------------------------------------------------

// Browser POSTs (sign-in, consent) carry an Origin header, as a real browser
// does: Better Auth rejects cookie-capable POSTs without one (CSRF check).

function base64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function pkcePair() {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: base64url(new Uint8Array(digest)) };
}

function decodeJwtPayload(jwt: string): Record<string, unknown> {
  const part = jwt.split(".")[1];
  if (!part) throw new Error(`not a JWT: ${jwt.slice(0, 20)}...`);
  const padded = part.replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(atob(padded + "=".repeat((4 - (padded.length % 4)) % 4)));
}

function sessionCookieFrom(res: Response): string {
  const cookies = res.headers.getSetCookie().map((c) => c.split(";")[0]);
  const session = cookies.find((c) => c?.includes("session_token"));
  if (!session) throw new Error(`no session cookie in: ${cookies.join(", ")}`);
  return session;
}

/** Reads the hidden oauth_query input back out of a rendered HTML page. */
function hiddenOAuthQuery(html: string): string | undefined {
  const match = html.match(/name="oauth_query"\s+value="([^"]*)"/);
  return match?.[1]?.replace(/&amp;/g, "&");
}

// Open registration, exactly as Claude or ChatGPT does it: no session, no
// initial access token, a public client using PKCE.
async function registerPublicClient(): Promise<string> {
  const res = await handler.fetch(
    new Request(`${BASE_URL}/api/auth/oauth2/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: CLIENT_NAME,
        redirect_uris: [REDIRECT_URI],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      }),
    }),
  );
  expect(res.status, await res.clone().text()).toBeLessThan(300);
  const body = (await res.json()) as { client_id: string };
  return body.client_id;
}

async function signUp(email: string, name: string) {
  const { user } = await auth.api.signUpEmail({ body: { email, password: PASSWORD, name } });
  return user;
}

// --- 1. client registration ----------------------------------------------

describe("client registration (allowDynamicClientRegistration + allowUnauthenticatedClientRegistration)", () => {
  it("lets an unauthenticated public client register through the Worker", async () => {
    const clientId = await registerPublicClient();
    expect(clientId).toMatch(/\S+/);
  });

  it("advertises the registration endpoint in authorization-server metadata", async () => {
    const res = await handler.fetch(
      new Request(`${BASE_URL}/.well-known/oauth-authorization-server`),
    );
    expect(res.status).toBe(200);
    const meta = (await res.json()) as { registration_endpoint?: string };
    expect(meta.registration_endpoint).toBe(`${BASE_URL}/api/auth/oauth2/register`);
  });
});

// --- 2. personal company on sign-up ---------------------------------------

describe("personal company on sign-up (databaseHooks.user.create.after)", () => {
  it("creates exactly one company per new user, with that user as admin", async () => {
    const alice = await signUp("alice@example.com", "Alice");
    const { results } = await env.DATABASE.prepare(
      `SELECT o.slug AS slug, m.role AS role
         FROM member m JOIN organization o ON o.id = m.organizationId
        WHERE m.userId = ?`,
    )
      .bind(alice.id)
      .all();
    expect(results).toEqual([{ slug: `personal-${alice.id}`, role: "admin" }]);
  });

  it("never puts two new users in the same company", async () => {
    const alice = await signUp("alice@example.com", "Alice");
    const bob = await signUp("bob@example.com", "Bob");
    const { results } = await env.DATABASE.prepare(
      `SELECT userId, organizationId FROM member WHERE userId IN (?, ?)`,
    )
      .bind(alice.id, bob.id)
      .all<{ userId: string; organizationId: string }>();
    expect(results).toHaveLength(2);
    expect(results[0]!.organizationId).not.toBe(results[1]!.organizationId);
  });
});

// --- 3. /mcp requires a bearer token --------------------------------------

describe("/mcp without a token", () => {
  it("returns 401 with an RFC 9728 WWW-Authenticate pointing at resource metadata", async () => {
    const res = await handler.fetch(
      new Request(MCP_RESOURCE, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
    );
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate") ?? "").toContain("resource_metadata=");
  });
});

// --- 4. the full connect flow: authorize -> /sign-in -> /consent -> token --

describe("connect flow through the real login and consent routes", () => {
  it("issues an access token bound to /mcp, carrying the user and their company", async () => {
    const alice = await signUp("alice@example.com", "Alice");
    const clientId = await registerPublicClient();
    const { verifier, challenge } = await pkcePair();

    // a) authorize with no session -> redirected to OUR login page with a signed query
    const authorizeUrl = new URL(`${BASE_URL}/api/auth/oauth2/authorize`);
    for (const [k, v] of Object.entries({
      response_type: "code",
      client_id: clientId,
      redirect_uri: REDIRECT_URI,
      scope: "openid profile email offline_access",
      state: "state-123",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: MCP_RESOURCE,
    })) authorizeUrl.searchParams.set(k, v);
    const authorizeRes = await handler.fetch(new Request(authorizeUrl, { redirect: "manual" }));
    expect(authorizeRes.status).toBe(302);
    const loginLocation = new URL(authorizeRes.headers.get("location")!, BASE_URL);
    expect(loginLocation.pathname).toBe("/sign-in");
    const signedQuery = loginLocation.search.slice(1);

    // b) /sign-in is a real page that carries the signed query in its form
    const loginPage = await handler.fetch(new Request(loginLocation));
    expect(loginPage.status).toBe(200);
    expect(loginPage.headers.get("content-type") ?? "").toContain("text/html");
    expect(hiddenOAuthQuery(await loginPage.text())).toBe(signedQuery);

    // c) signing in with oauth_query resumes authorize -> consent page
    const signInRes = await handler.fetch(
      new Request(`${BASE_URL}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { origin: BASE_URL, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ email: "alice@example.com", password: PASSWORD, oauth_query: signedQuery }),
      }),
    );
    expect(signInRes.status, await signInRes.clone().text()).toBe(200);
    const cookie = sessionCookieFrom(signInRes);
    const { url: consentUrl } = (await signInRes.json()) as { url: string };
    const consentLocation = new URL(consentUrl, BASE_URL);
    expect(consentLocation.pathname).toBe("/consent");

    // d) /consent shows WHO is asking: name and redirect URI, since open
    //    registration means the name alone is unverified
    const consentPage = await handler.fetch(new Request(consentLocation, { headers: { cookie } }));
    expect(consentPage.status).toBe(200);
    const consentHtml = await consentPage.text();
    expect(consentHtml).toContain(CLIENT_NAME);
    expect(consentHtml).toContain(REDIRECT_URI);
    const consentQuery = hiddenOAuthQuery(consentHtml);
    expect(consentQuery).toBe(consentLocation.search.slice(1));

    // e) approving returns the client to its redirect_uri with a code
    const approveRes = await handler.fetch(
      new Request(`${BASE_URL}/api/auth/oauth2/consent`, {
        method: "POST",
        headers: { origin: BASE_URL, "content-type": "application/json", accept: "application/json", cookie },
        body: JSON.stringify({ accept: true, oauth_query: consentQuery }),
      }),
    );
    expect(approveRes.status, await approveRes.clone().text()).toBe(200);
    const { url: callbackUrl } = (await approveRes.json()) as { url: string };
    const callback = new URL(callbackUrl);
    expect(`${callback.origin}${callback.pathname}`).toBe(REDIRECT_URI);
    expect(callback.searchParams.get("state")).toBe("state-123");
    const code = callback.searchParams.get("code")!;

    // f) code -> tokens
    const tokenRes = await handler.fetch(
      new Request(`${BASE_URL}/api/auth/oauth2/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: REDIRECT_URI,
          client_id: clientId,
          code_verifier: verifier,
          resource: MCP_RESOURCE,
        }),
      }),
    );
    expect(tokenRes.status, await tokenRes.clone().text()).toBe(200);
    const tokens = (await tokenRes.json()) as { access_token: string; refresh_token?: string };

    const { results } = await env.DATABASE.prepare(`SELECT organizationId FROM member WHERE userId = ?`)
      .bind(alice.id)
      .all<{ organizationId: string }>();
    const aliceOrgId = results[0]!.organizationId;

    const claims = decodeJwtPayload(tokens.access_token);
    expect(claims.sub).toBe(alice.id);
    expect(claims.org_id).toBe(aliceOrgId);
    expect([claims.aud].flat()).toContain(MCP_RESOURCE);
    // the role must NOT be in the token: it goes stale until expiry
    expect(claims).not.toHaveProperty("role");

    // g) the company survives a refresh
    expect(tokens.refresh_token).toBeTruthy();
    const refreshRes = await handler.fetch(
      new Request(`${BASE_URL}/api/auth/oauth2/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: tokens.refresh_token!,
          client_id: clientId,
          resource: MCP_RESOURCE,
        }),
      }),
    );
    expect(refreshRes.status, await refreshRes.clone().text()).toBe(200);
    const refreshed = (await refreshRes.json()) as { access_token: string };
    expect(decodeJwtPayload(refreshed.access_token).org_id).toBe(aliceOrgId);

    // h) and that token actually opens /mcp
    const mcpRes = await handler.fetch(
      new Request(MCP_RESOURCE, {
        method: "POST",
        headers: {
          // Every real HTTP request has a Host header; the MCP SDK checks it
          // on localhost to block DNS rebinding, so the test sends one too.
          host: new URL(BASE_URL).host,
          authorization: `Bearer ${tokens.access_token}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } },
        }),
      }),
    );
    expect(mcpRes.status, await mcpRes.clone().text()).toBe(200);
  });

  it("denying consent sends the client back with access_denied and no code", async () => {
    await signUp("alice@example.com", "Alice");
    const clientId = await registerPublicClient();
    const { challenge } = await pkcePair();
    const authorizeUrl = new URL(`${BASE_URL}/api/auth/oauth2/authorize`);
    for (const [k, v] of Object.entries({
      response_type: "code",
      client_id: clientId,
      redirect_uri: REDIRECT_URI,
      scope: "openid profile email",
      state: "s",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: MCP_RESOURCE,
    })) authorizeUrl.searchParams.set(k, v);
    const authorizeRes = await handler.fetch(new Request(authorizeUrl, { redirect: "manual" }));
    const signedQuery = new URL(authorizeRes.headers.get("location")!, BASE_URL).search.slice(1);

    const signInRes = await handler.fetch(
      new Request(`${BASE_URL}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { origin: BASE_URL, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ email: "alice@example.com", password: PASSWORD, oauth_query: signedQuery }),
      }),
    );
    const cookie = sessionCookieFrom(signInRes);
    const consentQuery = new URL(((await signInRes.json()) as { url: string }).url, BASE_URL).search.slice(1);

    const denyRes = await handler.fetch(
      new Request(`${BASE_URL}/api/auth/oauth2/consent`, {
        method: "POST",
        headers: { origin: BASE_URL, "content-type": "application/json", accept: "application/json", cookie },
        body: JSON.stringify({ accept: false, oauth_query: consentQuery }),
      }),
    );
    const callback = new URL(((await denyRes.json()) as { url: string }).url);
    expect(callback.searchParams.get("error")).toBe("access_denied");
    expect(callback.searchParams.has("code")).toBe(false);
  });
});
