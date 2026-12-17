import { beforeEach, describe, expect, it } from "vitest";
import { listCompanyMembers } from "../src/members";
import { freshDatabase } from "./helpers/d1";

// Written BEFORE the code (step 4 plan, 2026-12-17).
//
// listCompanyMembers is the logic behind the admin-only list_company_members
// tool. The caller's user id and company id come from the verified access
// token (sub and org_id), never from a tool argument; the role is read from
// the member table on every call, never from the token.
//
// Rows are inserted with plain SQL, not through Better Auth, so these tests
// don't depend on the sign-up hook (auth-flows.test.ts covers that).

let db: D1Database;

async function insertUser(id: string, name: string) {
  await db
    .prepare(
      `INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
       VALUES (?, ?, ?, 0, datetime('now'), datetime('now'))`,
    )
    .bind(id, name, `${id}@example.com`)
    .run();
}

async function insertOrg(id: string) {
  await db
    .prepare(`INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, datetime('now'))`)
    .bind(id, `Company ${id}`, `company-${id}`)
    .run();
}

async function insertMember(userId: string, orgId: string, role: "admin" | "member") {
  await db
    .prepare(`INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, datetime('now'))`)
    .bind(`m-${userId}-${orgId}`, orgId, userId, role)
    .run();
}

beforeEach(async () => {
  db = await freshDatabase();
  // Company A: alice (admin), bob (member). Company C: carol (admin).
  await insertUser("alice", "Alice");
  await insertUser("bob", "Bob");
  await insertUser("carol", "Carol");
  await insertOrg("A");
  await insertOrg("C");
  await insertMember("alice", "A", "admin");
  await insertMember("bob", "A", "member");
  await insertMember("carol", "C", "admin");
});

describe("listCompanyMembers", () => {
  it("lets an admin see everyone in their own company, and no one else", async () => {
    const result = await listCompanyMembers(db, { userId: "alice", orgId: "A" });
    expect(result).toEqual({
      ok: true,
      members: [
        { name: "Alice", email: "alice@example.com", role: "admin" },
        { name: "Bob", email: "bob@example.com", role: "member" },
      ],
    });
  });

  it("refuses a member with a clear 403-style error and no data", async () => {
    const result = await listCompanyMembers(db, { userId: "bob", orgId: "A" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/403|forbidden|admin/i);
    expect(JSON.stringify(result)).not.toContain("alice@example.com");
  });

  it("refuses a caller who is admin somewhere else but not a member of this company", async () => {
    // carol is admin of C; a token pairing her with A must not work
    const result = await listCompanyMembers(db, { userId: "carol", orgId: "A" });
    expect(result.ok).toBe(false);
  });

  it("reads the role fresh on every call, so a demotion takes effect at once", async () => {
    expect((await listCompanyMembers(db, { userId: "alice", orgId: "A" })).ok).toBe(true);
    await db.prepare(`UPDATE member SET role = 'member' WHERE userId = 'alice'`).run();
    expect((await listCompanyMembers(db, { userId: "alice", orgId: "A" })).ok).toBe(false);
  });

  it("returns only name, email and role for each member", async () => {
    const result = await listCompanyMembers(db, { userId: "carol", orgId: "C" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    for (const m of result.members) {
      expect(Object.keys(m).sort()).toEqual(["email", "name", "role"]);
    }
  });
});
