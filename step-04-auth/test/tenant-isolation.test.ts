import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHandler } from "../src/index";
import { createTestAuth } from "./helpers/auth";

// Tenant isolation: a user's notes must be invisible and unreachable to any
// other user, whether that user is in a different company or the same one
// (notes-store.ts keys by org AND user, per the README: "each user sees
// only their own notes").
//
// Test setup goes through Better Auth's own documented server-side surfaces,
// not hand-built tokens:
//   - the testUtils() plugin for createUser/saveUser, createOrganization/
//     saveOrganization, addMember and getAuthHeaders, all with no HTTP round
//     trip: https://better-auth.com/docs/plugins/test-utils
//   - the server-side API for auth.api.setActiveOrganization, so each
//     session's activeOrganizationId matches the org we just put the user
//     in: https://better-auth.com/docs/concepts/api
//   - the organization plugin's server API for the method names and
//     parameters above: https://better-auth.com/docs/plugins/organization
//
// This file builds its own auth instance (test/helpers/auth.ts) and passes
// it straight to createHandler — it never touches src/index.ts's own
// (currently nonexistent) default export, so there's no cross-isolate
// timing to reason about: the same `auth` object the test calls through
// testUtils() is the exact object createHandler's fetch() validates
// sessions against.

const auth = createTestAuth();
const handler = createHandler(auth);
let test: NonNullable<Awaited<typeof auth.$context>["test"]>;

// Org 1 has two users (for same-company isolation), org 2 has one.
let org1Id: string;
let org2Id: string;
let userA1: { id: string };
let userA2: { id: string };
let userB: { id: string };
let headersA1: Headers;
let headersA2: Headers;
let headersB: Headers;

async function rpc(method: string, params: unknown, headers: Headers) {
  const response = await handler.fetch(
    new Request("http://example.com/mcp", {
      method: "POST",
      headers: {
        ...Object.fromEntries(headers),
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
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

async function callToolAs(headers: Headers, name: string, args: Record<string, unknown>) {
  const message = await rpc("tools/call", { name, arguments: args }, headers);
  return message.result;
}

beforeAll(async () => {
  const ctx = await auth.$context;
  if (!ctx.test) throw new Error("testUtils() plugin not loaded");
  test = ctx.test;
  // TestHelpers types these as optional because testUtils() doesn't know
  // statically that organization() is also loaded — it is, per createTestAuth.
  const createOrganization = test.createOrganization!;
  const saveOrganization = test.saveOrganization!;
  const addMember = test.addMember!;

  const org1 = createOrganization({ name: "Org One", slug: "org-one" });
  await saveOrganization(org1);
  org1Id = org1.id as string;

  const org2 = createOrganization({ name: "Org Two", slug: "org-two" });
  await saveOrganization(org2);
  org2Id = org2.id as string;

  const a1 = test.createUser({ email: "a1@org-one.test" });
  await test.saveUser(a1);
  userA1 = a1;
  await addMember({ organizationId: org1Id, userId: a1.id, role: "member" });

  const a2 = test.createUser({ email: "a2@org-one.test" });
  await test.saveUser(a2);
  userA2 = a2;
  await addMember({ organizationId: org1Id, userId: a2.id, role: "member" });

  const b = test.createUser({ email: "b@org-two.test" });
  await test.saveUser(b);
  userB = b;
  await addMember({ organizationId: org2Id, userId: b.id, role: "member" });

  headersA1 = await test.getAuthHeaders({ userId: userA1.id });
  await auth.api.setActiveOrganization({
    body: { organizationId: org1Id },
    headers: headersA1,
  });

  headersA2 = await test.getAuthHeaders({ userId: userA2.id });
  await auth.api.setActiveOrganization({
    body: { organizationId: org1Id },
    headers: headersA2,
  });

  headersB = await test.getAuthHeaders({ userId: userB.id });
  await auth.api.setActiveOrganization({
    body: { organizationId: org2Id },
    headers: headersB,
  });
});

afterAll(async () => {
  await test.deleteUser(userA1.id);
  await test.deleteUser(userA2.id);
  await test.deleteUser(userB.id);
  await test.deleteOrganization!(org1Id);
  await test.deleteOrganization!(org2Id);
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
