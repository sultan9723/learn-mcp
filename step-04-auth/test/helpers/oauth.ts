import { expect } from "vitest";
import type { createHandler } from "../../src/index";
import { BASE_URL } from "./d1";

// Gets a real access token for a user the way an MCP client does: through
// /api/auth/oauth2/authorize, our consent step and the token endpoint. No
// hand-made JWTs, so these tokens are exactly what /mcp sees in production.
// test/auth-flows.test.ts walks the same flow step by step with assertions;
// this is the short version for tests that just need to be signed in.

type Handler = ReturnType<typeof createHandler>;

export const PASSWORD = "correct-horse-battery-staple";
export const MCP_RESOURCE = `${BASE_URL}/mcp`;
const REDIRECT_URI = "https://client.example.com/oauth/callback";

function base64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function json<T>(res: Response, label: string): Promise<T> {
  const text = await res.text();
  expect(res.status, `${label}: ${text}`).toBeLessThan(300);
  return JSON.parse(text) as T;
}

/** Registers one public client, as Claude or ChatGPT would. */
export async function registerClient(handler: Handler): Promise<string> {
  const res = await handler.fetch(
    new Request(`${BASE_URL}/api/auth/oauth2/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "Test MCP Client",
        redirect_uris: [REDIRECT_URI],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      }),
    }),
  );
  return (await json<{ client_id: string }>(res, "register")).client_id;
}

/**
 * Signs in, optionally picks a company (the session's active organization,
 * which consent then binds into the token as org_id), approves consent and
 * exchanges the code. Returns the access token.
 */
export async function connectAs(
  handler: Handler,
  clientId: string,
  email: string,
  orgId?: string,
): Promise<string> {
  const browser = { origin: BASE_URL, "content-type": "application/json", accept: "application/json" };

  const signIn = await handler.fetch(
    new Request(`${BASE_URL}/api/auth/sign-in/email`, {
      method: "POST",
      headers: browser,
      body: JSON.stringify({ email, password: PASSWORD }),
    }),
  );
  await json(signIn, "sign-in");
  const cookie = signIn.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .find((c) => c?.includes("session_token"));
  if (!cookie) throw new Error("sign-in set no session cookie");

  if (orgId) {
    await json(
      await handler.fetch(
        new Request(`${BASE_URL}/api/auth/organization/set-active`, {
          method: "POST",
          headers: { ...browser, cookie },
          body: JSON.stringify({ organizationId: orgId }),
        }),
      ),
      "set-active",
    );
  }

  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
  );
  const authorize = new URL(`${BASE_URL}/api/auth/oauth2/authorize`);
  for (const [k, v] of Object.entries({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    scope: "openid profile email",
    state: "s",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: MCP_RESOURCE,
  })) authorize.searchParams.set(k, v);
  // Already signed in, so authorize goes straight to the consent page.
  const toConsent = await handler.fetch(new Request(authorize, { headers: { cookie }, redirect: "manual" }));
  const consentQuery = new URL(toConsent.headers.get("location") ?? "", BASE_URL).search.slice(1);

  const consent = await handler.fetch(
    new Request(`${BASE_URL}/api/auth/oauth2/consent`, {
      method: "POST",
      headers: { ...browser, cookie },
      body: JSON.stringify({ accept: true, oauth_query: consentQuery }),
    }),
  );
  const code = new URL((await json<{ url: string }>(consent, "consent")).url).searchParams.get("code");
  if (!code) throw new Error("consent returned no code");

  const token = await handler.fetch(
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
  return (await json<{ access_token: string }>(token, "token")).access_token;
}

/** Headers for an MCP call to /mcp with a bearer token. */
export function mcpHeaders(accessToken: string): Record<string, string> {
  return {
    host: new URL(BASE_URL).host, // the MCP SDK checks Host on localhost
    authorization: `Bearer ${accessToken}`,
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
}
