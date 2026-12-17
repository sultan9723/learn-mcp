import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { createHandler } from "../src/index";
import { BASE_URL, buildTestAuth, freshDatabase } from "./helpers/d1";
import { PASSWORD, connectAs, mcpHeaders, registerClient } from "./helpers/oauth";

// Tenant isolation: a user's notes must be invisible and unreachable to any
// other user, whether that user is in a different company or the same one
// (notes-store.ts keys by org AND user, per the README: "each user sees
// only their own notes").
//
// Every caller here holds a real OAuth access token from the real flow
// (test/helpers/oauth.ts): the company they act in is the org_id signed into
// that token, and their role is read from D1 on each request. The real
// src/auth.ts config runs against a local D1 with the real migration.

let handler: ReturnType<typeof createHandler>;

// Org 1 = A1's personal company, which A2 also joins as a member.
// Org 2 = B's personal company.
let org1Id: string;
let headersA1: Record<string, string>;
let headersA2: Record<string, string>;
let headersB: Record<string, string>;

async function personalOrgOf(userId: string): Promise<string> {
  const row = await env.DATABASE.prepare(`SELECT organizationId FROM member WHERE userId = ?`)
    .bind(userId)
    .first<{ organizationId: string }>();
  return row!.organizationId;
}

async function rpc(method: string, params: unknown, headers: Record<string, string>) {
  const response = await handler.fetch(
    new Request(`${BASE_URL}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: Math.floor(Math.random() * 1e9),
        method,
        params,
      }),
    }),
  );
  const text = await response.text();
  const dataLine = text.split("\n").find((l) => l.startsWith("data:"));
  return JSON.parse(dataLine ? dataLine.slice(5) : text);
}

async function callToolAs(headers: Record<string, string>, name: string, args: Record<string, unknown>) {
  const message = await rpc("tools/call", { name, arguments: args }, headers);
  return message.result;
}

beforeAll(async () => {
  await freshDatabase();
  const auth = buildTestAuth();
  handler = createHandler(() => auth);

  const signUp = (email: string, name: string) =>
    auth.api.signUpEmail({ body: { email, password: PASSWORD, name } }).then((r) => r.user);
  const a1 = await signUp("a1@org-one.test", "A1");
  const a2 = await signUp("a2@org-one.test", "A2");
  const b = await signUp("b@org-two.test", "B");

  org1Id = await personalOrgOf(a1.id);
  // A2 joins A1's company as a plain member (server-side API, no session).
  await auth.api.addMember({ body: { userId: a2.id, organizationId: org1Id, role: "member" } });

  const clientId = await registerClient(handler);
  headersA1 = mcpHeaders(await connectAs(handler, clientId, "a1@org-one.test"));
  // A2 picks org 1 (not their own personal company) before connecting.
  headersA2 = mcpHeaders(await connectAs(handler, clientId, "a2@org-one.test", org1Id));
  headersB = mcpHeaders(await connectAs(handler, clientId, "b@org-two.test"));
});

describe("cross-company isolation (org 1 vs org 2)", () => {
  it("A1 cannot get_note on B's note id", async () => {
    const created = await callToolAs(headersB, "create_note", {
      title: "B's note",
      body: "secret",
    });
    const id = created.structuredContent.note.id;

    const asA1 = await callToolAs(headersA1, "get_note", { id });
    console.log("get_note as A1, B's note id:", JSON.stringify(asA1, null, 2));
    expect(asA1.isError).toBe(true);

    const asB = await callToolAs(headersB, "get_note", { id });
    expect(asB.isError).toBeFalsy();
  });

  it("A1's list_notes never includes B's notes, across every page", async () => {
    await callToolAs(headersB, "create_note", { title: "B only", body: "x" });

    let cursor: string | undefined;
    const seenTitles: string[] = [];
    do {
      const page = await callToolAs(headersA1, "list_notes", { limit: 50, cursor });
      seenTitles.push(...page.structuredContent.notes.map((n: { title: string }) => n.title));
      cursor = page.structuredContent.nextCursor ?? undefined;
    } while (cursor);

    expect(seenTitles).not.toContain("B only");
  });

  it("A1's delete_note on B's note id fails, and B's note is untouched", async () => {
    const created = await callToolAs(headersB, "create_note", { title: "Keep me", body: "x" });
    const id = created.structuredContent.note.id;

    const deleted = await callToolAs(headersA1, "delete_note", { id });
    console.log("delete_note as A1, B's note id:", JSON.stringify(deleted, null, 2));
    expect(deleted.isError).toBe(true);

    const stillThere = await callToolAs(headersB, "get_note", { id });
    expect(stillThere.isError).toBeFalsy();
    expect(stillThere.structuredContent.note.title).toBe("Keep me");
  });
});

describe("same-company isolation (A1 vs A2, both in org 1)", () => {
  it("A1 cannot get_note on A2's note id", async () => {
    const created = await callToolAs(headersA2, "create_note", {
      title: "A2's note",
      body: "secret",
    });
    const id = created.structuredContent.note.id;

    const asA1 = await callToolAs(headersA1, "get_note", { id });
    console.log("get_note as A1, A2's note id:", JSON.stringify(asA1, null, 2));
    expect(asA1.isError).toBe(true);
  });

  it("A1's list_notes never includes A2's notes", async () => {
    await callToolAs(headersA2, "create_note", { title: "A2 only", body: "x" });

    const page = await callToolAs(headersA1, "list_notes", { limit: 50 });
    const titles = page.structuredContent.notes.map((n: { title: string }) => n.title);
    expect(titles).not.toContain("A2 only");
  });

  it("A1's delete_note on A2's note id fails, and A2's note is untouched", async () => {
    const created = await callToolAs(headersA2, "create_note", {
      title: "A2 keeps this",
      body: "x",
    });
    const id = created.structuredContent.note.id;

    const deleted = await callToolAs(headersA1, "delete_note", { id });
    console.log("delete_note as A1, A2's note id:", JSON.stringify(deleted, null, 2));
    expect(deleted.isError).toBe(true);

    const stillThere = await callToolAs(headersA2, "get_note", { id });
    expect(stillThere.isError).toBeFalsy();
  });
});

describe("regression: each user's own CRUD still works under the new key shape", () => {
  it("A1 can create, get, list and delete A1's own note", async () => {
    const created = await callToolAs(headersA1, "create_note", { title: "A1 own", body: "mine" });
    const id = created.structuredContent.note.id;

    const got = await callToolAs(headersA1, "get_note", { id });
    expect(got.structuredContent.note.body).toBe("mine");

    const listed = await callToolAs(headersA1, "list_notes", { limit: 50 });
    expect(listed.structuredContent.notes.map((n: { id: string }) => n.id)).toContain(id);

    const deleted = await callToolAs(headersA1, "delete_note", { id });
    expect(deleted.structuredContent.deletedId).toBe(id);
  });
});

describe("admin-only list_company_members", () => {
  it("a member calling it directly by name gets a 403-style error and no member data", async () => {
    const asA2 = await callToolAs(headersA2, "list_company_members", {});
    expect(asA2.isError).toBe(true);
    expect(asA2.content[0].text).toMatch(/403/);
    expect(JSON.stringify(asA2)).not.toContain("a1@org-one.test");
  });

  it("an admin sees their own company's members, and only those", async () => {
    const asA1 = await callToolAs(headersA1, "list_company_members", {});
    expect(asA1.isError).toBeFalsy();
    const emails = asA1.structuredContent.members.map((m: { email: string }) => m.email).sort();
    expect(emails).toEqual(["a1@org-one.test", "a2@org-one.test"]);
  });

  it("a removed member's token stops working at once, before it expires", async () => {
    await env.DATABASE.prepare(`DELETE FROM member WHERE organizationId = ? AND userId <> (
      SELECT userId FROM member WHERE organizationId = ? AND role = 'admin')`)
      .bind(org1Id, org1Id)
      .run();
    const res = await handler.fetch(
      new Request(`${BASE_URL}/mcp`, {
        method: "POST",
        headers: headersA2,
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      }),
    );
    expect(res.status).toBe(403);
  });
});
