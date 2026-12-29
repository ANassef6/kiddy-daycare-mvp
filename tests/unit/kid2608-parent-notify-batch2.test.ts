// KID-2608: parents receive in-app + web-push notifications for consents,
// activities (events) and observations, and the parent settings registry
// exposes a controllable row per channel for each of the three categories.
//
// Pinned here:
//   1. Consent creation (createConsents batch + legacy createConsent) emits
//      exactly one "consents" row per linked role='parent' account, with the
//      stable ref `consent-created-<id>` and a push deep link to that consent;
//      unrelated parents and staff never receive it.
//   2. Activity (event) creation emits one "activities" row: classroom-scoped
//      activities reach only that classroom's parents, center-wide ones reach
//      every parent in the daycare; the push opens the event anchor.
//   3. Observation creation emits one "observations" row for the child's
//      parents, with the observation title/body and a push deep link to the
//      parent learning surface.
//   4. Preferences gate each category per channel independently: an in-app
//      opt-out suppresses the row and its push; a push-only opt-out keeps the
//      row and silences the device.
//   5. The registry (NOTIFICATION_ACTIVITIES, PARENT_NOTIFICATION_ACTIVITIES,
//      settings labels, EN/AR dictionaries, ensureDefaultPushPrefs) includes
//      consents, activities and observations while keeping every existing
//      category intact.

process.env.TZ = "UTC";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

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
import { createAccount } from "@/lib/auth";
import {
  NOTIFICATION_ACTIVITIES,
  PARENT_NOTIFICATION_ACTIVITIES,
  createChild,
  createConsent,
  createConsents,
  createDaycare,
  createEvent,
  createObservation,
  createRoom,
  ensureDefaultPushPrefs,
  getNotificationPrefs,
  linkFamily,
  listNotificationsFor,
  notificationViewCopy,
  sendMessage,
} from "@/lib/store";
import { pushDeepUrl, savePushSubscription } from "@/lib/push";
import { parentNotificationHref } from "@/lib/notification-routes";
import { dictionaries, feedCopyFor, tr, type Locale } from "@/lib/i18n";
import { resetDb } from "../helpers";

const unique = (prefix: string): string =>
  `${prefix}-${Math.random().toString(36).slice(2, 10)}@test.local`;

let iid = "";
let ownerId = "";
let roomA = "";
let roomB = "";
let childA = "";
let childB = "";
let childAName = "";
let parentA = "";
let parentB = "";
let parentAEndpoint = "";
let parentBEndpoint = "";

async function rowsFor(accountId: string, activity: string): Promise<any[]> {
  return (await listNotificationsFor(accountId)).filter(
    (r) => String(r.activity) === activity
  );
}

async function disablePref(accountId: string, activity: string, channel: string): Promise<void> {
  await queryRun(
    `INSERT INTO notification_pref (account_id, activity, channel, enabled)
     VALUES (?, ?, ?, 0)`,
    accountId,
    activity,
    channel
  );
}

beforeEach(async () => {
  pushState.sends = [];
  await resetDb();

  const day = await createDaycare({
    name: "Batch Two Daycare",
    ownerEmail: unique("owner"),
    ownerPassword: "owner-pass-1",
    ownerFullName: "Ola Owner",
  });
  iid = day.instituteId;
  ownerId = day.ownerAccountId;

  const a = await createRoom(iid, "Toddlers");
  const b = await createRoom(iid, "Preschool", undefined, undefined, { bypassLimits: true });
  roomA = String(a.id);
  roomB = String(b.id);

  const ca = await createChild({
    instituteId: iid,
    firstName: "Ada",
    lastName: "Alpha",
    roomId: roomA,
  });
  const cb = await createChild({
    instituteId: iid,
    firstName: "Ben",
    lastName: "Beta",
    roomId: roomB,
  });
  childA = String(ca.id);
  childB = String(cb.id);
  childAName = "Ada Alpha";

  const pa = await createAccount({
    email: unique("parenta"),
    password: "parent-pass-1",
    fullName: "Pia Parent",
    role: "parent",
  });
  const pb = await createAccount({
    email: unique("parentb"),
    password: "parent-pass-1",
    fullName: "Paul Parent",
    role: "parent",
  });
  parentA = String(pa.id);
  parentB = String(pb.id);
  await linkFamily(parentA, childA, "parent");
  await linkFamily(parentB, childB, "parent");

  parentAEndpoint = `https://push.test/${unique("sub-a")}`;
  parentBEndpoint = `https://push.test/${unique("sub-b")}`;
  await savePushSubscription(parentA, {
    endpoint: parentAEndpoint,
    keys: { p256dh: "p256dh-a", auth: "auth-a" },
  });
  await savePushSubscription(parentB, {
    endpoint: parentBEndpoint,
    keys: { p256dh: "p256dh-b", auth: "auth-b" },
  });

  process.env.VAPID_PUBLIC_KEY = "vapid-public-test";
  process.env.VAPID_PRIVATE_KEY = "vapid-private-test";
  process.env.VAPID_SUBJECT = "mailto:kiddy-push@kiddy.local";
});

afterEach(() => {
  delete process.env.VAPID_PUBLIC_KEY;
  delete process.env.VAPID_PRIVATE_KEY;
  delete process.env.VAPID_SUBJECT;
});

describe("KID-2608 consent notifications", () => {
  it("createConsents notifies the child's parents in-app and by push", async () => {
    const [consent] = await createConsents({
      instituteId: iid,
      title: "Outdoor trip permission",
      body: "Please sign before Thursday.",
      childIds: [childA],
    });
    const ref = `consent-created-${String(consent.id)}`;

    const rows = await rowsFor(parentA, "consents");
    expect(rows).toHaveLength(1);
    expect(String(rows[0].kind)).toBe("consent");
    expect(String(rows[0].ref)).toBe(ref);
    expect(String(rows[0].institute_id)).toBe(iid);
    const payload = JSON.parse(String(rows[0].payload));
    expect(payload).toMatchObject({
      consentId: String(consent.id),
      childId: childA,
      childName: childAName,
      title: "Outdoor trip permission",
    });

    expect(await rowsFor(parentB, "consents")).toHaveLength(0);
    expect(await rowsFor(ownerId, "consents")).toHaveLength(0);

    expect(pushState.sends).toHaveLength(1);
    expect(pushState.sends[0].endpoint).toBe(parentAEndpoint);
    expect(pushState.sends[0].payload.url).toBe(`/child/consents#consent-${String(consent.id)}`);
    expect(String(pushState.sends[0].payload.tag)).toBe(ref);
    expect(pushState.sends[0].payload.title).toBe(
      `New consent request for ${childAName}`
    );
    expect(pushState.sends[0].payload.body).toBe("Outdoor trip permission");
  });

  it("legacy createConsent with a child also notifies (and without a child is a clean no-op)", async () => {
    const consent = await createConsent({
      instituteId: iid,
      title: "Photo permission",
      childId: childA,
    });
    expect(await rowsFor(parentA, "consents")).toHaveLength(1);
    expect(pushState.sends).toHaveLength(1);
    expect(pushState.sends[0].payload.url).toBe(
      `/child/consents#consent-${String(consent.id)}`
    );

    // Legacy general row with no child has no parent audience: no throw, no row.
    await createConsent({ instituteId: iid, title: "General notice" });
    expect(await rowsFor(parentA, "consents")).toHaveLength(1);
    expect(pushState.sends).toHaveLength(1);
  });
});

describe("KID-2608 activity (event) notifications", () => {
  it("classroom activities reach only that classroom's parents; center-wide reaches all", async () => {
    const classroomEvent = await createEvent({
      instituteId: iid,
      title: "Painting morning",
      eventDate: "2026-12-24",
      location: "Art room",
      description: "Bring an old shirt.",
      classroomId: roomA,
    });
    const ref = `event-created-${String(classroomEvent.id)}`;

    const rowsA = await rowsFor(parentA, "activities");
    expect(rowsA).toHaveLength(1);
    expect(String(rowsA[0].kind)).toBe("event");
    expect(String(rowsA[0].ref)).toBe(ref);
    const payload = JSON.parse(String(rowsA[0].payload));
    expect(payload).toMatchObject({
      eventId: String(classroomEvent.id),
      classroomId: roomA,
      title: "Painting morning",
      eventDate: "2026-12-24",
      location: "Art room",
    });
    expect(await rowsFor(parentB, "activities")).toHaveLength(0);

    expect(pushState.sends).toHaveLength(1);
    expect(pushState.sends[0].endpoint).toBe(parentAEndpoint);
    expect(pushState.sends[0].payload.url).toBe(
      `/child/events#event-${String(classroomEvent.id)}`
    );
    expect(pushState.sends[0].payload.title).toBe("New activity: Painting morning");
    expect(pushState.sends[0].payload.body).toBe("2026-12-24 · Art room");

    // Center-wide activity reaches every parent (and pushes to each device).
    const centreEvent = await createEvent({
      instituteId: iid,
      title: "Spring photo day",
      eventDate: "2027-03-10",
      classroomId: null,
    });
    expect(await rowsFor(parentA, "activities")).toHaveLength(2);
    expect(await rowsFor(parentB, "activities")).toHaveLength(1);
    expect(pushState.sends).toHaveLength(3);
    expect(pushState.sends.map((s) => s.endpoint)).toContain(parentBEndpoint);
    expect(String(pushState.sends[2].payload.tag)).toBe(
      `event-created-${String(centreEvent.id)}`
    );
  });
});

describe("KID-2608 observation notifications", () => {
  it("createObservation notifies the child's parents in-app and by push", async () => {
    const observation = await createObservation({
      instituteId: iid,
      childId: childA,
      accountId: ownerId,
      kind: "milestone",
      title: "Sharing with friends",
      body: "Ada shared the blocks with a classmate today.",
    });
    const ref = `observation-created-${String(observation.id)}`;

    const rows = await rowsFor(parentA, "observations");
    expect(rows).toHaveLength(1);
    expect(String(rows[0].kind)).toBe("observation");
    expect(String(rows[0].ref)).toBe(ref);
    const payload = JSON.parse(String(rows[0].payload));
    expect(payload).toMatchObject({
      observationId: String(observation.id),
      childId: childA,
      childName: childAName,
      title: "Sharing with friends",
    });
    expect(await rowsFor(parentB, "observations")).toHaveLength(0);

    expect(pushState.sends).toHaveLength(1);
    expect(pushState.sends[0].endpoint).toBe(parentAEndpoint);
    expect(pushState.sends[0].payload.url).toBe(
      `/child/learning#observation-${String(observation.id)}`
    );
    expect(pushState.sends[0].payload.title).toBe(
      `New observation for ${childAName}`
    );
    expect(pushState.sends[0].payload.body).toBe(
      "Sharing with friends — Ada shared the blocks with a classmate today."
    );
  });
});

describe("KID-2608 per-channel preference controls", () => {
  it("in-app opt-out suppresses both row and push; push-only opt-out keeps the row", async () => {
    await disablePref(parentA, "consents", "inapp");
    await disablePref(parentA, "activities", "push");
    await disablePref(parentA, "observations", "inapp");

    await createConsents({ instituteId: iid, title: "Suppressed consent", childIds: [childA] });
    await createEvent({
      instituteId: iid,
      title: "Silent device activity",
      eventDate: "2026-12-25",
      classroomId: roomA,
    });
    await createObservation({
      instituteId: iid,
      childId: childA,
      body: "Suppressed observation",
    });

    expect(await rowsFor(parentA, "consents")).toHaveLength(0);
    expect(await rowsFor(parentA, "activities")).toHaveLength(1);
    expect(await rowsFor(parentA, "observations")).toHaveLength(0);
    // Only the activity row survived; its push was opted out, so parent A's
    // endpoint never receives a send.
    expect(pushState.sends.map((s) => s.endpoint)).not.toContain(parentAEndpoint);
  });
});

describe("KID-2608 notification settings registry", () => {
  it("adds consents, activities and observations while keeping existing categories", () => {
    const all = NOTIFICATION_ACTIVITIES as readonly string[];
    const parent = PARENT_NOTIFICATION_ACTIVITIES as readonly string[];
    for (const key of ["consents", "activities", "observations"]) {
      expect(all).toContain(key);
      expect(parent).toContain(key);
    }
    for (const existing of [
      "messages",
      "daily_report",
      "newsfeed",
      "events",
      "attendance",
      "incidents",
      "billing",
    ]) {
      expect(all).toContain(existing);
      expect(parent).toContain(existing);
    }
    for (const key of parent) expect(all).toContain(key);
  });

  it("renders label keys on both settings pages and ships EN/AR copy", () => {
    const parentPage = readFileSync("app/child/settings/page.tsx", "utf8");
    const accountPage = readFileSync("app/portal/account/page.tsx", "utf8");
    for (const key of ["prefConsents", "prefActivities", "prefObservations"]) {
      expect(parentPage).toContain(`parent.${key}`);
    }
    for (const key of ["notifConsents", "notifActivities", "notifObservations"]) {
      expect(accountPage).toContain(`account.${key}`);
    }
    const keys = [
      "parent.prefConsents",
      "parent.prefActivities",
      "parent.prefObservations",
      "account.notifConsents",
      "account.notifActivities",
      "account.notifObservations",
      "feed.consentTitle",
      "feed.activityTitle",
      "feed.observationTitle",
    ];
    for (const key of keys) {
      for (const [locale, dict] of Object.entries(dictionaries) as [Locale, typeof dictionaries[Locale]][]) {
        const text = tr(dict, key);
        expect(text, `${locale} missing or empty for ${key}`).not.toBe("");
        expect(text, `${locale} key missing: ${key}`).not.toContain("MISSING:");
      }
    }
    const en = feedCopyFor("en");
    const ar = feedCopyFor("ar");
    expect(en.consentTitle("Ada")).toBe("New consent request for Ada");
    expect(ar.consentTitle("آدا")).toBe("طلب موافقة جديد لـ آدا");
    expect(en.activityTitle("Trip")).toBe("New activity: Trip");
    expect(ar.activityTitle("رحلة")).toBe("نشاط جديد: رحلة");
    expect(en.observationTitle("Ada")).toBe("New observation for Ada");
    expect(ar.observationTitle("آدا")).toBe("ملاحظة جديدة لـ آدا");
  });

  it("gives every new category a durable push row on subscription", async () => {
    await ensureDefaultPushPrefs(parentA);
    const prefs = await getNotificationPrefs(parentA);
    for (const activity of PARENT_NOTIFICATION_ACTIVITIES as readonly string[]) {
      const row = prefs.find(
        (p) => String(p.activity) === activity && String(p.channel) === "push"
      );
      expect(row, `missing push pref row for ${activity}`).toBeDefined();
      expect(Number(row!.enabled)).toBe(1);
    }
  });

  it("routes and renders the new kinds, and keeps existing categories working", async () => {
    expect(parentNotificationHref("consent", { consentId: "c1" })).toBe(
      "/child/consents#consent-c1"
    );
    expect(parentNotificationHref("event", { eventId: "e1" })).toBe(
      "/child/events#event-e1"
    );
    expect(parentNotificationHref("observation", { observationId: "o1" })).toBe(
      "/child/learning#observation-o1"
    );
    expect(pushDeepUrl("consent", { consentId: "c1" })).toBe("/child/consents#consent-c1");
    expect(pushDeepUrl("observation", { observationId: "o1" })).toBe(
      "/child/learning#observation-o1"
    );

    const observationPage = readFileSync("app/child/learning/page.tsx", "utf8");
    expect(observationPage).toContain("id={`observation-${o.id}`}");

    const copy = feedCopyFor("en");
    expect(notificationViewCopy("consent", { childName: "Ada", title: "Trip" }, copy)).toEqual({
      title: "New consent request for Ada",
      body: "Trip",
    });
    expect(
      notificationViewCopy(
        "event",
        { title: "Trip", eventDate: "2026-12-24", location: "Park", description: "Bring water" },
        copy
      )
    ).toEqual({
      title: "New activity: Trip",
      body: "2026-12-24 · Park",
      meta: "Bring water",
    });
    expect(
      notificationViewCopy(
        "observation",
        { childName: "Ada", title: "Sharing", body: "Shared blocks" },
        copy
      )
    ).toEqual({ title: "New observation for Ada", body: "Sharing — Shared blocks" });

    // Existing message notifications still flow through the same pipeline.
    const msg = await sendMessage({
      instituteId: iid,
      senderAccountId: ownerId,
      recipientAccountId: parentA,
      body: "Existing category regression",
    });
    const messageRows = await rowsFor(parentA, "messages");
    expect(messageRows.some((r) => String(r.ref) === `msg-${String(msg.id)}`)).toBe(true);
    expect(pushState.sends.some((s) => String(s.payload.tag) === `msg-${String(msg.id)}`)).toBe(
      true
    );
    expect(await queryGet("SELECT id FROM notification WHERE ref = ?", `msg-${String(msg.id)}`)).toBeDefined();
  });
});
