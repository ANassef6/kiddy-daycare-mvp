// KID-2566: the `carer` ACCOUNT role is gone — classroom staff is one label.
//
// The STAFF-ROW job-title vocabulary (teacher / carer / caregiver, KID-2531)
// is intentionally untouched: staff rows may still say "carer". What must
// never exist again is an account whose role is `carer` — no code path may
// mint one and no gate may special-case one.

import { describe, expect, it, beforeEach } from "vitest";
import { ROLES, accountRoleForStaffRole, isAdminRole } from "@/lib/role";
import { createAccount } from "@/lib/auth";
import { queryAll } from "@/lib/db";
import { seedFixture } from "../helpers";
import { isStaffSideRole } from "@/lib/parent-thread-policy";
import { helpAudiencesForRole } from "@/lib/help-chatwoot";
import { dictionaries } from "@/lib/i18n";

beforeEach(async () => {
  await seedFixture();
});

describe("KID-2566: no account role `carer` anywhere", () => {
  it("the role union has no carer", () => {
    expect([...ROLES]).toEqual(["owner", "admin", "staff", "parent"]);
  });

  it("createAccount refuses to mint a carer account", async () => {
    await expect(
      createAccount({ email: "carer-refused@test", password: "x", fullName: "Refused", role: "carer" })
    ).rejects.toThrow("account-role-not-assignable: carer");
  });

  it("the seeded demo data has no carer accounts", async () => {
    const rows = await queryAll("SELECT id FROM account WHERE role = 'carer'");
    expect(rows).toEqual([]);
  });

  it("a legacy carer row (pre-migration data) is never staff-side", () => {
    // Simulates a row the 0065 migration has not reached: fail-closed, not
    // silently promoted to the staff treatment.
    expect(isStaffSideRole("carer")).toBe(false);
    expect(isAdminRole("carer")).toBe(false);
  });

  it("staff-row job titles still map to a staff or admin ACCOUNT", () => {
    // KID-2531 vocabulary is untouched: carer stays a valid job title and
    // still maps to the merged staff account role.
    expect(accountRoleForStaffRole("carer")).toBe("staff");
    expect(accountRoleForStaffRole("teacher")).toBe("staff");
    expect(accountRoleForStaffRole("caregiver")).toBe("staff");
    expect(accountRoleForStaffRole("admin")).toBe("admin");
    expect(accountRoleForStaffRole("owner")).toBe("owner");
  });

  it("the staff-row job-title labels survive (Add-Staff editor offers them)", () => {
    expect((dictionaries.en as any).roles.carer).toBe("Carer");
    expect((dictionaries.en as any).roles.caregiver).toBe("Caregiver");
    expect((dictionaries.en as any).roles.staff).toBe("Staff");
  });

  it("help audiences fold a legacy carer role into the staff default", () => {
    expect(helpAudiencesForRole("carer")).toEqual(helpAudiencesForRole("staff"));
  });
});
