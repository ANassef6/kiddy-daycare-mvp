// KID-2571: dynamic roles — permission matrix core.
//
// Pure layer: catalog integrity, path resolution, custom-role page checks and
// the sanitization of builder input (owner-exclusive keys can never be
// smuggled into a role).
// Store layer: the custom-role resolver is institute-scoped (a role id from
// another daycare resolves to "no custom role") and the built-in behavior is
// byte-for-byte unchanged when no custom role is assigned.

import { beforeEach, describe, expect, it } from "vitest";
import {
  builtInDefaultPages,
  catalogPageKeys,
  customRoleAllowsPathname,
  isGrantablePageKey,
  OWNER_EXCLUSIVE_PAGES,
  pageKeyForPathname,
  parseStoredPermissions,
  sanitizePermissionKeys,
} from "@/lib/permissions";
import {
  createRole,
  deleteRole,
  effectivePermissionsForAccount,
  setStaffAccountRole,
  updateRole,
} from "@/lib/roles-store";
import crypto from "crypto";
import { queryRun } from "@/lib/db";
import { seedFixture } from "../helpers";

describe("KID-2571 permission catalog", () => {
  it("mirrors the sidebar and keeps owner-exclusive surfaces ungrantable", () => {
    const keys = catalogPageKeys();
    expect(keys).toContain("dashboard");
    expect(keys).toContain("supplies");
    expect(keys).toContain("report-center");
    expect(OWNER_EXCLUSIVE_PAGES.has("account-billing")).toBe(true);
    expect(OWNER_EXCLUSIVE_PAGES.has("enhancements")).toBe(true);
    expect(isGrantablePageKey("account-billing")).toBe(false);
    expect(isGrantablePageKey("dashboard")).toBe(true);
  });

  it("resolves paths with the longest href winning", () => {
    expect(pageKeyForPathname("/portal/staff/schedule")).toBe("staff-schedule");
    expect(pageKeyForPathname("/portal/staff")).toBe("staff");
    expect(pageKeyForPathname("/portal/children/abc")).toBe("children");
    expect(pageKeyForPathname("/portal/messages")).toBeNull();
  });

  it("keeps the built-in defaults identical to the pre-KID-2571 access", () => {
    const admin = builtInDefaultPages("admin");
    expect(admin.has("dashboard")).toBe(true);
    expect(admin.has("finance")).toBe(true);
    expect(admin.has("account-billing")).toBe(false);
    const staff = builtInDefaultPages("staff");
    expect(staff.has("children")).toBe(true);
    expect(staff.has("rooms")).toBe(false);
    expect(staff.has("staff-schedule")).toBe(false);
  });

  it("sanitizes builder input and always keeps the dashboard", () => {
    expect(sanitizePermissionKeys(["dashboard", "rooms", "account-billing", "bogus", "rooms"])).toEqual([
      "dashboard",
      "rooms",
    ]);
    expect(parseStoredPermissions('["dashboard","forms","nope"]')).toEqual(["dashboard", "forms"]);
    expect(parseStoredPermissions("not-json")).toEqual([]);
  });

  it("denies a custom-role account on ungranted pages but keeps utility pages open", () => {
    const granted = new Set(["dashboard", "children"]);
    expect(customRoleAllowsPathname(granted, "/portal/children/abc")).toBe(true);
    expect(customRoleAllowsPathname(granted, "/portal/finance")).toBe(false);
    expect(customRoleAllowsPathname(granted, "/portal/messages")).toBe(true);
  });
});

describe("KID-2571 role store + resolver", () => {
  beforeEach(async () => {
    await seedFixture();
  });

  // The seeded fixture's only staff row is the owner-linked admin, so every
  // store test mints its own plain staff record + login account.
  async function makeStaffWithLogin() {
    const { queryGet } = await import("@/lib/db");
    const instituteId = String((await queryGet("SELECT id FROM institute LIMIT 1") as any).id);
    const { createStaff } = await import("@/lib/store");
    const { createAccount } = await import("@/lib/auth");
    const staff = await createStaff({ instituteId, fullName: "Test Staff", role: "staff", roomIds: [] });
    const account = await createAccount({
      email: `staff-${crypto.randomUUID()}@example.test`,
      password: "pw-123456",
      fullName: "Test Staff",
      role: "staff",
    });
    await queryRun("UPDATE account SET staff_id = ? WHERE id = ?", String(staff.id), String(account.id));
    return { instituteId, staffId: String(staff.id), accountId: String(account.id) };
  }

  it("resolves a custom role only inside its own institute", async () => {
    const { staffId, accountId, instituteId } = await makeStaffWithLogin();
    const role = await createRole(instituteId, "Front desk", ["dashboard", "children"]);
    expect(await setStaffAccountRole(instituteId, staffId, role.id)).toBe("assigned");

    const effective = await effectivePermissionsForAccount(accountId);
    expect(effective.custom).not.toBeNull();
    expect(effective.custom!.has("children")).toBe(true);
    expect(effective.custom!.has("finance")).toBe(false);

    // Clearing falls back to the built-in level.
    expect(await setStaffAccountRole(instituteId, staffId, null)).toBe("cleared");
    const cleared = await effectivePermissionsForAccount(accountId);
    expect(cleared.custom).toBeNull();
  });

  it("refuses roles from another institute", async () => {
    const { staffId, instituteId } = await makeStaffWithLogin();
    // A real second institute row so the foreign role FK holds.
    await queryRun(
      "INSERT INTO institute (id, name) VALUES ('other-institute', 'Other Daycare')"
    );
    const foreign = await createRole("other-institute", "Foreign", ["dashboard"]);
    expect(await setStaffAccountRole(instituteId, staffId, foreign.id)).toBe("unknown-role");
    // A forged or foreign staff id is refused without any write.
    expect(await setStaffAccountRole(instituteId, "missing-staff", null)).toBe("no-account");
  });

  it("keeps the owner account out of role assignment", async () => {
    const { queryGet } = await import("@/lib/db");
    const ownerAccount = await queryGet(
      "SELECT a.id AS account_id, a.staff_id, s.institute_id FROM account a JOIN staff s ON s.id = a.staff_id WHERE a.role = 'owner' LIMIT 1"
    );
    if (!ownerAccount) return; // fixture without a staff-linked owner
    const outcome = await setStaffAccountRole(
      String((ownerAccount as any).institute_id),
      String((ownerAccount as any).staff_id),
      null
    );
    expect(outcome).toBe("owner");
  });

  it("updates a custom role and deleting it detaches its members", async () => {
    const { staffId, accountId, instituteId } = await makeStaffWithLogin();
    const role = await createRole(instituteId, "Front desk", ["dashboard"]);
    expect(await setStaffAccountRole(instituteId, staffId, role.id)).toBe("assigned");
    await updateRole(instituteId, role.id, "Front desk", ["dashboard", "tags"]);
    const after = await effectivePermissionsForAccount(accountId);
    expect(after.custom!.has("tags")).toBe(true);
    // Deleting detaches the member and removes the row.
    await deleteRole(instituteId, role.id);
    const detached = await effectivePermissionsForAccount(accountId);
    expect(detached.custom).toBeNull();
    expect(await setStaffAccountRole(instituteId, staffId, role.id)).toBe("unknown-role");
  });
});
