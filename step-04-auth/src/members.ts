// Companies, memberships and roles, read straight from the Better Auth tables
// in D1 (see migrations/0001). Plain SQL on purpose: these run on every MCP
// request, outside any Better Auth endpoint, so there's no auth context to
// borrow an adapter from.

export type Role = "admin" | "member";

/** Who is calling: from the verified access token (sub, org_id), never from a tool argument. */
export interface Caller {
  userId: string;
  orgId: string;
}

export interface MemberSummary {
  name: string;
  email: string;
  role: string;
}

export type ListMembersResult =
  | { ok: true; members: MemberSummary[] }
  | { ok: false; error: string };

/**
 * The caller's current role in the company, or null if they aren't a member
 * of it (any more). Read on every request, so a demotion or removal takes
 * effect at once instead of when the token expires.
 */
export async function getRole(db: D1Database, caller: Caller): Promise<Role | null> {
  const row = await db
    .prepare(`SELECT role FROM member WHERE userId = ? AND organizationId = ?`)
    .bind(caller.userId, caller.orgId)
    .first<{ role: string }>();
  if (!row) return null;
  // Anything we don't recognise is treated as the least-privileged role.
  return row.role === "admin" ? "admin" : "member";
}

/** The company created for this user on sign-up, if it exists. */
export async function getPersonalOrgId(db: D1Database, userId: string): Promise<string | null> {
  const row = await db
    .prepare(
      `SELECT o.id AS id FROM organization o
         JOIN member m ON m.organizationId = o.id
        WHERE o.slug = ? AND m.userId = ?`,
    )
    .bind(`personal-${userId}`, userId)
    .first<{ id: string }>();
  return row?.id ?? null;
}

/**
 * Creates a personal company for a new user, with them as its admin. Both
 * rows go in one D1 batch, which runs as a single transaction, so a user
 * never ends up with a company they aren't a member of.
 */
export async function createPersonalCompany(
  db: D1Database,
  user: { id: string; name: string },
): Promise<string> {
  const orgId = crypto.randomUUID();
  const now = new Date().toISOString(); // same format Better Auth writes
  await db.batch([
    db
      .prepare(`INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`)
      .bind(orgId, `${user.name}'s company`, `personal-${user.id}`, now),
    db
      .prepare(`INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'admin', ?)`)
      .bind(crypto.randomUUID(), orgId, user.id, now),
  ]);
  return orgId;
}

/**
 * The logic behind the admin-only list_company_members tool. The role check
 * happens here, on the server, on every call: hiding the tool from members
 * wouldn't stop a direct call by name.
 */
export async function listCompanyMembers(db: D1Database, caller: Caller): Promise<ListMembersResult> {
  const role = await getRole(db, caller);
  if (role !== "admin") {
    return {
      ok: false,
      error:
        "403 Forbidden: only a company admin can list the company's members. " +
        "Ask an admin of your company if you need this list.",
    };
  }
  const { results } = await db
    .prepare(
      `SELECT u.name AS name, u.email AS email, m.role AS role
         FROM member m JOIN "user" u ON u.id = m.userId
        WHERE m.organizationId = ?
        ORDER BY u.name, u.email`,
    )
    .bind(caller.orgId)
    .all<MemberSummary>();
  return { ok: true, members: results.map(({ name, email, role }) => ({ name, email, role })) };
}
