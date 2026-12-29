// KID-2579: cross-tenant staff IDORs from the KID-2577 retest.
//
// F-1 — updateStaffInfoAction authorized the REQUEST, never the target staff
//        row, so a foreign owner or a foreign custom Staff-page manager could
//        overwrite another center's profile (full name, last date, audit log).
// F-2 — logStaffStatusAction was open to any signed-in session (a parent could
//        forge status rows on any staff id, inside or outside their center).
// F-3 — staff schedule create trusted the raw staffId and delete trusted the
//        raw schedule id, so a foreign manager could add/remove a victim shift.
// F-4 — staff photo upload read photoInstituteId from the victim row.
//
// These are behavioural pins: each exploit is replayed against the real
// action and must be refused WITHOUT a row write; each legitimate same-tenant
// flow keeps working (including a custom Staff-page role).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockState = vi.hoisted(() => ({ cookie: "" as string, cookies: {} as Record<string, string> }));

vi.mock("next/headers", () => ({
  headers: () => {
    const entries: Record<string, string> = {};
    if (mockState.cookie) entries.cookie = mockState.cookie;
    return new Headers(entries);
  },
  cookies: () => ({
    get: (name: string) =>
      mockState.cookies[name] ? { name, value: mockState.cookies[name] } : undefined,
    set: () => undefined,
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    const err = new Error(`NEXT_REDIRECT: ${url}`) as Error & { digest?: string };
    err.digest = `NEXT_REDIRECT;replace;${url};`;
    throw err;
  },
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

import { createAccount, createSessionToken } from "@/lib/auth";
import { queryGet, queryRun } from "@/lib/db";
import {
  createDaycare,
  createStaff,
  createStaffSchedule,
  saveWorkingHours,
} from "@/lib/store";
import { createRole, setStaffAccountRole } from "@/lib/roles-store";
import { seedFixture, mustGet } from "../helpers";

const TENANT_REFUSAL = "/login?error=wrong-tenant";
const SCOPE = "/portal/staff?error=scope";

let iid: string;
let ownerId: string;
let ownerEmail: string;
let parentId: string;
let parentEmail: string;
let foreignIid: string;
let foreignOwnerId: string;
let foreignOwnerEmail: string;
let foreignStaffId: string;
let foreignStaffEmail: string;

function signIn(accountId: string, role: string, email: string): void {
  const token = createSessionToken({ accountId, role, email, emailConfirmed: true });
  mockState.cookies = { kiddy_sess: token };
  mockState.cookie = `kiddy_sess=${token}`;
}

function signOut(): void {
  mockState.cookies = {};
  mockState.cookie = "";
}

async function redirectTargetFor(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return "";
  } catch (err) {
    const digest = String((err as Error & { digest?: string })?.digest ?? "");
    const match = /NEXT_REDIRECT;replace;([^;]+);/.exec(digest);
    if (match) return match[1];
    throw err;
  }
}

function formData(entries: Record<string, string | File>): FormData {
  const form = new FormData();
  for (const [k, v] of Object.entries(entries)) form.set(k, v);
  return form;
}

async function makeStaffWithLogin(instituteId: string, fullName: string) {
  const staff = await createStaff({ instituteId, fullName, role: "staff" });
  const email = `kid2579-${Math.random().toString(36).slice(2, 10)}@example.test`;
  const account = await createAccount({
    email,
    password: "pw-123456",
    fullName,
    role: "staff",
  });
  await queryRun(
    "UPDATE account SET staff_id = ? WHERE id = ?",
    String(staff.id),
    String(account.id)
  );
  return { staffId: String(staff.id), accountId: String(account.id), email };
}

async function count(table: string, where = "1=1", ...args: unknown[]): Promise<number> {
  const row = await queryGet(`SELECT COUNT(*) c FROM ${table} WHERE ${where}`, ...args);
  return Number(row?.c ?? 0);
}

beforeEach(async () => {
  vi.resetModules();
  signOut();
  await seedFixture();
  await saveWorkingHours(String((await mustGet("SELECT id FROM institute LIMIT 1")).id), {});
  iid = String((await mustGet("SELECT id FROM institute LIMIT 1")).id);
  const owner = await mustGet("SELECT id, email FROM account WHERE role = 'owner' LIMIT 1");
  ownerId = String(owner.id);
  ownerEmail = String(owner.email);
  const parent = await mustGet("SELECT id, email FROM account WHERE role = 'parent' LIMIT 1");
  parentId = String(parent.id);
  parentEmail = String(parent.email);

  // A real second daycare with its own owner login and staff member.
  const foreign = await createDaycare({
    name: "Maple Tree Daycare",
    subdomain: "kid2579maple",
    ownerEmail: "owner@kid2579maple.test",
    ownerPassword: "maple-owner-1",
    ownerFullName: "Maple Owner",
  });
  foreignIid = foreign.instituteId;
  foreignOwnerId = foreign.ownerAccountId;
  foreignOwnerEmail = "owner@kid2579maple.test";
  const foreignStaff = await makeStaffWithLogin(foreignIid, "Maple Teacher");
  foreignStaffId = foreignStaff.staffId;
  foreignStaffEmail = foreignStaff.email;
});

afterEach(() => {
  signOut();
  vi.unstubAllGlobals();
  for (const key of [
    "R2_ACCOUNT_ID",
    "R2_ACCESS_KEY_ID",
    "R2_SECRET_ACCESS_KEY",
    "R2_BUCKET",
  ]) {
    delete process.env[key];
  }
});

describe("KID-2579 F-1: staff profile write tenancy", () => {
  it("refuses a foreign owner and leaves the victim row and audit untouched", async () => {
    const victim = await makeStaffWithLogin(iid, "Sunshine Teacher");
    const before = await mustGet("SELECT full_name, last_date FROM staff WHERE id = ?", victim.staffId);
    signIn(foreignOwnerId, "owner", foreignOwnerEmail);

    const { updateStaffInfoAction } = await import("@/lib/actions");
    const target = await redirectTargetFor(() =>
      updateStaffInfoAction(
        formData({
          staffId: victim.staffId,
          fullName: "Poisoned Name",
          lastDate: "2026-12-31",
        })
      )
    );

    expect(target).toBe(TENANT_REFUSAL);
    const after = await mustGet("SELECT full_name, last_date FROM staff WHERE id = ?", victim.staffId);
    expect(after.full_name).toBe(before.full_name);
    expect(after.last_date).toBe(before.last_date);
    expect(
      await count(
        "audit_event",
        "institute_id = ? AND entity_type = 'staff' AND entity_id = ?",
        iid,
        victim.staffId
      )
    ).toBe(0);
  });

  it("refuses a foreign custom Staff-page manager", async () => {
    const victim = await makeStaffWithLogin(iid, "Sunshine Teacher");
    const role = await createRole(foreignIid, "Maple Front Desk", ["dashboard", "staff"]);
    const manager = await makeStaffWithLogin(foreignIid, "Maple Manager");
    expect(
      await setStaffAccountRole(foreignIid, manager.staffId, String(role.id))
    ).toBe("assigned");
    signIn(manager.accountId, "staff", manager.email);

    const { updateStaffInfoAction } = await import("@/lib/actions");
    const target = await redirectTargetFor(() =>
      updateStaffInfoAction(formData({ staffId: victim.staffId, fullName: "Poisoned By Manager" }))
    );

    expect(target).toBe(TENANT_REFUSAL);
    expect((await mustGet("SELECT full_name FROM staff WHERE id = ?", victim.staffId)).full_name)
      .toBe("Sunshine Teacher");
  });

  it("keeps a same-tenant owner edit working and audits under the caller tenant", async () => {
    const victim = await makeStaffWithLogin(iid, "Sunshine Teacher");
    signIn(ownerId, "owner", ownerEmail);

    const { updateStaffInfoAction } = await import("@/lib/actions");
    const target = await redirectTargetFor(() =>
      updateStaffInfoAction(formData({ staffId: victim.staffId, fullName: "Renamed By Owner" }))
    );

    expect(target).toBe(`/portal/staff/${victim.staffId}`);
    expect((await mustGet("SELECT full_name FROM staff WHERE id = ?", victim.staffId)).full_name)
      .toBe("Renamed By Owner");
    const audit = await mustGet(
      "SELECT institute_id, actor_account_id FROM audit_event WHERE entity_type = 'staff' AND entity_id = ? ORDER BY created_at DESC LIMIT 1",
      victim.staffId
    );
    expect(String(audit.institute_id)).toBe(iid);
    expect(String(audit.actor_account_id)).toBe(ownerId);
  });

  it("keeps a same-tenant custom Staff-page role edit working", async () => {
    const editor = await makeStaffWithLogin(iid, "Front Desk Editor");
    const victim = await makeStaffWithLogin(iid, "Sunshine Teacher");
    const role = await createRole(iid, "Front Desk", ["dashboard", "staff"]);
    expect(await setStaffAccountRole(iid, editor.staffId, String(role.id))).toBe("assigned");
    signIn(editor.accountId, "staff", editor.email);

    const { updateStaffInfoAction } = await import("@/lib/actions");
    const target = await redirectTargetFor(() =>
      updateStaffInfoAction(formData({ staffId: victim.staffId, fullName: "Renamed By Custom" }))
    );

    expect(target).toBe(`/portal/staff/${victim.staffId}`);
    expect((await mustGet("SELECT full_name FROM staff WHERE id = ?", victim.staffId)).full_name)
      .toBe("Renamed By Custom");
  });
});

describe("KID-2579 F-2: staff status tenancy + self scope", () => {
  it("refuses a parent forging status on this tenant's staff", async () => {
    const victim = await makeStaffWithLogin(iid, "Sunshine Teacher");
    signIn(parentId, "parent", parentEmail);

    const { logStaffStatusAction } = await import("@/lib/actions");
    const target = await redirectTargetFor(() =>
      logStaffStatusAction(formData({ staffId: victim.staffId, kind: "sick" }))
    );

    expect(target).toBe(SCOPE);
    expect(await count("staff_status", "staff_id = ?", victim.staffId)).toBe(0);
  });

  it("refuses a parent forging status on foreign staff", async () => {
    signIn(parentId, "parent", parentEmail);

    const { logStaffStatusAction } = await import("@/lib/actions");
    const target = await redirectTargetFor(() =>
      logStaffStatusAction(formData({ staffId: foreignStaffId, kind: "sick" }))
    );

    expect(target).toBe(SCOPE);
    expect(await count("staff_status", "staff_id = ?", foreignStaffId)).toBe(0);
  });

  it("refuses a foreign owner acting on this tenant's staff", async () => {
    const victim = await makeStaffWithLogin(iid, "Sunshine Teacher");
    signIn(foreignOwnerId, "owner", foreignOwnerEmail);

    const { logStaffStatusAction } = await import("@/lib/actions");
    const target = await redirectTargetFor(() =>
      logStaffStatusAction(formData({ staffId: victim.staffId, kind: "out" }))
    );

    expect(target).toBe(SCOPE);
    expect(await count("staff_status", "staff_id = ?", victim.staffId)).toBe(0);
  });

  it("lets a staff member check themselves in", async () => {
    const staff = await makeStaffWithLogin(iid, "Sunshine Teacher");
    signIn(staff.accountId, "staff", staff.email);

    const { logStaffStatusAction } = await import("@/lib/actions");
    const target = await redirectTargetFor(() =>
      logStaffStatusAction(formData({ staffId: staff.staffId, kind: "checkin" }))
    );

    expect(target).toBe(`/portal/staff/${staff.staffId}`);
    expect(await count("staff_status", "staff_id = ? AND kind = 'checkin'", staff.staffId)).toBe(1);
  });

  it("refuses a staff member acting on a colleague", async () => {
    const self = await makeStaffWithLogin(iid, "Sunshine Teacher");
    const colleague = await makeStaffWithLogin(iid, "Sunshine Colleague");
    signIn(self.accountId, "staff", self.email);

    const { logStaffStatusAction } = await import("@/lib/actions");
    const target = await redirectTargetFor(() =>
      logStaffStatusAction(formData({ staffId: colleague.staffId, kind: "sick" }))
    );

    expect(target).toBe(SCOPE);
    expect(await count("staff_status", "staff_id = ?", colleague.staffId)).toBe(0);
  });

  it("lets an admin record another same-tenant staff member's status", async () => {
    const victim = await makeStaffWithLogin(iid, "Sunshine Teacher");
    signIn(ownerId, "owner", ownerEmail);

    const { logStaffStatusAction } = await import("@/lib/actions");
    const target = await redirectTargetFor(() =>
      logStaffStatusAction(formData({ staffId: victim.staffId, kind: "vacation" }))
    );

    expect(target).toBe(`/portal/staff/${victim.staffId}`);
    expect(await count("staff_status", "staff_id = ? AND kind = 'vacation'", victim.staffId)).toBe(1);
  });
});

describe("KID-2579 F-3: staff schedule create/delete tenancy", () => {
  it("refuses a foreign owner creating a schedule on this tenant's staff", async () => {
    const victim = await makeStaffWithLogin(iid, "Sunshine Teacher");
    signIn(foreignOwnerId, "owner", foreignOwnerEmail);

    const { createStaffScheduleAction } = await import("@/lib/actions");
    const target = await redirectTargetFor(() =>
      createStaffScheduleAction(
        formData({
          staffId: victim.staffId,
          scheduleDate: "2026-12-20",
          startTime: "08:00",
          endTime: "16:00",
          repeat: "none",
        })
      )
    );

    expect(target).toBe(TENANT_REFUSAL);
    expect(await count("staff_schedule", "staff_id = ?", victim.staffId)).toBe(0);
  });

  it("refuses a foreign owner deleting this tenant's schedule", async () => {
    const victim = await makeStaffWithLogin(iid, "Sunshine Teacher");
    const schedule = await createStaffSchedule({
      staffId: victim.staffId,
      scheduleDate: "2026-12-21",
      startTime: "08:00",
      endTime: "16:00",
    });
    signIn(foreignOwnerId, "owner", foreignOwnerEmail);

    const { deleteStaffScheduleAction } = await import("@/lib/actions");
    const target = await redirectTargetFor(() =>
      deleteStaffScheduleAction(formData({ id: String(schedule.id) }))
    );

    expect(target).toBe(TENANT_REFUSAL);
    expect(await count("staff_schedule", "id = ?", String(schedule.id))).toBe(1);
  });

  it("keeps same-tenant admin create and delete working", async () => {
    const victim = await makeStaffWithLogin(iid, "Sunshine Teacher");
    signIn(ownerId, "owner", ownerEmail);

    const { createStaffScheduleAction, deleteStaffScheduleAction } = await import("@/lib/actions");
    const createTarget = await redirectTargetFor(() =>
      createStaffScheduleAction(
        formData({
          staffId: victim.staffId,
          scheduleDate: "2026-12-22",
          startTime: "09:00",
          endTime: "17:00",
          repeat: "none",
        })
      )
    );
    expect(createTarget).toBe("/portal/staff/schedule");
    const saved = await mustGet(
      "SELECT id FROM staff_schedule WHERE staff_id = ? AND schedule_date = '2026-12-22'",
      victim.staffId
    );

    const deleteTarget = await redirectTargetFor(() =>
      deleteStaffScheduleAction(formData({ id: String(saved.id) }))
    );
    expect(deleteTarget).toBe("/portal/staff/schedule");
    expect(await count("staff_schedule", "id = ?", String(saved.id))).toBe(0);
  });

  it("keeps a same-tenant custom Staff-schedule role create working", async () => {
    const editor = await makeStaffWithLogin(iid, "Schedule Editor");
    const victim = await makeStaffWithLogin(iid, "Sunshine Teacher");
    const role = await createRole(iid, "Scheduler", ["dashboard", "staff-schedule"]);
    expect(await setStaffAccountRole(iid, editor.staffId, String(role.id))).toBe("assigned");
    signIn(editor.accountId, "staff", editor.email);

    const { createStaffScheduleAction } = await import("@/lib/actions");
    const target = await redirectTargetFor(() =>
      createStaffScheduleAction(
        formData({
          staffId: victim.staffId,
          scheduleDate: "2026-12-23",
          startTime: "10:00",
          endTime: "18:00",
          repeat: "none",
        })
      )
    );

    expect(target).toBe("/portal/staff/schedule");
    expect(
      await count(
        "staff_schedule",
        "staff_id = ? AND schedule_date = '2026-12-23'",
        victim.staffId
      )
    ).toBe(1);
  });
});

describe("KID-2579 F-4: staff photo upload tenancy", () => {
  it("refuses a foreign owner before any storage work", async () => {
    const victim = await makeStaffWithLogin(iid, "Sunshine Teacher");
    signIn(foreignOwnerId, "owner", foreignOwnerEmail);

    const { uploadPhotoAction } = await import("@/lib/actions");
    const target = await redirectTargetFor(() =>
      uploadPhotoAction(
        formData({ entityType: "staff", entityId: victim.staffId })
      )
    );

    expect(target).toBe(TENANT_REFUSAL);
  });

  it("refuses a plain staff member targeting a colleague", async () => {
    const self = await makeStaffWithLogin(iid, "Sunshine Teacher");
    const colleague = await makeStaffWithLogin(iid, "Sunshine Colleague");
    signIn(self.accountId, "staff", self.email);

    const { uploadPhotoAction } = await import("@/lib/actions");
    const target = await redirectTargetFor(() =>
      uploadPhotoAction(formData({ entityType: "staff", entityId: colleague.staffId }))
    );

    expect(target).toBe(SCOPE);
  });

  it("keeps a same-tenant admin upload working and stores the private ref", async () => {
    const victim = await makeStaffWithLogin(iid, "Sunshine Teacher");
    for (const [key, value] of Object.entries({
      R2_ACCOUNT_ID: "acct-kid2579",
      R2_ACCESS_KEY_ID: "key-kid2579",
      R2_SECRET_ACCESS_KEY: "secret-kid2579-placeholder",
      R2_BUCKET: "kiddy-media-kid2579",
    })) {
      process.env[key] = value;
    }
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 200 })));
    signIn(ownerId, "owner", ownerEmail);

    const { uploadPhotoAction } = await import("@/lib/actions");
    const target = await redirectTargetFor(() =>
      uploadPhotoAction(
        formData({
          entityType: "staff",
          entityId: victim.staffId,
          file: new File([new Uint8Array(2048)], "teacher.jpg", { type: "image/jpeg" }),
        })
      )
    );

    expect(target).toBe("/portal/staff");
    const row = await mustGet("SELECT photo_url FROM staff WHERE id = ?", victim.staffId);
    expect(String(row.photo_url)).toContain(`r2-private:staff/${victim.staffId}/`);
  });
});
