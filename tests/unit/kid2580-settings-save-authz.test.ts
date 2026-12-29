// KID-2580 (F-5): settings save authorization table.
//
// The four settings pages named in the retest (Closings, Parents, Newsfeed,
// Messenger) are grantable, so a custom role that was granted a page can save
// it. Role CRUD and role assignment stay built-in-admin-only, and the General
// and Opening settings pages stay out of the grantable matrix.
import { beforeEach, describe, expect, it, vi } from "vitest";
import crypto from "crypto";
import * as store from "@/lib/store";
import { createAccount, createSessionToken } from "@/lib/auth";
import { queryGet, queryRun } from "@/lib/db";
import { seedFixture } from "../helpers";
import {
  customRoleAllowsPathname,
  isGrantablePageKey,
  pageKeyForPathname,
  settingsSavePageKey,
} from "@/lib/permissions";
import { createRole, setStaffAccountRole } from "@/lib/roles-store";
import { dictionaries } from "@/lib/i18n";
import { portalNav } from "@/components/PortalSidebar";

const sessionCookie = { value: "" };
vi.mock("next/headers", () => ({
  cookies: () => ({ get: (name: string) => (name === "kiddy_sess" ? sessionCookie : undefined) }),
  headers: () => new Headers(),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

let iid: string;

async function redirectTargetOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (err) {
    const digest = String((err as { digest?: unknown })?.digest ?? "");
    if (digest.startsWith("NEXT_REDIRECT")) return digest.split(";")[2] ?? "";
    throw err;
  }
  throw new Error("expected the action to redirect");
}

async function makeAccount(
  role: "admin" | "staff",
  granted?: string[]
): Promise<{ accountId: string; email: string }> {
  const staff = await store.createStaff({
    instituteId: iid,
    fullName: `KID-2580 ${role}`,
    role,
  });
  const email = `kid2580-${crypto.randomUUID()}@example.test`;
  const account = await createAccount({
    email,
    password: "pw-123456",
    fullName: `KID-2580 ${role}`,
    role,
  });
  await queryRun("UPDATE account SET staff_id = ? WHERE id = ?", String(staff.id), String(account.id));
  if (granted) {
    const custom = await createRole(iid, `Role ${crypto.randomUUID()}`, granted);
    expect(await setStaffAccountRole(iid, String(staff.id), custom.id)).toBe("assigned");
  }
  return { accountId: String(account.id), email };
}

function signIn(accountId: string, email: string, role: "admin" | "staff"): void {
  sessionCookie.value = createSessionToken({
    accountId,
    role,
    email,
    accountConfirmed: true,
  } as never);
}

async function instituteValue(column: string): Promise<number> {
  const row = await queryGet(`SELECT ${column} AS v FROM institute WHERE id = ?`, iid);
  return Number(row?.v ?? 0);
}

beforeEach(async () => {
  await seedFixture();
  iid = String((await queryGet("SELECT id FROM institute LIMIT 1"))!.id);
  sessionCookie.value = "";
});

describe("KID-2580 F-5 authorization table", () => {
  it("maps each settings save to its grantable page and leaves General/Opening out", () => {
    const table = {
      saveClosingDayAction: "settings-closings",
      cancelClosingDayAction: "settings-closings",
      saveParentSettingsAction: "settings-parents",
      saveMessengerSettingsAction: "settings-messenger",
      saveNewsfeedSettingsAction: "settings-newsfeed",
    } as const;
    for (const [action, key] of Object.entries(table)) {
      expect(settingsSavePageKey(action as never)).toBe(key);
      expect(isGrantablePageKey(key)).toBe(true);
    }
    expect(pageKeyForPathname("/portal/settings/closings")).toBe("settings-closings");
    expect(pageKeyForPathname("/portal/settings/parents")).toBe("settings-parents");
    expect(pageKeyForPathname("/portal/settings/newsfeed")).toBe("settings-newsfeed");
    expect(pageKeyForPathname("/portal/settings/messenger")).toBe("settings-messenger");
    expect(pageKeyForPathname("/portal/settings/messenger/monitor")).toBe("settings-messenger");
    // General and Opening stay built-in-admin-only surfaces.
    expect(pageKeyForPathname("/portal/settings")).toBeNull();
    expect(pageKeyForPathname("/portal/settings/opening")).toBeNull();
    expect(
      customRoleAllowsPathname(
        new Set(["settings-closings", "settings-parents", "settings-newsfeed", "settings-messenger"]),
        "/portal/settings"
      )
    ).toBe(false);
    expect(
      customRoleAllowsPathname(
        new Set(["settings-closings", "settings-parents", "settings-newsfeed", "settings-messenger"]),
        "/portal/settings/opening"
      )
    ).toBe(false);
  });

  it("keeps the role CRUD/assignment actions built-in-admin-only", () => {
    for (const action of [
      "createRoleAction",
      "updateRoleAction",
      "deleteRoleAction",
      "assignStaffRoleAction",
    ] as const) {
      expect(settingsSavePageKey(action)).toBeUndefined();
    }
  });
});

describe("KID-2580 F-5 settings navigation", () => {
  it("shows a custom role only the Settings pages it was granted", () => {
    const en = dictionaries.en;
    const custom = portalNav(en, "staff", ["dashboard", "settings-parents"]);
    const settings = custom.find((g) => g.label === en.nav.settings);
    expect(settings).toBeTruthy();
    expect(settings!.items.map((i) => i.href)).toEqual(["/portal/settings/parents"]);
    expect(portalNav(en, "staff", null).some((g) => g.label === en.nav.settings)).toBe(false);
    const admin = portalNav(en, "admin", null).find((g) => g.label === en.nav.settings);
    expect(admin!.items.map((i) => i.href)).toContain("/portal/settings/closings");
    expect(admin!.items.map((i) => i.href)).toContain("/portal/settings/opening");
  });
});

describe("KID-2580 F-5 granted-page saves", () => {
  it("lets a custom role granted settings-parents save the parent toggles", async () => {
    await queryRun(
      "UPDATE institute SET allow_parent_check_inout = 1, allow_parent_media_tagging = 1, allow_parent_child_data = 1, allow_parent_child_contacts = 1 WHERE id = ?",
      iid
    );
    const { accountId, email } = await makeAccount("staff", ["dashboard", "settings-parents"]);
    signIn(accountId, email, "staff");
    const { saveParentSettingsAction } = await import("@/lib/actions");
    const form = new FormData();
    form.set("allowParentCheckInout", "0");
    form.set("allowParentMediaTagging", "1");
    form.set("allowParentChildData", "0");
    form.set("allowParentChildContacts", "1");
    const target = await redirectTargetOf(() => saveParentSettingsAction(form));
    expect(target).toContain("/portal/settings/parents?saved=1");
    expect(await instituteValue("allow_parent_check_inout")).toBe(0);
    expect(await instituteValue("allow_parent_media_tagging")).toBe(1);
    expect(await instituteValue("allow_parent_child_data")).toBe(0);
    expect(await instituteValue("allow_parent_child_contacts")).toBe(1);
  });

  it("lets a custom role granted settings-newsfeed save the comments switch", async () => {
    await queryRun("UPDATE institute SET newsfeed_comments_enabled = 0 WHERE id = ?", iid);
    const { accountId, email } = await makeAccount("staff", ["dashboard", "settings-newsfeed"]);
    signIn(accountId, email, "staff");
    const { saveNewsfeedSettingsAction } = await import("@/lib/actions");
    const form = new FormData();
    form.set("newsfeedCommentsEnabled", "1");
    const target = await redirectTargetOf(() => saveNewsfeedSettingsAction(form));
    expect(target).toContain("/portal/settings/newsfeed?saved=1");
    expect(await instituteValue("newsfeed_comments_enabled")).toBe(1);
  });

  it("lets a custom role granted settings-messenger save the messaging switches", async () => {
    await queryRun(
      "UPDATE institute SET messaging_staff_parent_enabled = 1, messaging_staff_staff_enabled = 1, messaging_monitoring_enabled = 0 WHERE id = ?",
      iid
    );
    const { accountId, email } = await makeAccount("staff", ["dashboard", "settings-messenger"]);
    signIn(accountId, email, "staff");
    const { saveMessengerSettingsAction } = await import("@/lib/actions");
    const form = new FormData();
    form.set("messagingStaffParentEnabled", "0");
    form.set("messagingStaffStaffEnabled", "1");
    form.set("messagingMonitoringEnabled", "1");
    const target = await redirectTargetOf(() => saveMessengerSettingsAction(form));
    expect(target).toContain("/portal/settings/messenger?saved=1");
    expect(await instituteValue("messaging_staff_parent_enabled")).toBe(0);
    expect(await instituteValue("messaging_staff_staff_enabled")).toBe(1);
    expect(await instituteValue("messaging_monitoring_enabled")).toBe(1);
  });

  it("lets a custom role granted settings-closings create and cancel a closing day", async () => {
    const { accountId, email } = await makeAccount("staff", ["dashboard", "settings-closings"]);
    signIn(accountId, email, "staff");
    const { saveClosingDayAction, cancelClosingDayAction } = await import("@/lib/actions");
    const form = new FormData();
    form.set("scope", "daycare");
    form.set("startDate", "2026-12-24");
    form.set("endDate", "2026-12-24");
    form.set("title", "Holiday");
    const saveTarget = await redirectTargetOf(() => saveClosingDayAction(form));
    expect(saveTarget).toContain("/portal/settings/closings?saved=1");
    const row = await queryGet(
      "SELECT id FROM closing_day WHERE institute_id = ? AND start_date = '2026-12-24'",
      iid
    );
    expect(row?.id).toBeTruthy();
    const cancel = new FormData();
    cancel.set("id", String(row!.id));
    const cancelTarget = await redirectTargetOf(() => cancelClosingDayAction(cancel));
    expect(cancelTarget).toContain("/portal/settings/closings?");
    const gone = await queryGet("SELECT id FROM closing_day WHERE id = ?", String(row!.id));
    expect(gone).toBeUndefined();
  });
});

describe("KID-2580 F-5 no other boundary is loosened", () => {
  it("refuses a custom role without the matching page grant", async () => {
    await queryRun("UPDATE institute SET newsfeed_comments_enabled = 0 WHERE id = ?", iid);
    const { accountId, email } = await makeAccount("staff", ["dashboard", "settings-parents"]);
    signIn(accountId, email, "staff");
    const { saveNewsfeedSettingsAction } = await import("@/lib/actions");
    const form = new FormData();
    form.set("newsfeedCommentsEnabled", "1");
    const target = await redirectTargetOf(() => saveNewsfeedSettingsAction(form));
    expect(target).toContain("/portal/dashboard");
    expect(await instituteValue("newsfeed_comments_enabled")).toBe(0);
  });

  it("still refuses a built-in staff account with no custom role", async () => {
    await queryRun("UPDATE institute SET allow_parent_check_inout = 1 WHERE id = ?", iid);
    const { accountId, email } = await makeAccount("staff");
    signIn(accountId, email, "staff");
    const { saveParentSettingsAction } = await import("@/lib/actions");
    const form = new FormData();
    form.set("allowParentCheckInout", "0");
    form.set("allowParentMediaTagging", "1");
    form.set("allowParentChildData", "1");
    form.set("allowParentChildContacts", "1");
    const target = await redirectTargetOf(() => saveParentSettingsAction(form));
    expect(target).toContain("/portal/dashboard");
    expect(await instituteValue("allow_parent_check_inout")).toBe(1);
  });

  it("refuses role CRUD from a custom role that has a settings page grant", async () => {
    const { accountId, email } = await makeAccount("staff", ["dashboard", "settings-parents"]);
    signIn(accountId, email, "staff");
    const before = Number((await queryGet("SELECT COUNT(*) AS n FROM role WHERE institute_id = ?", iid))?.n ?? 0);
    const { createRoleAction } = await import("@/lib/actions");
    const form = new FormData();
    form.set("name", "Escalated role");
    form.append("permissions", "dashboard");
    form.append("permissions", "account-billing");
    const target = await redirectTargetOf(() => createRoleAction(form));
    expect(target).toContain("/portal/dashboard");
    const after = Number((await queryGet("SELECT COUNT(*) AS n FROM role WHERE institute_id = ?", iid))?.n ?? 0);
    expect(after).toBe(before);
  });

  it("refuses role assignment from a custom role that has a settings page grant", async () => {
    const { accountId, email } = await makeAccount("staff", ["dashboard", "settings-parents"]);
    const target = await makeAccount("staff");
    signIn(accountId, email, "staff");
    const before = await queryGet("SELECT role_id FROM account WHERE id = ?", target.accountId);
    const { assignStaffRoleAction } = await import("@/lib/actions");
    const form = new FormData();
    form.set("staffId", String((await queryGet("SELECT staff_id FROM account WHERE id = ?", target.accountId))?.staff_id ?? ""));
    form.set("roleId", "");
    const dest = await redirectTargetOf(() => assignStaffRoleAction(form));
    expect(dest).toContain("/portal/dashboard");
    const after = await queryGet("SELECT role_id FROM account WHERE id = ?", target.accountId);
    expect(after?.role_id).toBe(before?.role_id);
  });

  it("still lets a built-in admin save and manage roles", async () => {
    const { accountId, email } = await makeAccount("admin");
    signIn(accountId, email, "admin");
    const { saveNewsfeedSettingsAction, createRoleAction } = await import("@/lib/actions");
    const save = new FormData();
    save.set("newsfeedCommentsEnabled", "1");
    const saveTarget = await redirectTargetOf(() => saveNewsfeedSettingsAction(save));
    expect(saveTarget).toContain("/portal/settings/newsfeed?saved=1");
    const roleForm = new FormData();
    roleForm.set("name", "Admin-made role");
    roleForm.append("permissions", "dashboard");
    const roleTarget = await redirectTargetOf(() => createRoleAction(roleForm));
    expect(roleTarget).toContain("/portal/staff/roles?saved=");
  });
});
