// KID-2640 founder scope addition (2026-12-29): manual child check-in and
// check-out must notify the child's parents (in-app Notifications bell + push),
// on every manual path (web action + mobile route both call registerCheckInOut).
//
// Pinned here:
//   1. A manual check-in / check-out inserts a durable `notification` row for
//      every linked parent account with kind check_in / check_out, activity
//      attendance, payload { childId, childName, at, source: "manual" }.
//   2. The payload renders localized title/body via notificationViewCopy and
//      routes to /child/<id>#attendance.
//   3. The dated-minute ref dedupes a retry, a moved time or new day emits
//      fresh.
//   4. The same emission rides push (web-push subscription shown here; native
//      FCM/APNs dual-stack is covered by kid2640-native-push.test.ts).
//   5. Attendance push opt-out suppresses push, not the in-app row.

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

import { createAccount } from "@/lib/auth";
import { queryGet, queryRun } from "@/lib/db";
import { feedCopyFor } from "@/lib/i18n";
import { savePushSubscription } from "@/lib/push";
import {
  linkFamily,
  listNotificationsFor,
  notificationViewCopy,
  registerCheckInOut,
} from "@/lib/store";
import { seedFixture } from "../helpers";

let iid = "";
let childId = "";
let childName = "";
let parentA = "";
let parentB = "";

async function makeParent(tag: string): Promise<string> {
  const acc = await createAccount({
    email: `kid2640-parent-${tag}-${Math.random().toString(36).slice(2, 8)}@test.local`,
    password: "pass",
    fullName: `KID-2640 Parent ${tag}`,
    role: "parent",
  });
  await linkFamily(String(acc.id), childId, "parent");
  return String(acc.id);
}

async function manualRows(accountId: string, kind?: string): Promise<any[]> {
  const rows = await listNotificationsFor(accountId);
  return rows.filter(
    (r) =>
      (String(r.kind) === "check_in" || String(r.kind) === "check_out") &&
      (!kind || String(r.kind) === kind)
  );
}

beforeEach(async () => {
  pushState.sends = [];
  await seedFixture();
  const child = (await queryGet(
    "SELECT id, institute_id, first_name, last_name FROM child WHERE first_name = 'Ella'"
  ))!;
  childId = String(child.id);
  iid = String(child.institute_id);
  childName = `${child.first_name} ${child.last_name}`;
  parentA = await makeParent("a");
  parentB = await makeParent("b");
  process.env.VAPID_PUBLIC_KEY = "vapid-public-test";
  process.env.VAPID_PRIVATE_KEY = "vapid-private-test";
  process.env.VAPID_SUBJECT = "mailto:kiddy-push@kiddy.local";
});

describe("KID-2640 manual check-in parent notification", () => {
  it("notifies every linked parent in-app and via push with the attendance deep link", async () => {
    const endpoint = "https://push.test/kid2640-parent-a";
    await savePushSubscription(parentA, {
      endpoint,
      keys: { p256dh: "p256dh-test", auth: "auth-test" },
    });

    const { row } = await registerCheckInOut({
      childId,
      accountId: parentA,
      type: "in",
      at: new Date("2026-11-11T10:00:00.000Z"),
    });
    expect(String(row.type)).toBe("in");

    const expectedRef = `manual-checkin-${childId}-2026-11-11-10:00`;
    for (const parentId of [parentA, parentB]) {
      const rows = await manualRows(parentId, "check_in");
      expect(rows).toHaveLength(1);
      expect(String(rows[0].activity)).toBe("attendance");
      expect(String(rows[0].ref)).toBe(expectedRef);
      expect(String(rows[0].institute_id)).toBe(iid);
      const payload = JSON.parse(String(rows[0].payload));
      expect(payload).toMatchObject({
        childId,
        childName,
        at: "2026-11-11T10:00:00.000Z",
        source: "manual",
      });
    }

    // Push rides the same emission: one push to the subscribed parent only.
    expect(pushState.sends).toHaveLength(1);
    expect(pushState.sends[0].endpoint).toBe(endpoint);
    const viewEn = notificationViewCopy(
      "check_in",
      { childId, childName, at: "2026-11-11T10:00:00.000Z" },
      feedCopyFor("en")
    );
    expect(viewEn.title).toBe(`${childName} checked in`);
    expect(viewEn.body).toContain("Check-in recorded at");
    expect(pushState.sends[0].payload.title).toBe(viewEn.title);
    expect(pushState.sends[0].payload.url).toBe(`/child/${childId}#attendance`);
    expect(pushState.sends[0].payload.tag).toBe(expectedRef);

    // Arabic copy localizes from the same payload.
    const viewAr = notificationViewCopy(
      "check_in",
      { childId, childName, at: "2026-11-11T10:00:00.000Z" },
      feedCopyFor("ar")
    );
    expect(viewAr.title).toContain(childName);
    expect(viewAr.title).toContain("حضور");
    expect(viewAr.body).toContain("سُجّل الحضور");
  });

  it("sends a check_out notification for a manual check-out", async () => {
    await registerCheckInOut({
      childId,
      accountId: parentA,
      type: "in",
      at: new Date("2026-11-11T08:00:00.000Z"),
    });
    await registerCheckInOut({
      childId,
      accountId: parentA,
      type: "out",
      at: new Date("2026-11-11T15:30:00.000Z"),
    });
    const outRows = await manualRows(parentB, "check_out");
    expect(outRows).toHaveLength(1);
    expect(String(outRows[0].ref)).toBe(
      `manual-checkout-${childId}-2026-11-11-15:30`
    );
    const payload = JSON.parse(String(outRows[0].payload));
    const viewEn = notificationViewCopy("check_out", payload, feedCopyFor("en"));
    expect(viewEn.title).toBe(`${childName} checked out`);
    expect(viewEn.body).toContain("Check-out recorded at");
    const viewAr = notificationViewCopy("check_out", payload, feedCopyFor("ar"));
    expect(viewAr.title).toContain("انصراف");
    expect(viewAr.body).toContain("سُجّل الانصراف");
  });

  it("dedupes a same-minute retry and emits fresh for a changed time or new day", async () => {
    await registerCheckInOut({
      childId,
      accountId: parentA,
      type: "out",
      at: new Date("2026-11-11T15:30:00.000Z"),
    });
    expect(await manualRows(parentB, "check_out")).toHaveLength(1);

    // Same minute retry (in-place update): same ref, no duplicate row/push.
    await registerCheckInOut({
      childId,
      accountId: parentA,
      type: "out",
      at: new Date("2026-11-11T15:30:59.000Z"),
    });
    expect(await manualRows(parentB, "check_out")).toHaveLength(1);
    expect(pushState.sends.filter((s) => s.endpoint.includes("kid2640"))).toHaveLength(0);

    // Changed time: fresh ref.
    await registerCheckInOut({
      childId,
      accountId: parentA,
      type: "out",
      at: new Date("2026-11-11T16:45:00.000Z"),
    });
    expect(await manualRows(parentB, "check_out")).toHaveLength(2);

    // New day, same clock minute: fresh ref.
    await registerCheckInOut({
      childId,
      accountId: parentA,
      type: "out",
      at: new Date("2026-11-12T16:45:00.000Z"),
    });
    expect(await manualRows(parentB, "check_out")).toHaveLength(3);
  });

  it("honors the attendance push opt-out while keeping the in-app row", async () => {
    await savePushSubscription(parentA, {
      endpoint: "https://push.test/kid2640-optout",
      keys: { p256dh: "p256dh-test", auth: "auth-test" },
    });
    await queryRun(
      `INSERT INTO notification_pref (account_id, activity, channel, enabled)
       VALUES (?, 'attendance', 'push', 0)`,
      parentA
    );
    await registerCheckInOut({
      childId,
      accountId: parentB,
      type: "in",
      at: new Date("2026-11-11T09:15:00.000Z"),
    });
    expect(await manualRows(parentA, "check_in")).toHaveLength(1);
    expect(pushState.sends).toHaveLength(0);
  });
});
