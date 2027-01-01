// KID-2647: push delivery-failure ledger + analytics (child of KID-2644).
//
// Pinned here:
//   1. Every real web-push send attempt (per account subscription) lands one
//      `push_delivery` row with its outcome and a short failure reason —
//      delivered, failed transport error, stale 404/410 subscription, and
//      the missing-VAPID skip (the parent was subscribed; hiding that would
//      overstate the delivery rate).
//   2. Recording is best-effort: a ledger write failure is logged and never
//      breaks or changes the push itself.
//   3. Accounts with no subscription or a push opt-out are NOT attempts and
//      get no rows — no invented denominators.
//   4. The ledger rows carry the emitting institute (wired through
//      emitNotifications), and aggregation scopes to the reminder kinds and
//      the window: the analytics failure rate is failed/attempted, NULL when
//      nothing was attempted in the period.

process.env.TZ = "UTC";

import { beforeEach, describe, expect, it, vi } from "vitest";

// The default sender goes to the network; the suite pins it to a no-op so
// emitNotifications' wired fan-out records a delivered row.
vi.mock("web-push", () => ({
  sendNotification: async () => {},
}));

import { queryAll, queryGet, queryRun, uid } from "@/lib/db";
import { seedFixture } from "../helpers";
import { createAccount } from "@/lib/auth";
import { emitNotifications } from "@/lib/store";
import { savePushSubscription, sendPushToAccounts, type PushSender } from "@/lib/push";
import { reminderAnalytics, reminderPushDeliveryStats } from "@/lib/reminders";

let iid = "";

async function makeAccount(role: "parent" | "admin"): Promise<string> {
  const acc = await createAccount({
    email: `kid2647-${role}-${Math.random().toString(36).slice(2)}@test.local`,
    password: "pass",
    fullName: "KID-2647",
    role,
  });
  return String(acc.id);
}

function senderAlwaysDelivers(): PushSender {
  return async () => {};
}

function senderFailsWith(err: unknown): PushSender {
  return async () => {
    throw err;
  };
}

beforeEach(async () => {
  await seedFixture();
  iid = String((await queryGet("SELECT id FROM institute LIMIT 1"))!.id);
  process.env.VAPID_PUBLIC_KEY = "vapid-public-test";
  process.env.VAPID_PRIVATE_KEY = "vapid-private-test";
  process.env.VAPID_SUBJECT = "mailto:kiddy-push@kiddy.local";
});

describe("KID-2647 push delivery recording", () => {
  it("records one delivered row per subscription with the attempt ordinal", async () => {
    const accountId = await makeAccount("parent");
    await savePushSubscription(accountId, {
      endpoint: "https://push.test/a-1",
      keys: { p256dh: "k", auth: "a" },
    });
    await savePushSubscription(accountId, {
      endpoint: "https://push.test/a-2",
      keys: { p256dh: "k", auth: "a" },
    });
    const delivered = await sendPushToAccounts([accountId], {
      instituteId: iid,
      activity: "billing",
      kind: "fee_reminder",
      payload: { childName: "Kid" },
      ref: "fee-rem-b1-before",
    }, { sender: senderAlwaysDelivers() });
    expect(delivered).toBe(2);
    const rows = await queryAll(
      "SELECT * FROM push_delivery WHERE account_id = ? ORDER BY attempt",
      accountId
    );
    expect(rows.length).toBe(2);
    expect(rows.map((r) => String(r.attempt))).toEqual(["1", "2"]);
    for (const row of rows) {
      expect(String(row.outcome)).toBe("delivered");
      expect(String(row.institute_id)).toBe(iid);
      expect(String(row.kind)).toBe("fee_reminder");
      expect(String(row.activity)).toBe("billing");
      expect(String(row.ref)).toBe("fee-rem-b1-before");
      expect(row.last_error).toBeNull();
    }
  });

  it("records failed rows with a short error and never throws", async () => {
    const accountId = await makeAccount("parent");
    await savePushSubscription(accountId, {
      endpoint: "https://push.test/fail-1",
      keys: { p256dh: "k", auth: "a" },
    });
    const delivered = await sendPushToAccounts([accountId], {
      instituteId: iid,
      activity: "billing",
      kind: "fee_reminder",
      payload: {},
      ref: "fee-rem-b2-due",
    }, { sender: senderFailsWith(new Error("vendor 500 boom")) });
    expect(delivered).toBe(0);
    const rows = await queryAll(
      "SELECT * FROM push_delivery WHERE account_id = ?",
      accountId
    );
    expect(rows.length).toBe(1);
    expect(String(rows[0].outcome)).toBe("failed");
    expect(String(rows[0].last_error)).toContain("vendor 500 boom");
  });

  it("records a stale 404/410 subscription as failed and still deletes the row", async () => {
    const accountId = await makeAccount("parent");
    await savePushSubscription(accountId, {
      endpoint: "https://push.test/stale-1",
      keys: { p256dh: "k", auth: "a" },
    });
    await sendPushToAccounts([accountId], {
      instituteId: iid,
      activity: "attendance",
      kind: "attendance_exception",
      payload: {},
      ref: "att-rem-c1-d1",
    }, { sender: senderFailsWith(Object.assign(new Error("gone"), { statusCode: 410 })) });
    const sub = await queryGet(
      "SELECT id FROM push_subscription WHERE endpoint = 'https://push.test/stale-1'"
    );
    expect(sub).toBeUndefined();
    const rows = await queryAll(
      "SELECT outcome, last_error FROM push_delivery WHERE account_id = ?",
      accountId
    );
    expect(rows.length).toBe(1);
    expect(String(rows[0].outcome)).toBe("failed");
    expect(String(rows[0].last_error)).toContain("410");
  });

  it("records vapid_not_configured as a failed attempt when keys are missing", async () => {
    const accountId = await makeAccount("parent");
    await savePushSubscription(accountId, {
      endpoint: "https://push.test/novapid-1",
      keys: { p256dh: "k", auth: "a" },
    });
    delete process.env.VAPID_PUBLIC_KEY;
    delete process.env.VAPID_PRIVATE_KEY;
    const delivered = await sendPushToAccounts([accountId], {
      instituteId: iid,
      activity: "billing",
      kind: "fee_reminder",
      payload: {},
      ref: "fee-rem-b3-after",
    }, { sender: senderAlwaysDelivers() });
    expect(delivered).toBe(0);
    const rows = await queryAll(
      "SELECT outcome, last_error FROM push_delivery WHERE account_id = ?",
      accountId
    );
    expect(rows.length).toBe(1);
    expect(String(rows[0].outcome)).toBe("failed");
    expect(String(rows[0].last_error)).toBe("vapid_not_configured");
  });

  it("no rows for accounts without a subscription or with push disabled", async () => {
    const noSub = await makeAccount("parent");
    const optedOut = await makeAccount("parent");
    await savePushSubscription(optedOut, {
      endpoint: "https://push.test/optout-1",
      keys: { p256dh: "k", auth: "a" },
    });
    await queryRun(
      `INSERT INTO notification_pref (account_id, activity, channel, enabled)
       VALUES (?, 'billing', 'push', 0)`,
      optedOut
    );
    const delivered = await sendPushToAccounts([noSub, optedOut], {
      instituteId: iid,
      activity: "billing",
      kind: "fee_reminder",
      payload: {},
      ref: "fee-rem-b4-before",
    }, { sender: senderAlwaysDelivers() });
    expect(delivered).toBe(0);
    const rows = await queryAll("SELECT COUNT(*) c FROM push_delivery");
    expect(Number(rows[0].c)).toBe(0);
  });

  it("a ledger failure never breaks the push fan-out", async () => {
    const accountId = await makeAccount("parent");
    await savePushSubscription(accountId, {
      endpoint: "https://push.test/ledger-1",
      keys: { p256dh: "k", auth: "a" },
    });
    await queryRun("DROP TABLE push_delivery");
    const delivered = await sendPushToAccounts([accountId], {
      instituteId: iid,
      activity: "billing",
      kind: "fee_reminder",
      payload: {},
      ref: "fee-rem-b5-before",
    }, { sender: senderAlwaysDelivers() });
    expect(delivered).toBe(1);
  });

  it("emitNotifications wires the emitting institute into the ledger", async () => {
    const accountId = await makeAccount("parent");
    await savePushSubscription(accountId, {
      endpoint: "https://push.test/emit-1",
      keys: { p256dh: "k", auth: "a" },
    });
    await emitNotifications({
      instituteId: iid,
      accountIds: [accountId],
      activity: "billing",
      kind: "fee_reminder",
      payload: { childName: "Kid" },
      ref: `fee-rem-e1-${uid()}`,
    });
    const rows = await queryAll(
      "SELECT institute_id, kind, outcome FROM push_delivery WHERE account_id = ?",
      accountId
    );
    expect(rows.length).toBe(1);
    expect(String(rows[0].institute_id)).toBe(iid);
    expect(String(rows[0].outcome)).toBe("delivered");
  });
});

describe("KID-2647 push delivery aggregation", () => {
  it("rates failed/attempted for the reminder kinds inside the window", async () => {
    const accountId = await makeAccount("parent");
    await savePushSubscription(accountId, {
      endpoint: "https://push.test/agg-1",
      keys: { p256dh: "k", auth: "a" },
    });
    // One delivered reminder attempt + one failed one (two subscriptions).
    await savePushSubscription(accountId, {
      endpoint: "https://push.test/agg-2",
      keys: { p256dh: "k", auth: "a" },
    });
    await queryRun(
      `INSERT INTO push_delivery
         (id, institute_id, account_id, activity, kind, ref, attempt, outcome, created_at)
       VALUES (?, ?, ?, 'billing', 'fee_reminder', 'fee-rem-x1-before', 1, 'delivered', ?)`,
      uid(),
      iid,
      accountId,
      new Date().toISOString()
    );
    await queryRun(
      `INSERT INTO push_delivery
         (id, institute_id, account_id, activity, kind, ref, attempt, outcome, last_error, created_at)
       VALUES (?, ?, ?, 'billing', 'fee_reminder', 'fee-rem-x1-before', 2, 'failed', 'vendor 500', ?)`,
      uid(),
      iid,
      accountId,
      new Date().toISOString()
    );
    // Out of scope: other kind, other institute, outside the window.
    await queryRun(
      "INSERT INTO institute (id, name) VALUES ('other-institute', 'Other Center')"
    );
    await queryRun(
      `INSERT INTO push_delivery
         (id, institute_id, account_id, activity, kind, ref, attempt, outcome, created_at)
       VALUES (?, ?, ?, 'messages', 'announcement', 'ann-x', 1, 'failed', ?)`,
      uid(),
      iid,
      accountId,
      new Date().toISOString()
    );
    await queryRun(
      `INSERT INTO push_delivery
         (id, institute_id, account_id, activity, kind, ref, attempt, outcome, created_at)
       VALUES (?, 'other-institute', ?, 'billing', 'fee_reminder', 'fee-rem-o', 1, 'failed', ?)`,
      uid(),
      accountId,
      new Date().toISOString()
    );
    await queryRun(
      `INSERT INTO push_delivery
         (id, institute_id, account_id, activity, kind, ref, attempt, outcome, created_at)
       VALUES (?, ?, ?, 'billing', 'fee_reminder', 'fee-rem-old', 1, 'failed', ?)`,
      uid(),
      iid,
      accountId,
      new Date(Date.now() - 40 * 86400000).toISOString()
    );

    const stats = await reminderPushDeliveryStats(iid, 30);
    expect(stats.attempts).toBe(2);
    expect(stats.failures).toBe(1);
    expect(stats.failureRate).toBeCloseTo(0.5);

    const analytics = await reminderAnalytics(iid, 30);
    expect(analytics.pushDeliveryAttempts).toBe(2);
    expect(analytics.pushDeliveryFailures).toBe(1);
  });

  it("a quiet period has no attempts and a NULL rate, not a perfect rate", async () => {
    const stats = await reminderPushDeliveryStats(iid, 30);
    expect(stats.attempts).toBe(0);
    expect(stats.failures).toBe(0);
    expect(stats.failureRate).toBeNull();
    const analytics = await reminderAnalytics(iid, 30);
    expect(analytics.pushDeliveryAttempts).toBe(0);
    expect(analytics.pushDeliveryFailures).toBe(0);
  });
});
