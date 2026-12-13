// KID-2571: server-side role storage + the per-request permission resolver.
//
// Every page/action gate reads the effective permission set through here, so
// the dynamic-roles decision lives in exactly one module:
// - accounts with no custom role (account.role_id NULL) resolve to the
//   built-in defaults (lib/permissions.ts) — behavior identical to
//   pre-KID-2571, nothing gains access it didn't have;
// - accounts with a custom role resolve to the role's stored permission set;
// - `owner` is always all-access and can never be edited down.

import { cache } from "react";
import crypto from "crypto";
import { queryAll, queryGet, queryRun } from "./db";
import { parseStoredPermissions, sanitizePermissionKeys, type PageKey } from "./permissions";

// Every role keeps the Dashboard: it is the denial landing page for a
// custom-role account, so a role without it would turn "denied" into a
// redirect loop. The builder shows the Dashboard checkbox locked on; this is
// the data-layer backstop for forged or legacy rows.
function withDashboard(permissions: PageKey[]): PageKey[] {
  return permissions.includes("dashboard") ? permissions : ["dashboard", ...permissions];
}

export type RoleRow = {
  id: string;
  institute_id: string;
  name: string;
  is_system: number;
  permissions: PageKey[];
  created_at?: string;
};

type AccountRoleRaw = {
  role_id: string | null;
  account_role: string | null;
  institute_id: string | null;
  permissions_raw: unknown;
  role_name: string | null;
  is_system: number | null;
};

// One read per request: layout, page guard and action gates share this result.
// cache() is per-request in React server components/actions — never across
// requests — so a role edit takes effect on the very next navigation.
export const effectivePermissionsForAccount = cache(async (accountId: string): Promise<{
  builtInRole: string;
  custom: Set<PageKey> | null;
  customRoleName: string | null;
}> => {
  const row = (await queryGet(
    `SELECT a.role_id, a.role AS account_role, r.name AS role_name, r.is_system, r.permissions AS permissions_raw,
            s.institute_id
     FROM account a
     LEFT JOIN staff s ON s.id = a.staff_id
     LEFT JOIN role r ON r.id = a.role_id
     WHERE a.id = ?`,
    accountId
  )) as AccountRoleRaw | undefined;
  const builtInRole = String(row?.account_role ?? "");
  // The owner is implicitly all-access — a stray role_id on an owner account
  // is ignored, never a way to edit the owner down.
  if (!row?.role_id || !row.institute_id || builtInRole === "owner") {
    return { builtInRole, custom: null, customRoleName: null };
  }
  // The role must belong to the account's own institute — a role id from
  // another daycare resolves to "no custom role" (fail closed).
  const owned = await queryGet(
    "SELECT id FROM role WHERE id = ? AND institute_id = ?",
    row.role_id,
    row.institute_id
  );
  if (!owned) return { builtInRole, custom: null, customRoleName: null };
  return {
    builtInRole,
    custom: new Set(parseStoredPermissions(row.permissions_raw)),
    customRoleName: String(row.role_name ?? ""),
  };
});

export async function customPageGranted(accountId: string, pageKey: PageKey): Promise<boolean> {
  const effective = await effectivePermissionsForAccount(accountId);
  return effective.custom?.has(pageKey) ?? false;
}

// --- role CRUD (admin-only surfaces; the callers enforce the gate) -----------

export async function listRoles(instituteId: string): Promise<RoleRow[]> {
  const rows = (await queryAll(
    "SELECT id, institute_id, name, is_system, permissions, created_at FROM role WHERE institute_id = ? ORDER BY is_system DESC, name ASC",
    instituteId
  )) as any[];
  return rows.map((r) => ({
    id: String(r.id),
    institute_id: String(r.institute_id),
    name: String(r.name ?? ""),
    is_system: Number(r.is_system ?? 0),
    permissions: parseStoredPermissions(r.permissions),
    created_at: r.created_at ? String(r.created_at) : undefined,
  }));
}

export async function countAccountsByRole(instituteId: string): Promise<Map<string, number>> {
  const rows = (await queryAll(
    `SELECT a.role_id, COUNT(*) AS n
     FROM account a
     JOIN staff s ON s.id = a.staff_id
     WHERE s.institute_id = ? AND a.role_id IS NOT NULL
     GROUP BY a.role_id`,
    instituteId
  )) as any[];
  return new Map(rows.map((r) => [String(r.role_id), Number(r.n ?? 0)]));
}

export async function createRole(instituteId: string, name: string, permissions: PageKey[]): Promise<RoleRow> {
  const id = crypto.randomUUID();
  const clean = withDashboard(sanitizePermissionKeys(permissions));
  await queryRun(
    "INSERT INTO role (id, institute_id, name, is_system, permissions) VALUES (?, ?, ?, 0, ?)",
    id,
    instituteId,
    name,
    JSON.stringify(clean)
  );
  return { id, institute_id: String(instituteId), name, is_system: 0, permissions: clean };
}

export async function updateRole(
  instituteId: string,
  roleId: string,
  name: string,
  permissions: PageKey[]
): Promise<void> {
  const clean = withDashboard(sanitizePermissionKeys(permissions));
  const existing = await queryGet(
    "SELECT is_system FROM role WHERE id = ? AND institute_id = ?",
    roleId,
    instituteId
  );
  if (!existing) throw new Error("role-not-found");
  if (Number(existing.is_system ?? 0) === 1) throw new Error("role-system-locked");
  await queryRun(
    "UPDATE role SET name = ?, permissions = ? WHERE id = ? AND institute_id = ?",
    name,
    JSON.stringify(clean),
    roleId,
    instituteId
  );
}

// Deleting a custom role detaches its members first (they fall back to their
// built-in account role), then removes the row. System roles are never
// deletable — the caller's UI hides the affordance and the store refuses.
export async function deleteRole(instituteId: string, roleId: string): Promise<void> {
  const existing = await queryGet(
    "SELECT is_system FROM role WHERE id = ? AND institute_id = ?",
    roleId,
    instituteId
  );
  if (!existing) throw new Error("role-not-found");
  if (Number(existing.is_system ?? 0) === 1) throw new Error("role-system-locked");
  await queryRun(
    `UPDATE account SET role_id = NULL
     WHERE role_id = ?
       AND id IN (SELECT a.id FROM account a JOIN staff s ON s.id = a.staff_id WHERE s.institute_id = ?)`,
    roleId,
    instituteId
  );
  await queryRun("DELETE FROM role WHERE id = ? AND institute_id = ?", roleId, instituteId);
}

// Assign (roleId) or clear (null) a custom role on the ACCOUNT linked to a
// staff record. Owner accounts are refused — the owner is implicitly
// all-access and can never be edited down. A role from another institute is
// refused (fail closed).
export async function setStaffAccountRole(
  instituteId: string,
  staffId: string,
  roleId: string | null
): Promise<"assigned" | "cleared" | "no-account" | "owner" | "unknown-role"> {
  const staff = await queryGet(
    "SELECT id, institute_id FROM staff WHERE id = ? AND institute_id = ?",
    staffId,
    instituteId
  );
  // A forged or foreign staff id is refused, never a cross-tenant write.
  if (!staff) return "no-account";
  const account = await queryGet(
    "SELECT id, role FROM account WHERE staff_id = ?",
    staffId
  );
  if (!account) return "no-account";
  if (String(account.role ?? "") === "owner") return "owner";
  if (roleId) {
    const role = await queryGet(
      "SELECT id FROM role WHERE id = ? AND institute_id = ? AND is_system = 0",
      roleId,
      instituteId
    );
    if (!role) return "unknown-role";
    await queryRun("UPDATE account SET role_id = ? WHERE id = ?", roleId, String(account.id));
    return "assigned";
  }
  await queryRun("UPDATE account SET role_id = NULL WHERE id = ?", String(account.id));
  return "cleared";
}

// The custom role currently assigned to a staff record's account, for the
// staff-record assignment UI.
export async function assignedRoleIdForStaff(staffId: string): Promise<string | null> {
  const row = await queryGet("SELECT role_id FROM account WHERE staff_id = ?", staffId);
  return row?.role_id ? String(row.role_id) : null;
}

// KID-2576: the assigned custom role (id + name) for one staff record. The
// staff profile and the staff list both show this instead of the legacy job
// title, so there is one source of truth for "what access does this person
// have?".
export async function assignedRoleForStaff(
  staffId: string
): Promise<{ id: string; name: string } | null> {
  const row = await queryGet(
    `SELECT r.id, r.name
     FROM account a
     JOIN role r ON r.id = a.role_id
     WHERE a.staff_id = ?`,
    staffId
  );
  return row?.id ? { id: String(row.id), name: String(row.name ?? "") } : null;
}

// KID-2576: every staff record's assignment in one query (id + role name) plus
// the account role, so the staff list can render the Access column and the
// assigned-role summary without an N+1 read.
export type StaffAccessInfo = { roleId: string | null; roleName: string | null; accountRole: string | null };

export async function staffAccessInfo(instituteId: string): Promise<Map<string, StaffAccessInfo>> {
  const rows = (await queryAll(
    `SELECT a.staff_id, a.role AS account_role, r.id AS role_id, r.name AS role_name
     FROM account a
     JOIN staff s ON s.id = a.staff_id
     LEFT JOIN role r ON r.id = a.role_id AND r.institute_id = s.institute_id
     WHERE s.institute_id = ? AND a.staff_id IS NOT NULL`,
    instituteId
  )) as any[];
  return new Map(
    rows.map((row) => [
      String(row.staff_id),
      {
        roleId: row.role_id ? String(row.role_id) : null,
        roleName: row.role_name ? String(row.role_name) : null,
        accountRole: row.account_role ? String(row.account_role) : null,
      },
    ])
  );
}
