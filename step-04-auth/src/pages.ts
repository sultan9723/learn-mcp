// The two pages Better Auth's OAuth provider sends people to: /sign-in
// (loginPage) and /consent (consentPage). Plain HTML plus a little script, no
// framework. Every value is escaped before it reaches the HTML: with open client
// registration, the client name is text a stranger chose.

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const STYLE = `
  body { font-family: system-ui, sans-serif; max-width: 26rem; margin: 3rem auto; padding: 0 1rem; color: #1a1a1a; }
  h1 { font-size: 1.4rem; }
  label { display: block; margin-top: .8rem; font-size: .9rem; }
  input[type=email], input[type=password], input[type=text] { width: 100%; padding: .5rem; box-sizing: border-box; }
  button { margin-top: 1rem; padding: .55rem 1rem; margin-right: .5rem; }
  .muted { color: #555; font-size: .85rem; }
  .error { color: #b00020; min-height: 1.2rem; }
  code { word-break: break-all; }
`;

function page(title: string, body: string): Response {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body>
${body}
</body>
</html>`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      // These pages handle passwords and consent: never frame them, never cache them.
      "x-frame-options": "DENY",
      "content-security-policy": "frame-ancestors 'none'",
      "cache-control": "no-store",
    },
  });
}

// Shared client script: posts JSON to a Better Auth endpoint with the signed
// oauth_query, then follows the { url } it returns. Better Auth resumes the
// OAuth flow itself once the session cookie is set.
const POST_AND_FOLLOW = `
async function postAndFollow(path, body) {
  const err = document.getElementById("error");
  err.textContent = "";
  const res = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (res.ok && data.url) { window.location.assign(data.url); return; }
  err.textContent = data.message || data.error_description || "Something went wrong. Please try again.";
}
`;

/** loginPage: sign in or create an account, then continue the OAuth flow. */
export function signInPage(oauthQuery: string): Response {
  return page(
    "Sign in",
    `<h1>Sign in to Stockroom Notes</h1>
<p class="muted">An app is asking to connect to your notes. Sign in first.</p>
<form id="form">
  <input type="hidden" name="oauth_query" value="${escapeHtml(oauthQuery)}">
  <label>Name (only when creating an account)<input type="text" name="name" autocomplete="name"></label>
  <label>Email<input type="email" name="email" required autocomplete="email"></label>
  <label>Password<input type="password" name="password" required minlength="8" autocomplete="current-password"></label>
  <button type="submit" data-action="sign-in">Sign in</button>
  <button type="submit" data-action="sign-up">Create account</button>
  <p id="error" class="error" role="alert"></p>
</form>
<script>
${POST_AND_FOLLOW}
document.getElementById("form").addEventListener("submit", (event) => {
  event.preventDefault();
  const f = new FormData(event.target);
  const action = event.submitter && event.submitter.dataset.action;
  const body = { email: f.get("email"), password: f.get("password"), oauth_query: f.get("oauth_query") };
  if (action === "sign-up") {
    body.name = f.get("name") || String(f.get("email")).split("@")[0];
    postAndFollow("/api/auth/sign-up/email", body);
  } else {
    postAndFollow("/api/auth/sign-in/email", body);
  }
});
</script>`,
  );
}

export interface ConsentDetails {
  clientName: string;
  redirectUri: string;
  scopes: string[];
  oauthQuery: string;
}

/** consentPage: show who is asking and for what, then approve or deny. */
export function consentPage(details: ConsentDetails): Response {
  const scopeItems = details.scopes.map((s) => `<li><code>${escapeHtml(s)}</code></li>`).join("");
  return page(
    "Allow access?",
    `<h1>Allow <strong>${escapeHtml(details.clientName)}</strong> to use your notes?</h1>
<p class="muted">Any app can register itself under any name, so check where you'll be sent afterwards:</p>
<p><code>${escapeHtml(details.redirectUri)}</code></p>
<p class="muted">It is asking for:</p>
<ul>${scopeItems}</ul>
<form id="form">
  <input type="hidden" name="oauth_query" value="${escapeHtml(details.oauthQuery)}">
  <button type="submit" data-accept="true">Allow</button>
  <button type="submit" data-accept="false">Deny</button>
  <p id="error" class="error" role="alert"></p>
</form>
<script>
${POST_AND_FOLLOW}
document.getElementById("form").addEventListener("submit", (event) => {
  event.preventDefault();
  const accept = event.submitter && event.submitter.dataset.accept === "true";
  postAndFollow("/api/auth/oauth2/consent", { accept, oauth_query: new FormData(event.target).get("oauth_query") });
});
</script>`,
  );
}

export function errorPage(status: number, message: string): Response {
  const res = page("Error", `<h1>Something went wrong</h1><p>${escapeHtml(message)}</p>`);
  return new Response(res.body, { status, headers: res.headers });
}
