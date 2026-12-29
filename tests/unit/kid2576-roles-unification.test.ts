// KID-2576: one role model + strict access.
//
// - The migration backfills one "Administrator" role per center and maps
//   existing admin-tier accounts to it (idempotently).
// - The staff-profile access view reads the assigned custom role, not the
//   legacy job title.
// - No staff-edit path can promote a linked login to the owner role.
import { beforeEach, describe, expect, it } from "vitest";
import { ensureSchema, queryAll, queryGet, queryRun } from "@/lib/db";
import {
  assignedRoleForStaff,
  effectivePermissionsForAccount,
  staffAccessInfo,
} from "@/lib/roles-store";
import { builtInDefaultPages, OWNER_EXCLUSIVE_PAGES } from "@/lib/permissions";
import { seedFixture } from "../helpers";

async function instituteId(): Promise<string> {
  return String((await queryGet("SELECT id FROM institute LIMIT 1") as any).id);
}

async function makeAdminTierAccount(): Promise<{ staffId: string; accountId: string }> {
  const { createStaff } = await import("@/lib/store");
  const { createAccount } = await import("@/lib/auth");
  const staff = await createStaff({ instituteId: await instituteId(), fullName: "Admin Two", role: "admin" });
  const account = await createAccount({
    email: `admin-${crypto.randomUUID()}@example.test`,
    password: "pw-123456",
    fullName: "Admin Two",
    role: "admin",
  });
  await queryRun("UPDATE account SET staff_id = ? WHERE id = ?", String(staff.id), String(account.id));
  return { staffId: String(staff.id), accountId: String(account.id) };
}

describe("KID-2576 role migration", () => {
  beforeEach(async () => {
    await seedFixture();
  });

  it("creates one Administrator role per center with the admin page set", async () => {
    const iid = await instituteId();
    const roles = await queryAll(
      "SELECT id, name, permissions FROM role WHERE institute_id = ? AND name = 'Administrator'",
      iid
    );
    expect(roles).toHaveLength(1);
    const stored = JSON.parse(String((roles[0] as any).permissions)) as string[];
    const expected = builtInDefaultPages("admin");
    expect(new Set(stored)).toEqual(expected);
    for (const ownerOnly of OWNER_EXCLUSIVE_PAGES) expect(stored).not.toContain(ownerOnly);
  });

  it("maps an existing admin-tier login to Administrator and stays idempotent", async () => {
    const { staffId, accountId } = await makeAdminTierAccount();
    await ensureSchema();
    await ensureSchema();

    const iid = await instituteId();
    const adminRole = await queryGet(
      "SELECT id FROM role WHERE institute_id = ? AND name = 'Administrator'",
      iid
    );
    const account = await queryGet("SELECT role_id FROM account WHERE id = ?", accountId);
    expect(String((account as any).role_id)).toBe(String((adminRole as any).id));
    expect(await assignedRoleForStaff(staffId)).toMatchObject({ id: String((adminRole as any).id), name: "Administrator" });

    // A second pass never duplicates the role.
    const count = await queryGet(
      "SELECT COUNT(*) AS n FROM role WHERE institute_id = ? AND name = 'Administrator'",
      iid
    );
    expect(Number((count as any).n)).toBe(1);
    const effective = await effectivePermissionsForAccount(accountId);
    expect(effective.custom?.has("finance")).toBe(true);
    expect(effective.custom?.has("account-billing")).toBe(false);
  });

  it("reports staff with no assigned role through the staff access map", async () => {
    const { createStaff } = await import("@/lib/store");
    const { createAccount } = await import("@/lib/auth");
    const iid = await instituteId();
    const staff = await createStaff({ instituteId: iid, fullName: "Locked Staff", role: "staff" });
    const account = await createAccount({
      email: `locked-${crypto.randomUUID()}@example.test`,
      password: "pw-123456",
      fullName: "Locked Staff",
      role: "staff",
    });
    await queryRun("UPDATE account SET staff_id = ? WHERE id = ?", String(staff.id), String(account.id));

    const map = await staffAccessInfo(iid);
    const info = map.get(String(staff.id));
    expect(info?.roleId).toBeNull();
    expect(info?.accountRole).toBe("staff");
    const effective = await effectivePermissionsForAccount(String(account.id));
    expect(effective.custom).toBeNull();
  });

  it("refuses an owner promotion through the staff-edit store path", async () => {
    const { updateStaffInfo } = await import("@/lib/store");
    const { staffId } = await makeAdminTierAccount();
    await expect(updateStaffInfo(staffId, { role: "owner" })).rejects.toThrow(
      "staff-role-owner-not-assignable"
    );
  });
});
