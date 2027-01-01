// KID-2660: homework becomes its own parent feature — per-child status
// (Done / Pending / No reply yet, last update wins, parents AND staff) and
// deadline reminders on the shared emitNotifications pipeline.
//
// Pinned here:
//   - the status write: last-update-wins upsert + append-only history trail,
//   - authorization: parent-type family links may write, view-only family
//     links may not, out-of-scope staff may not, foreign children never,
//   - center-wide homework resolves per child (missing row = no_reply),
//   - the reminder sweep: day-before + due-morning stages, deduped by ref,
//     done homework silent, no-due-date homework silent, quiet sweeps no-op,
//   - the view copy localizes per stage (due tomorrow / due today).
//
// The "assignment no longer broadcasts to the newsfeed" half is pinned in
// tests/unit/kid2482-recipient-surfaces.test.ts (KID-2482 homework suite).

process.env.TZ = "UTC";

import { beforeEach, describe, expect, it, vi } from "vitest";

import * as store from "@/lib/store";
import { createAccount } from "@/lib/auth";
import { queryGet } from "@/lib/db";
import { feedCopyFor } from "@/lib/i18n";
import { seedFixture } from "../helpers";

let iid = "";
let childId = "";
let otherChildId = "";
let ownerId = "";
let parentAccId = "";
let familyAccId = "";

beforeEach(async () => {
  await seedFixture();
  iid = String((await queryGet("SELECT id FROM institute LIMIT 1"))!.id);
  const child = (await queryGet("SELECT id FROM child WHERE first_name = 'Ella'"))!;
  childId = String(child.id);
  otherChildId = String(
    (await queryGet("SELECT id FROM child WHERE id != ? LIMIT 1", childId))!.id
  );
  ownerId = String((await queryGet("SELECT id FROM account WHERE role = 'owner' LIMIT 1"))!.id);
  const parentAcc = await createAccount({
    email: `kid2660-parent-${Math.random().toString(36).slice(2, 8)}@test.local`,
    password: "parent-pass",
    fullName: "KID-2660 Parent",
    role: "parent",
  });
  parentAccId = String(parentAcc.id);
  await store.linkFamily(parentAccId, childId, "parent");
  const familyAcc = await createAccount({
    email: `kid2660-family-${Math.random().toString(36).slice(2, 8)}@test.local`,
    password: "family-pass",
    fullName: "KID-2660 Family",
    role: "parent",
  });
  familyAccId = String(familyAcc.id);
  await store.linkFamily(familyAccId, childId, "family");
});

async function createHomework(opts: { title: string; childId?: string; dueDate?: string }): Promise<string> {
  const row = await store.createHomework({
    instituteId: iid,
    childId: opts.childId,
    title: opts.title,
    dueDate: opts.dueDate,
    accountId: ownerId,
  });
  return String(row.id);
}

async function homeworkNotifications(accountId: string): Promise<any[]> {
  return (await store.listNotificationsFor(accountId)).filter(
    (r: any) => String(r.activity) === "homework" && String(r.kind) === "reminder"
  );
}

describe("KID-2660 homework status", () => {
  it("starts at no_reply and a parent can set Done (last update wins, trail kept)", async () => {
    const hwId = await createHomework({ title: "KID2660 reading", childId });
    const hw = await store.listHomeworkForChild(childId);
    const mine = hw.find((r) => String(r.id) === hwId) as any;
    expect(mine).toBeTruthy();
    expect(mine.status).toBe("no_reply");

    await store.setHomeworkStatusForAccount({
      homeworkId: hwId,
      childId,
      status: "done",
      accountId: parentAccId,
      role: "parent",
    });
    const afterParent = (await store.listHomeworkForChild(childId)).find((r) => String(r.id) === hwId) as any;
    expect(afterParent.status).toBe("done");
    expect(afterParent.status_updated_by_role).toBe("parent");

    // Staff set Pending after — last update wins.
    await store.setHomeworkStatusForAccount({
      homeworkId: hwId,
      childId,
      status: "pending",
      accountId: ownerId,
      role: "owner",
    });
    const afterStaff = (await store.listHomeworkForChild(childId)).find((r) => String(r.id) === hwId) as any;
    expect(afterStaff.status).toBe("pending");
    expect(afterStaff.status_updated_by_role).toBe("staff");

    const history = await store.listHomeworkStatusHistory(hwId, childId);
    expect(history.map((r) => String(r.status))).toEqual(["pending", "done"]);
  });

  it("refuses a view-only family link, an out-of-scope write and an untargeted child", async () => {
    const hwId = await createHomework({ title: "KID2660 gated", childId });
    await expect(
      store.setHomeworkStatusForAccount({ homeworkId: hwId, childId, status: "done", accountId: familyAccId, role: "parent" })
    ).rejects.toThrow(/not a parent link/);
    // Staff of the same center but a foreign child: the child must actually be
    // targeted by the homework row.
    await expect(
      store.setHomeworkStatusForAccount({ homeworkId: hwId, childId: otherChildId, status: "done", accountId: ownerId, role: "owner" })
    ).rejects.toThrow(/not targeted/);
  });

  it("resolves center-wide homework per child (missing row = no_reply)", async () => {
    const hwId = await createHomework({ title: "KID2660 center-wide", dueDate: "2027-01-05" });
    await store.setHomeworkStatusForAccount({
      homeworkId: hwId,
      childId,
      status: "pending",
      accountId: parentAccId,
      role: "parent",
    });
    const rows = (await store.listHomeworkForChild(childId)).filter((r) => String(r.id) === hwId);
    expect(rows).toHaveLength(1);
    expect(String((rows[0] as any).status)).toBe("pending");

    const view = await store.homeworkStatusesForStaffView(iid, [{ id: hwId, child_id: null } as any]);
    const perChild = view.get(hwId)!;
    expect(perChild.length).toBeGreaterThan(1);
    const ella = perChild.find((s) => String(s.child_id) === childId) as any;
    const other = perChild.find((s) => String(s.child_id) !== childId) as any;
    expect(ella.status).toBe("pending");
    expect(other.status).toBe("no_reply");
  });
});

describe("KID-2660 homework reminder sweep", () => {
  it("sends day-before and due-morning reminders once, only while not done", async () => {
    const hwTomorrow = await createHomework({ title: "KID2660 tomorrow", childId, dueDate: "2027-01-02" });
    const hwToday = await createHomework({ title: "KID2660 today", childId, dueDate: "2027-01-01" });
    const hwNoDue = await createHomework({ title: "KID2660 no due", childId });

    const first = await store.runHomeworkReminderSweep(iid, new Date("2027-01-01T09:00:00.000Z"));
    // Ella's seeded parent account is linked too, so each stage fans out to
    // both parent links (the ref dedupe keeps it one per account per stage).
    expect(first.morning).toBeGreaterThanOrEqual(1);
    // The homework due 2027-01-02 gets its day-before reminder on 2027-01-01.
    expect(first.dayBefore).toBeGreaterThanOrEqual(1);

    const notes = await homeworkNotifications(parentAccId);
    const refs = notes.map((n) => String(n.ref)).sort();
    expect(refs).toContain(`hw-rem-${hwToday}-${childId}-morning`);
    expect(refs).toContain(`hw-rem-${hwTomorrow}-${childId}-day_before`);
    // No due date → never reminded.
    expect(refs.some((r) => r.startsWith(`hw-rem-${hwNoDue}`))).toBe(false);

    // Repeated sweep: deduped to silence (refs unique per stage).
    const second = await store.runHomeworkReminderSweep(iid, new Date("2027-01-01T14:00:00.000Z"));
    expect(second.morning).toBe(0);
    expect(second.dayBefore).toBe(0);

    // Marking Done stops the remaining stages.
    await store.setHomeworkStatusForAccount({
      homeworkId: hwTomorrow,
      childId,
      status: "done",
      accountId: parentAccId,
      role: "parent",
    });
    const third = await store.runHomeworkReminderSweep(iid, new Date("2027-01-02T09:00:00.000Z"));
    expect(third.dayBefore).toBe(0);
    expect(third.morning).toBe(0);
    const notesAfter = await homeworkNotifications(parentAccId);
    expect(notesAfter.some((n) => String(n.ref) === `hw-rem-${hwTomorrow}-${childId}-morning`)).toBe(false);
  });

  it("renders localized view copy per stage", async () => {
    const hwId = await createHomework({ title: "KID2660 copy", childId, dueDate: "2027-01-01" });
    await store.runHomeworkReminderSweep(iid, new Date("2027-01-01T09:00:00.000Z"));
    const notes = await homeworkNotifications(parentAccId);
    expect(notes.length).toBe(1);
    const payload = JSON.parse(String(notes[0].payload));
    const copy = feedCopyFor("en");
    const view = store.notificationViewCopy("reminder", payload, copy);
    expect(view.title).toContain("due today");
    expect(view.body).toContain("KID2660 copy");
    const hwId2 = await createHomework({ title: "KID2660 copy2", childId, dueDate: "2027-01-02" });
    await store.runHomeworkReminderSweep(iid, new Date("2027-01-01T09:00:00.000Z"));
    const notes2 = (await homeworkNotifications(parentAccId)).filter(
      (n) => JSON.parse(String(n.payload)).homeworkId === hwId2
    );
    const view2 = store.notificationViewCopy("reminder", JSON.parse(String(notes2[0].payload)), copy);
    expect(view2.title).toContain("due tomorrow");
    expect(hwId).toBeTruthy();
  });
});
