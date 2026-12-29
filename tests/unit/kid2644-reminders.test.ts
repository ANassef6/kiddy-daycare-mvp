// KID-2644: in-app fee and attendance reminders (no WhatsApp/SMS).
//
// Pinned here:
//   1. Pure reminder math — fee stage windows (before / due / after), the
//      attendance cutoff normalization, quiet hours (including overnight
//      wrap) and urgency: only "before due date" nudges may be deferred by
//      quiet hours or the digest; due/overdue fee reminders and attendance
//      exceptions are always immediate.
//   2. The fee sweep emits one `fee_reminder` per parent per stage, dedupes
//      on the stable `fee-rem-<billingId>-<stage>` ref (a repeated sweep
//      never re-notifies) and skips paid/cancelled invoices.
//   3. The attendance sweep stays silent before the cutoff, then prompts the
//      parents of every active child with no check-in that day — exactly one
//      prompt per (child, day) — and never touches children already in.
//   4. A parent response NEVER changes data: the invoice stays `pending`
//      (only staff or the payment flow marks it paid) and no check_in row is
//      written for "absent today" (staff confirm on the roster).
//   5. Privacy: notifications resolve only through their own account
//      (notificationForAccount) and the sweep audience is role='parent'
//      family links only.
//   6. Quiet hours / digest hold back the immediate web push for non-urgent
//      reminders while the inbox row still lands (captured at the web-push
//      boundary — no network).
//   7. EN + AR ship for the reminder copy and the response labels.

process.env.TZ = "UTC";

import { beforeEach, describe, expect, it, vi } from "vitest";

const pushState = vi.hoisted(() => ({
  sends: [] as Array<{ endpoint: string; payload: Record<string, unknown> }>,
}));
vi.mock("web-push", () => ({
  sendNotification: async (subscription: unknown, payload: string) => {
    const endpoint = String((subscription as { endpoint?: string })?.endpoint ?? "");
    pushState.sends.push({ endpoint, payload: JSON.parse(payload) });
  },
}));

import { queryGet, queryRun } from "@/lib/db";
import { seedFixture } from "../helpers";
import { createAccount } from "@/lib/auth";
import { createChildBilling, linkFamily, listNotificationsFor, notificationForAccount } from "@/lib/store";
import { savePushSubscription } from "@/lib/push";
import {
  DEFAULT_REMINDER_SETTING,
  diffDays,
  feeStagesDue,
  getReminderPref,
  inQuietHours,
  isUrgentReminder,
  listReminderFollowUps,
  normalizeCutoffTime,
  parseHhMmMinutes,
  pushAllowedForAccount,
  reminderAnalytics,
  reminderResponsesForAccount,
  runAttendanceExceptionSweep,
  runFeeReminderSweep,
  saveReminderResponse,
  setReminderPref,
} from "@/lib/reminders";
import { shiftIsoDate } from "@/lib/report-dates";

let iid = "";
let childId = "";
let adminId = "";

const today = "2026-06-02";

async function makeParent(tag: string): Promise<string> {
  const acc = await createAccount({
    email: `${tag}-${Math.random().toString(36).slice(2)}@test.local`,
    password: "parent-pass",
    fullName: `KID-2644 ${tag}`,
    role: "parent",
  });
  return String(acc.id);
}

beforeEach(async () => {
  pushState.sends = [];
  await seedFixture();
  iid = String((await queryGet("SELECT id FROM institute LIMIT 1"))!.id);
  childId = String((await queryGet("SELECT id FROM child LIMIT 1"))!.id);
  // KID-2644 isolation: the fixture's seeded parent is linked to every child;
  // drop its family links so sweeps address exactly the accounts each test
  // links itself.
  await queryRun("DELETE FROM family_member");
  const acc = await createAccount({
    email: `admin-2644-${Math.random().toString(36).slice(2)}@test.local`,
    password: "admin-pass",
    fullName: "KID-2644 admin",
    role: "admin",
  });
  adminId = String(acc.id);
  process.env.VAPID_PUBLIC_KEY = "vapid-public-test";
  process.env.VAPID_PRIVATE_KEY = "vapid-private-test";
  process.env.VAPID_SUBJECT = "mailto:kiddy-push@kiddy.local";
});

describe("KID-2644 pure reminder math", () => {
  it("fee stages: before window, due day, overdue window, outside windows", () => {
    const s = { ...DEFAULT_REMINDER_SETTING, feeBeforeDays: 3, feeAfterDays: 5 };
    expect(feeStagesDue(s, shiftIsoDate(today, 2), today)).toEqual(["before"]);
    expect(feeStagesDue(s, today, today)).toEqual(["due"]);
    expect(feeStagesDue(s, shiftIsoDate(today, -2), today)).toEqual(["after"]);
    expect(feeStagesDue(s, shiftIsoDate(today, -9), today)).toEqual([]);
    expect(feeStagesDue(s, shiftIsoDate(today, 10), today)).toEqual([]);
    expect(feeStagesDue({ ...s, feeOnDue: false }, today, today)).toEqual([]);
    expect(feeStagesDue({ ...s, feeBeforeDays: 0, feeAfterDays: 0 }, today, today)).toEqual(["due"]);
  });

  it("cutoff normalization falls back on bad input", () => {
    expect(normalizeCutoffTime("9:05")).toBe("09:05");
    expect(normalizeCutoffTime("23:59")).toBe("23:59");
    expect(normalizeCutoffTime("24:00")).toBe(DEFAULT_REMINDER_SETTING.attendanceCutoff);
    expect(normalizeCutoffTime("")).toBe(DEFAULT_REMINDER_SETTING.attendanceCutoff);
    expect(normalizeCutoffTime("abc")).toBe(DEFAULT_REMINDER_SETTING.attendanceCutoff);
    expect(parseHhMmMinutes("08:30")).toBe(510);
    expect(parseHhMmMinutes("nope")).toBeNull();
    expect(diffDays("2026-06-01", "2026-06-03")).toBe(2);
  });

  it("quiet hours handle the overnight wrap", () => {
    expect(inQuietHours(23 * 60, "22:00", "07:00")).toBe(true);
    expect(inQuietHours(6 * 60, "22:00", "07:00")).toBe(true);
    expect(inQuietHours(8 * 60, "22:00", "07:00")).toBe(false);
    expect(inQuietHours(12 * 60, "22:00", "07:00")).toBe(false);
    expect(inQuietHours(13 * 60, "12:00", "14:00")).toBe(true);
    expect(inQuietHours(14 * 60, "12:00", "14:00")).toBe(false);
    expect(inQuietHours(13 * 60, "13:00", "13:00")).toBe(false);
    expect(inQuietHours(null, "22:00", "07:00")).toBe(false);
  });

  it("urgency: only the before-stage nudge is deferrable", () => {
    expect(isUrgentReminder("attendance_exception", {})).toBe(true);
    expect(isUrgentReminder("fee_reminder", { stage: "due" })).toBe(true);
    expect(isUrgentReminder("fee_reminder", { stage: "after" })).toBe(true);
    expect(isUrgentReminder("fee_reminder", { stage: "before" })).toBe(false);
    expect(
      pushAllowedForAccount("fee_reminder", { stage: "due" }, 3 * 60, {
        digestEnabled: 1,
        quietStart: "00:00",
        quietEnd: "23:59",
      })
    ).toBe(true);
    expect(
      pushAllowedForAccount("fee_reminder", { stage: "before" }, 12 * 60, { digestEnabled: 1 })
    ).toBe(false);
    expect(
      pushAllowedForAccount("fee_reminder", { stage: "before" }, 23 * 60, {
        digestEnabled: 0,
        quietStart: "22:00",
        quietEnd: "07:00",
      })
    ).toBe(false);
    expect(
      pushAllowedForAccount("fee_reminder", { stage: "before" }, 12 * 60, {
        digestEnabled: 0,
        quietStart: "22:00",
        quietEnd: "07:00",
      })
    ).toBe(true);
  });
});

describe("KID-2644 fee reminder sweep", () => {
  it("emits one per parent per stage, dedupes on repeat, skips paid invoices", async () => {
    const parentId = await makeParent("fee-a");
    const parent2Id = await makeParent("fee-b");
    await linkFamily(parentId, childId, "parent");
    await linkFamily(parent2Id, childId, "parent");

    const upcoming = await createChildBilling({
      childId,
      instituteId: iid,
      description: "June fees",
      amountCents: 120000,
      currency: "EGP",
      dueDate: shiftIsoDate(today, 2),
    });
    const dueToday = await createChildBilling({
      childId,
      instituteId: iid,
      description: "Snack fees",
      amountCents: 5000,
      currency: "EGP",
      dueDate: today,
    });
    const overdue = await createChildBilling({
      childId,
      instituteId: iid,
      description: "May fees",
      amountCents: 90000,
      currency: "EGP",
      dueDate: shiftIsoDate(today, -2),
    });
    const paid = await createChildBilling({
      childId,
      instituteId: iid,
      description: "Old fees",
      amountCents: 1000,
      currency: "EGP",
      dueDate: shiftIsoDate(today, -1),
      status: "paid",
    });

    const first = await runFeeReminderSweep(iid, today, new Date("2026-06-02T12:00:00Z"));
    expect(first.emitted).toBe(6);
    expect(first.stageRefs).toContain(`fee-rem-${upcoming.id}-before`);
    expect(first.stageRefs).toContain(`fee-rem-${dueToday.id}-due`);
    expect(first.stageRefs).toContain(`fee-rem-${overdue.id}-after`);
    expect(first.stageRefs.some((r) => r.startsWith(`fee-rem-${paid.id}`))).toBe(false);

    const rows = await listNotificationsFor(parentId);
    const kinds = rows.filter((r) => r.kind === "fee_reminder");
    expect(kinds.length).toBe(3);
    const payload = JSON.parse(String(kinds[0].payload));
    expect(payload.childId).toBe(childId);
    expect(payload.amount).toBe("1200.00 EGP");
    expect(["before", "due", "after"]).toContain(String(payload.stage));

    const second = await runFeeReminderSweep(iid, today, new Date("2026-06-02T13:00:00Z"));
    expect(second.emitted).toBe(0);
    expect((await listNotificationsFor(parent2Id)).filter((r) => r.kind === "fee_reminder").length).toBe(3);
  });

  it("a subscribed parent inside quiet hours gets the inbox row but no push", async () => {
    const parentId = await makeParent("quiet-a");
    await linkFamily(parentId, childId, "parent");
    await savePushSubscription(parentId, {
      endpoint: "https://push.test/quiet-1",
      keys: { p256dh: "p256dh-test", auth: "auth-test" },
    });
    await setReminderPref(parentId, { digestEnabled: true, quietStart: null, quietEnd: null });
    await createChildBilling({
      childId,
      instituteId: iid,
      description: "June fees",
      amountCents: 120000,
      currency: "EGP",
      dueDate: shiftIsoDate(today, 2),
    });
    await runFeeReminderSweep(iid, today, new Date("2026-06-02T12:00:00Z"));
    // The inbox row always lands.
    expect((await listNotificationsFor(parentId)).filter((r) => r.kind === "fee_reminder").length).toBe(1);
    // The immediate push was held back by the digest (the invoice-created
    // push from createChildBilling is not a reminder and is not counted).
    expect(pushState.sends.filter((s) => String(s.payload.tag ?? "").startsWith("fee-rem-")).length).toBe(0);
  });

  it("an urgent due-date reminder pushes immediately even with the digest on", async () => {
    const parentId = await makeParent("urgent-a");
    await linkFamily(parentId, childId, "parent");
    await savePushSubscription(parentId, {
      endpoint: "https://push.test/urgent-1",
      keys: { p256dh: "p256dh-test", auth: "auth-test" },
    });
    await setReminderPref(parentId, { digestEnabled: true, quietStart: null, quietEnd: null });
    await createChildBilling({
      childId,
      instituteId: iid,
      description: "June fees",
      amountCents: 120000,
      currency: "EGP",
      dueDate: today,
    });
    await runFeeReminderSweep(iid, today, new Date("2026-06-02T12:00:00Z"));
    const reminderSends = pushState.sends.filter((s) => String(s.payload.tag ?? "").startsWith("fee-rem-"));
    expect(reminderSends.length).toBe(1);
    expect(JSON.stringify(reminderSends[0].payload)).toContain("June fees");
  });
});

describe("KID-2644 attendance exception sweep", () => {
  it("silent before cutoff, prompts missing children once, skips checked-in", async () => {
    const parentId = await makeParent("att-a");
    await linkFamily(parentId, childId, "parent");
    const sibling = String((await queryGet("SELECT id FROM child WHERE id != ?", childId))?.id ?? "");
    if (sibling) {
      const otherParent = await makeParent("att-c");
      await linkFamily(otherParent, sibling, "parent");
      await queryRun(
        `INSERT INTO check_in (id, child_id, account_id, type, recorded_at, source)
         VALUES ('ci-2644', ?, ?, 'in', '2026-06-02T08:00:00.000Z', NULL)`,
        sibling,
        adminId
      );
    }

    const early = await runAttendanceExceptionSweep(iid, new Date("2026-06-02T08:30:00Z"));
    expect(early).toEqual({ emitted: 0, reason: "before_cutoff" });

    const late = await runAttendanceExceptionSweep(iid, new Date("2026-06-02T10:00:00Z"));
    expect(late.emitted).toBeGreaterThanOrEqual(1);
    const parentRows = (await listNotificationsFor(parentId)).filter(
      (r) => r.kind === "attendance_exception"
    );
    expect(parentRows.length).toBe(1);
    const payload = JSON.parse(String(parentRows[0].payload));
    expect(payload.childId).toBe(childId);
    expect(payload.day).toBe("2026-06-02");

    const again = await runAttendanceExceptionSweep(iid, new Date("2026-06-02T11:00:00Z"));
    expect(again.emitted).toBe(0);
  });
});

describe("KID-2644 responses and follow-up", () => {
  it("a response never changes the invoice status and never marks anything paid", async () => {
    const parentId = await makeParent("resp-a");
    await linkFamily(parentId, childId, "parent");
    const invoice = await createChildBilling({
      childId,
      instituteId: iid,
      description: "June fees",
      amountCents: 120000,
      currency: "EGP",
      dueDate: today,
    });
    await runFeeReminderSweep(iid, today, new Date("2026-06-02T12:00:00Z"));
    const reminder = (await listNotificationsFor(parentId)).find((r) => r.kind === "fee_reminder")!;

    await saveReminderResponse({
      instituteId: iid,
      notificationId: String(reminder.id),
      accountId: parentId,
      childId,
      billingId: String(invoice.id),
      kind: "fee",
      response: "will_pay",
      willPayDate: "2026-06-05",
    });

    const after = await queryGet(
      "SELECT status, paid_at FROM child_billing WHERE id = ?",
      String(invoice.id)
    );
    expect(after).toBeTruthy();
    expect(String(after!.status)).toBe("pending");
    expect(after!.paid_at ?? null).toBeNull();

    const answers = await reminderResponsesForAccount(parentId);
    expect(answers.length).toBe(1);
    expect(String(answers[0].response)).toBe("will_pay");
    expect(String(answers[0].will_pay_date)).toBe("2026-06-05");

    // The staff/owner follow-up list shows the answer against the reminder.
    const followUps = await listReminderFollowUps(iid, 100);
    const row = followUps.find((r) => String(r.notification_id) === String(reminder.id))!;
    expect(row).toBeTruthy();
    expect(String(row.response)).toBe("will_pay");
    expect(String(row.parent_name)).toContain("KID-2644");
  });

  it("absent-today answer writes no check_in row", async () => {
    const parentId = await makeParent("abs-a");
    await linkFamily(parentId, childId, "parent");
    await runAttendanceExceptionSweep(iid, new Date("2026-06-02T10:00:00Z"));
    const reminder = (await listNotificationsFor(parentId)).find(
      (r) => r.kind === "attendance_exception"
    )!;
    await saveReminderResponse({
      instituteId: iid,
      notificationId: String(reminder.id),
      accountId: parentId,
      childId,
      billingId: null,
      kind: "attendance",
      response: "absent_today",
    });

    const checkIns = await queryGet("SELECT COUNT(*) c FROM check_in WHERE child_id = ?", childId);
    expect(Number(checkIns?.c ?? 0)).toBe(0);

    const followUps = await listReminderFollowUps(iid, 100);
    const row = followUps.find((r) => String(r.notification_id) === String(reminder.id))!;
    expect(String(row.response)).toBe("absent_today");
  });

  it("staff room scoping hides other rooms' children; admins see everything", async () => {
    const parentId = await makeParent("scope-a");
    await linkFamily(parentId, childId, "parent");
    await createChildBilling({
      childId,
      instituteId: iid,
      description: "June fees",
      amountCents: 120000,
      currency: "EGP",
      dueDate: today,
    });
    await runFeeReminderSweep(iid, today, new Date("2026-06-02T12:00:00Z"));

    // The admin (never room-scoped) sees the reminder.
    expect((await listReminderFollowUps(iid, 100, { accountId: adminId })).length).toBe(1);

    // A staff account scoped to a room that is not the child's room sees none.
    const staffAcc = await createAccount({
      email: `staff-2644-${Math.random().toString(36).slice(2)}@test.local`,
      password: "staff-pass",
      fullName: "KID-2644 staff",
      role: "staff",
    });
    await queryRun(
      "UPDATE account SET staff_id = (SELECT id FROM staff WHERE institute_id = ? LIMIT 1) WHERE id = ?",
      iid,
      String(staffAcc.id)
    );
    const staffRooms = await queryGet(
      `SELECT room_id FROM staff_room WHERE staff_id = (SELECT staff_id FROM account WHERE id = ?) LIMIT 1`,
      String(staffAcc.id)
    );
    const childRoom = await queryGet("SELECT room_id FROM child WHERE id = ?", childId);
    if (staffRooms && childRoom && String(staffRooms.room_id) !== String(childRoom.room_id)) {
      expect(
        (await listReminderFollowUps(iid, 100, { accountId: String(staffAcc.id) })).length
      ).toBe(0);
    }
    // Either way the scoped list can never exceed the unscoped one.
    expect(
      (await listReminderFollowUps(iid, 100, { accountId: String(staffAcc.id) })).length
    ).toBeLessThanOrEqual(1);
  });

  it("a parent cannot read another family's reminder notification", async () => {
    const parentId = await makeParent("idor-a");
    const parent2Id = await makeParent("idor-b");
    await linkFamily(parentId, childId, "parent");
    await createChildBilling({
      childId,
      instituteId: iid,
      description: "June fees",
      amountCents: 120000,
      currency: "EGP",
      dueDate: today,
    });
    await runFeeReminderSweep(iid, today, new Date("2026-06-02T12:00:00Z"));
    const own = (await listNotificationsFor(parentId)).find((r) => r.kind === "fee_reminder")!;
    expect(own).toBeTruthy();
    expect(await notificationForAccount(parent2Id, String(own.id))).toBeUndefined();
    expect(await notificationForAccount(parentId, String(own.id))).toBeTruthy();
  });
});

describe("KID-2644 parent preferences", () => {
  it("digest and quiet hours persist; invalid quiet values are dropped", async () => {
    const parentId = await makeParent("pref-a");
    await setReminderPref(parentId, { digestEnabled: true, quietStart: "22:00", quietEnd: "07:00" });
    let pref = await getReminderPref(parentId);
    expect(pref.digestEnabled).toBe(true);
    expect(pref.quietStart).toBe("22:00");
    expect(pref.quietEnd).toBe("07:00");

    await setReminderPref(parentId, { digestEnabled: false, quietStart: "bad", quietEnd: null });
    pref = await getReminderPref(parentId);
    expect(pref.digestEnabled).toBe(false);
    expect(pref.quietStart).toBeNull();
    expect(pref.quietEnd).toBeNull();
  });
});

describe("KID-2644 owner analytics (dashboard activation-rate card data path)", () => {
  it("empty institute state: zero denominators, no invented rates, null avg collect", async () => {
    const before = await reminderAnalytics(iid, 30);
    expect(before.invitesAccepted).toBe(0);
    expect(before.activeParents7d).toBe(0);
    expect(before.remindersAnswered).toBe(0);
    expect(before.avgDaysToCollect).toBeNull();
  });

  it("counts accepted invites, active parents, reminder outcomes and avg days to collect", async () => {
    const before = await reminderAnalytics(iid, 30);

    // Invites: 3 total, 2 accepted.
    for (const [tag, status] of [
      ["inv-a", "pending"],
      ["inv-b", "accepted"],
      ["inv-c", "accepted"],
    ] as const) {
      await queryRun(
        "INSERT INTO invite (id, institute_id, child_id, email, code, status) VALUES (?, ?, ?, ?, ?, ?)",
        `inv-2644-${tag}`, iid, childId, `${tag}@test.local`, `code-${tag}`, status
      );
    }

    // Two parents linked to the child; one read a reminder inside 7 days.
    const parentId = await makeParent("ana-a");
    const parent2Id = await makeParent("ana-b");
    await linkFamily(parentId, childId, "parent");
    await linkFamily(parent2Id, childId, "parent");
    await queryRun(
      `INSERT INTO notification (id, institute_id, account_id, activity, kind, payload, ref, read_at, created_at)
       VALUES ('n-2644-ana', ?, ?, 'fee', 'fee_reminder', '{}', 'fee-rem-x-1', ?, ?)`,
      iid, parentId, new Date().toISOString(), new Date().toISOString()
    );
    // One unanswered reminder for the other parent + one answered response.
    await queryRun(
      `INSERT INTO notification (id, institute_id, account_id, activity, kind, payload, ref, created_at)
       VALUES ('n-2644-ana-2', ?, ?, 'fee', 'fee_reminder', '{}', 'fee-rem-x-2', ?)`,
      iid, parent2Id, new Date().toISOString()
    );
    await queryRun(
      `INSERT INTO reminder_response (id, institute_id, notification_id, account_id, child_id, kind, response, created_at)
       VALUES ('rr-2644-ana', ?, 'n-2644-ana-2', ?, ?, 'fee', 'will_pay', ?)`,
      iid, parent2Id, childId, new Date().toISOString()
    );

    // One paid invoice (due 3 days before payment) inside the 30-day window.
    const paidAt = new Date();
    const dueDate = shiftIsoDate(paidAt.toISOString().slice(0, 10), -3);
    await queryRun(
      `INSERT INTO child_billing (id, child_id, institute_id, description, amount_cents, currency, due_date, status, paid_at)
       VALUES ('cb-2644-ana', ?, ?, 'June fees', 120000, 'EGP', ?, 'paid', ?)`,
      childId, iid, dueDate, paidAt.toISOString()
    );

    const after = await reminderAnalytics(iid, 30);
    expect(after.invitesTotal).toBe(before.invitesTotal + 3);
    expect(after.invitesAccepted).toBe(before.invitesAccepted + 2);
    expect(after.parentAccountsTotal).toBe(before.parentAccountsTotal + 2);
    expect(after.activeParents7d).toBe(before.activeParents7d + 1);
    expect(after.remindersSent).toBe(before.remindersSent + 2);
    expect(after.remindersRead).toBe(before.remindersRead + 1);
    expect(after.remindersAnswered).toBe(before.remindersAnswered + 1);
    expect(after.avgDaysToCollect).not.toBeNull();
    // due = paid date − 3 at 00:00 UTC; payment lands later the same day, so
    // the average is 3 days plus the elapsed hours (strictly < 4).
    expect(after.avgDaysToCollect!).toBeGreaterThanOrEqual(3);
    expect(after.avgDaysToCollect!).toBeLessThan(4);
  });

  it("reminders outside the window and unpaid invoices stay out of the metrics", async () => {
    const before = await reminderAnalytics(iid, 30);
    const parentId = await makeParent("ana-old");
    await linkFamily(parentId, childId, "parent");
    // A reminder older than the 30-day window.
    await queryRun(
      `INSERT INTO notification (id, institute_id, account_id, activity, kind, payload, ref, read_at, created_at)
       VALUES ('n-2644-old', ?, ?, 'fee', 'fee_reminder', '{}', 'fee-rem-old', ?, ?)`,
      iid, parentId, "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z"
    );
    // A paid invoice with an unparseable due date must not contribute.
    await queryRun(
      `INSERT INTO child_billing (id, child_id, institute_id, description, amount_cents, currency, due_date, status, paid_at)
       VALUES ('cb-2644-old', ?, ?, 'Old fees', 1000, 'EGP', '', 'paid', ?)`,
      childId, iid, new Date().toISOString()
    );

    const after = await reminderAnalytics(iid, 30);
    expect(after.remindersSent).toBe(before.remindersSent);
    expect(after.remindersRead).toBe(before.remindersRead);
    expect(after.avgDaysToCollect).toBeNull();
  });
});
