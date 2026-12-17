// Run with: npm run test:smoke
//
// Regression test for the 500 seen under `cf dev`:
//   "This promise was created by a request that has since ended"
//   (handle_cross_request_promise_resolution, from better-auth's auth/base.mjs)
//
// Why this is not a vitest test: the vitest pool runs a whole test file inside
// ONE request context, so a promise made by an earlier "request" is never
// orphaned and the problem can't show. (A vitest version of this test passed
// even before the fix.) This starts the real Worker in the real local runtime, bundled the way
// `cf dev` bundles it, and makes genuinely separate HTTP requests.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { unstable_dev } from "wrangler";

const DATABASE_ID = "60931360-886d-4fb0-aca2-ebb0d459bfdd"; // local simulation only
const REDIRECT_URI = "https://client.example.com/oauth/callback";
// RFC 7636 appendix B example pair: fine for a local test, never for real use.
const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
const PASSWORD = "correct-horse-battery-staple";

let worker;
let stateDir;
let base;

before(async () => {
  stateDir = mkdtempSync(join(tmpdir(), "smoke-state-"));
  execFileSync(
    "npx",
    ["wrangler", "d1", "migrations", "apply", "DATABASE", "--local", "--persist-to", stateDir],
    { stdio: "pipe", shell: process.platform === "win32" },
  );
  worker = await unstable_dev("src/index.ts", {
    config: "wrangler.jsonc",
    local: true,
    persist: true,
    persistTo: stateDir,
    // Test-only settings, the same two names .dev.vars holds.
    vars: {
      BETTER_AUTH_SECRET: "smoke-test-secret-at-least-32-characters",
      BETTER_AUTH_URL: "http://localhost:8787",
    },
    experimental: { disableExperimentalWarning: true, disableDevRegistry: true },
  });
  base = `http://${worker.address}:${worker.port}`;
});

after(async () => {
  await worker?.stop();
  if (stateDir) rmSync(stateDir, { recursive: true, force: true });
});

const url = (path) => `http://localhost:8787${path}`; // the issuer/resource URL tokens are bound to

// Sent to the dev server on its real port, but with the Host/Origin the
// settings say, as a browser pointed at BETTER_AUTH_URL would.
const send = (path, init = {}) =>
  fetch(`${base}${path}`, {
    ...init,
    headers: { host: "localhost:8787", ...(init.headers ?? {}) },
    redirect: "manual",
  });

test("a first request that never waits for auth must not break later requests", async () => {
  // Request 1 builds and caches the auth instance, then ends at once (a 404
  // never needs it). Better Auth's async start-up promise belongs to that
  // request and may still be pending. Every later request awaits it.
  assert.equal((await send("/nothing-here")).status, 404);

  const meta = await send("/.well-known/oauth-authorization-server/api/auth");
  assert.equal(meta.status, 200, await meta.clone().text());

  const registered = await send("/api/auth/oauth2/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Smoke client",
      redirect_uris: [REDIRECT_URI],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }),
  });
  assert.equal(registered.status, 201, await registered.clone().text());
  const { client_id: clientId } = await registered.json();

  const authorize = new URL(url("/api/auth/oauth2/authorize"));
  for (const [k, v] of Object.entries({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    scope: "openid profile email offline_access",
    state: "s",
    code_challenge: CHALLENGE,
    code_challenge_method: "S256",
    resource: url("/mcp"),
  })) authorize.searchParams.set(k, v);
  const toLogin = await send(authorize.pathname + authorize.search);
  // A browser navigation gets a 302 with Location; a fetch() (as here, it
  // sends sec-fetch-mode: cors) gets the same target as JSON { url }.
  const loginUrl = toLogin.headers.get("location") ?? (await toLogin.json()).url;
  assert.match(new URL(loginUrl, url("/")).pathname, /^\/sign-in$/, `expected /sign-in, got ${loginUrl}`);
  const signedQuery = new URL(loginUrl, url("/")).search.slice(1);

  const browser = { origin: "http://localhost:8787", "content-type": "application/json", accept: "application/json" };
  const signUp = await send("/api/auth/sign-up/email", {
    method: "POST",
    headers: browser,
    body: JSON.stringify({ name: "Smoke", email: "smoke@example.com", password: PASSWORD, oauth_query: signedQuery }),
  });
  assert.equal(signUp.status, 200, await signUp.clone().text());
  const cookie = signUp.headers.getSetCookie().map((c) => c.split(";")[0]).find((c) => c.includes("session_token"));
  const consentQuery = new URL((await signUp.json()).url, url("/")).search.slice(1);

  const consent = await send("/api/auth/oauth2/consent", {
    method: "POST",
    headers: { ...browser, cookie },
    body: JSON.stringify({ accept: true, oauth_query: consentQuery }),
  });
  assert.equal(consent.status, 200, await consent.clone().text());
  const code = new URL((await consent.json()).url).searchParams.get("code");

  // The two endpoints that returned 500.
  const token = await send("/api/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT_URI,
      client_id: clientId,
      code_verifier: VERIFIER,
      resource: url("/mcp"),
    }),
  });
  assert.equal(token.status, 200, await token.clone().text());
  const { access_token: accessToken, refresh_token: refreshToken } = await token.json();

  const mcp = (method, params = {}) =>
    send("/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
  const list = await mcp("tools/list");
  assert.equal(list.status, 200, await list.clone().text());
  const members = await mcp("tools/call", { name: "list_company_members", arguments: {} });
  assert.equal(members.status, 200, await members.clone().text());
  assert.match(await members.text(), /smoke@example\.com/);

  const refreshed = await send("/api/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: clientId,
      resource: url("/mcp"),
    }),
  });
  assert.equal(refreshed.status, 200, await refreshed.clone().text());
});
