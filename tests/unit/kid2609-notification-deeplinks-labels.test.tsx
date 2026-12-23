// KID-2609: notification click-through + settings channel labels.
//
// Pinned here:
//   1. Every durable notification kind maps to its related entity on the
//      parent surface (consents, activities/events, observations, incidents,
//      messages, newsfeed, surveys, closures, attendance, billing, support).
//   2. The staff portal counterpart never returns null, so every portal
//      notification row is clickable too.
//   3. Push deep links choose the parent or staff surface by recipient role,
//      and the service worker keeps the absolute deep link when a push is
//      opened from the mobile notification drawer.
//   4. The notification open route redirects by role and marks the row read.
//   5. The notification center links the whole row body, not only the title.
//   6. The notification settings tables label every toggle cell per channel
//      (EN + AR) and explain the three parent boxes (Email / In-app / Push).

import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";

const mockState = vi.hoisted(() => ({
  cookies: {} as Record<string, string>,
}));

vi.mock("next/headers", () => ({
  cookies: () => ({
    get: (name: string) =>
      mockState.cookies[name] ? { name, value: mockState.cookies[name] } : undefined,
  }),
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    style,
  }: {
    href: string;
    children: React.ReactNode;
    style?: React.CSSProperties;
  }) => (
    <a href={href} style={style}>
      {children}
    </a>
  ),
}));
vi.mock("@/lib/actions", () => ({
  markNotificationReadAction: async () => ({ ok: true, unread: 0 }),
}));

import { createAccount, sessionCookieHeader, type Session } from "@/lib/auth";
import { queryGet, queryRun, uid } from "@/lib/db";
import {
  isParentSurfaceRole,
  parentNotificationHref,
  staffNotificationHref,
} from "@/lib/notification-routes";
import { pushDeepUrl } from "@/lib/push";
import { dictionaries, tr, type Locale } from "@/lib/i18n";
import { emitNotifications, listNotificationsFor } from "@/lib/store";
import NotificationsCenter from "@/components/NotificationsCenter";
import { resetDb } from "../helpers";

const unique = (prefix: string): string =>
  `${prefix}-${Math.random().toString(36).slice(2, 10)}@test.local`;

async function account(role: string): Promise<string> {
  const row = await createAccount({
    email: unique(role),
    password: "pass-12345",
    fullName: `${role} Tester`,
    role,
  });
  return String(row.id);
}

async function signIn(accountId: string, role: string): Promise<void> {
  const session: Session = {
    accountId,
    role,
    email: `${role}@test.local`,
    emailConfirmed: true,
  };
  const cookie = sessionCookieHeader(session)["Set-Cookie"].split(";")[0]!;
  mockState.cookies = { kiddy_sess: cookie.split("=").slice(1).join("=") };
}

async function insertNotification(
  accountId: string,
  kind: string,
  payload: Record<string, unknown>
): Promise<string> {
  const id = uid();
  await queryRun(
    `INSERT INTO notification (id, institute_id, account_id, activity, kind, payload, ref)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id,
    null,
    accountId,
    "attendance",
    kind,
    JSON.stringify(payload),
    `ref-${id}`
  );
  return id;
}

async function open(id: string): Promise<Response> {
  const { GET } = await import("@/app/api/notifications/open/route");
  return GET(
    new NextRequest(`https://kiddy.example/api/notifications/open?id=${encodeURIComponent(id)}`)
  );
}

const PARENT_KINDS = [
  "message",
  "announcement",
  "newsfeed",
  "newsfeed_post",
  "daily_report",
  "invoice_created",
  "billing",
  "bus_on",
  "bus_off",
  "check_in",
  "check_out",
  "attendance",
  "consent",
  "consent_request",
  "consent_created",
  "consent_response",
  "incident",
  "incident_created",
  "incident_acknowledged",
  "accident",
  "event",
  "event_created",
  "activity",
  "activity_created",
  "observation",
  "observation_created",
  "form",
  "form_created",
  "survey",
  "closing_created",
  "closing_updated",
  "closing_cancelled",
  "pickup_time",
  "auto_checkout",
  "chatwoot_message",
  "test",
] as const;

const SAMPLE_PAYLOAD = {
  childId: "child-1",
  threadId: "thread-1",
  postId: "post-1",
  consentId: "consent-1",
  batchId: "batch-1",
  incidentId: "incident-1",
  eventId: "event-1",
  observationId: "observation-1",
  formId: "form-1",
  staffId: "staff-1",
  deepLink: "/platform/daycares/1/billing",
};

beforeEach(async () => {
  mockState.cookies = {};
  await resetDb();
});

describe("KID-2609 parent notification routes", () => {
  it("deep-links consent, activity, observation and every other category to its entity", () => {
    expect(parentNotificationHref("consent", { consentId: "c1" })).toBe(
      "/child/consents#consent-c1"
    );
    expect(parentNotificationHref("consent_request", {})).toBe("/child/consents");
    expect(parentNotificationHref("consent_response", { consentId: "c1" })).toBe(
      "/child/consents#consent-c1"
    );
    expect(parentNotificationHref("event", { eventId: "e1" })).toBe(
      "/child/events#event-e1"
    );
    expect(parentNotificationHref("activity", { activityId: "a1" })).toBe(
      "/child/events#event-a1"
    );
    expect(parentNotificationHref("observation", { observationId: "o1" })).toBe(
      "/child/learning#observation-o1"
    );
    expect(parentNotificationHref("observation_created", { observationId: "o2" })).toBe(
      "/child/learning#observation-o2"
    );
    expect(parentNotificationHref("closing_created", {})).toBe("/child#closings");
    expect(parentNotificationHref("closing_updated", {})).toBe("/child#closings");
    expect(parentNotificationHref("closing_cancelled", {})).toBe("/child#closings");
    expect(parentNotificationHref("incident_acknowledged", { incidentId: "i1" })).toBe(
      "/child/incidents#incident-i1"
    );
    expect(parentNotificationHref("message", { threadId: "t 1" })).toBe(
      "/child/messages?thread=t%201"
    );
    expect(parentNotificationHref("announcement", { postId: "p1" })).toBe(
      "/child/newsfeed#post-p1"
    );
    expect(parentNotificationHref("survey", { formId: "f1" })).toBe(
      "/child/forms?open=f1"
    );
    expect(parentNotificationHref("invoice_created", { childId: "c1" })).toBe(
      "/child/c1#invoices"
    );
    expect(parentNotificationHref("bus_on", { childId: "c1" })).toBe(
      "/child/c1#attendance"
    );
    expect(parentNotificationHref("chatwoot_message", {})).toBe("/child/support");
  });

  it("never leaves a known kind pointing back at the notification list", () => {
    for (const kind of PARENT_KINDS) {
      if (kind === "test" || kind === "auto_checkout") continue;
      const href = parentNotificationHref(kind, SAMPLE_PAYLOAD);
      expect(href, `parent route for ${kind}`).not.toBe("/child/notifications");
      expect(href.startsWith("/")).toBe(true);
    }
  });

  it("anchors exist on the parent target pages", () => {
    const read = (rel: string) => readFileSync(rel, "utf8");
    expect(read("components/ClosingDayBanner.tsx")).toContain('id="closings"');
    expect(read("app/child/learning/page.tsx")).toContain("id={`observation-${o.id}`}");
    expect(read("app/child/consents/page.tsx")).toContain("id={`consent-${c.id}`}");
    expect(read("app/child/events/page.tsx")).toContain("id={`event-${e.id}`}");
    expect(read("app/child/incidents/page.tsx")).toContain("id={`incident-${i.id}`}");
    expect(read("app/child/newsfeed/page.tsx")).toContain("id={`post-${post.id}`}");
  });
});

describe("KID-2609 staff portal notification routes", () => {
  it("maps every kind to a real portal target (never null)", () => {
    for (const kind of PARENT_KINDS) {
      const href = staffNotificationHref(kind, SAMPLE_PAYLOAD);
      expect(typeof href, `staff route for ${kind}`).toBe("string");
      expect(href.startsWith("/"), `staff route for ${kind}`).toBe(true);
    }
    for (const kind of ["staff_checkin", "staff_checkout", "contract_draft"]) {
      expect(staffNotificationHref(kind, SAMPLE_PAYLOAD).startsWith("/")).toBe(true);
    }
  });

  it("routes staff rows to the portal entity pages", () => {
    expect(staffNotificationHref("consent_response", { batchId: "b1", consentId: "c1" })).toBe(
      "/portal/consents/b1#consent-c1"
    );
    expect(staffNotificationHref("event", { eventId: "e1" })).toBe("/portal/events#event-e1");
    expect(staffNotificationHref("activity", { activityId: "a1" })).toBe(
      "/portal/events#event-a1"
    );
    expect(staffNotificationHref("observation", { observationId: "o1" })).toBe(
      "/portal/learning#observation-o1"
    );
    expect(staffNotificationHref("incident_acknowledged", { incidentId: "i1" })).toBe(
      "/portal/incidents#incident-i1"
    );
    expect(staffNotificationHref("closing_cancelled", {})).toBe("/portal/settings/closings");
    expect(staffNotificationHref("message", { threadId: "t1" })).toBe(
      "/portal/messages?thread=t1"
    );
    expect(staffNotificationHref("announcement", { postId: "p1" })).toBe(
      "/portal/newsfeed#post-p1"
    );
    expect(staffNotificationHref("survey", { formId: "f1" })).toBe("/portal/surveys?open=f1");
    expect(staffNotificationHref("form", { formId: "f2" })).toBe("/portal/forms?open=f2");
    expect(staffNotificationHref("pickup_time", { childId: "c1" })).toBe("/portal/children/c1");
    expect(staffNotificationHref("auto_checkout", {})).toBe("/portal/attendance");
    expect(staffNotificationHref("staff_checkin", { staffId: "s1" })).toBe("/portal/staff/s1");
    expect(staffNotificationHref("chatwoot_message", {})).toBe("/portal/support-inbox");
    expect(staffNotificationHref("test", {})).toBe("/portal/notifications");
  });

  it("anchors exist on the portal target pages", () => {
    const read = (rel: string) => readFileSync(rel, "utf8");
    expect(read("app/portal/consents/[id]/page.tsx")).toContain("id={`consent-${String(row.id)}`}");
    expect(read("app/portal/consents/page.tsx")).toContain("id={`batch-${String(b.batch_id)}`}");
    expect(read("app/portal/incidents/page.tsx")).toContain("id={`incident-${String(i.id)}`}");
    expect(read("app/portal/events/page.tsx")).toContain("id={`event-${String(e.id)}`}");
    expect(read("app/portal/learning/page.tsx")).toContain("id={`observation-${String(o.id)}`}");
    expect(read("app/portal/newsfeed/page.tsx")).toContain("id={`post-${String(post.id)}`}");
    expect(read("app/portal/notifications/page.tsx")).toContain("staffNotificationHref(kind, parsed)");
  });
});

describe("KID-2609 push deep links survive the notification drawer", () => {
  it("picks the parent or staff surface from the recipient role", () => {
    expect(isParentSurfaceRole("parent")).toBe(true);
    expect(isParentSurfaceRole("family")).toBe(true);
    expect(isParentSurfaceRole("owner")).toBe(false);
    expect(pushDeepUrl("closing_created", {}, "parent")).toBe("/child#closings");
    expect(pushDeepUrl("closing_created", {}, "owner")).toBe("/portal/settings/closings");
    expect(pushDeepUrl("consent", { consentId: "c1" }, "parent")).toBe(
      "/child/consents#consent-c1"
    );
    expect(pushDeepUrl("observation", { observationId: "o1" }, "parent")).toBe(
      "/child/learning#observation-o1"
    );
    expect(pushDeepUrl("event", { eventId: "e1" }, "parent")).toBe(
      "/child/events#event-e1"
    );
    expect(pushDeepUrl("pickup_time", { childId: "c1" }, "staff")).toBe(
      "/portal/children/c1"
    );
  });

  it("keeps the role-less legacy mappings used by existing push tests", () => {
    expect(pushDeepUrl("pickup_time", { childId: "c1" })).toBe("/portal/children/c1");
    expect(pushDeepUrl("auto_checkout", {})).toBe("/portal/attendance");
    expect(pushDeepUrl("staff_checkin", { staffId: "s1" })).toBe("/portal/staff/s1");
    expect(pushDeepUrl("contract_draft", { deepLink: "/platform/daycares/1" })).toBe(
      "/platform/daycares/1"
    );
  });

  it("the service worker resolves the absolute deep link and preserves query/hash", () => {
    const sw = readFileSync("public/sw.js", "utf8");
    expect(sw).toContain("new URL(rawUrl, self.location.origin)");
    expect(sw).toContain("target.origin !== self.location.origin");
    expect(sw).toContain("client.navigate(target.href)");
    expect(sw).toContain("self.clients.openWindow(target.href)");
  });
});

describe("KID-2609 Postgres timestamp normalization", () => {
  it("stores an ISO created_at even when the emitter passes String(Date)", async () => {
    const parentId = await account("parent");
    const when = new Date("2026-12-23T23:06:23.000Z");
    const emitted = await emitNotifications({
      instituteId: null,
      accountIds: [parentId],
      activity: "consents",
      kind: "consent",
      payload: { consentId: "c1", childName: "Layla", title: "Trip" },
      ref: "kid2609-ts-row",
      createdAt: String(when),
    });
    expect(emitted).toBe(1);
    const rows = await listNotificationsFor(parentId);
    expect(String(rows[0]?.created_at)).toBe(when.toISOString());
  });
});

describe("KID-2609 notification open route", () => {
  it("redirects a parent notification to its entity and marks it read", async () => {
    const parentId = await account("parent");
    await signIn(parentId, "parent");
    const id = await insertNotification(parentId, "observation", { observationId: "o1" });
    const res = await open(id);
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("https://kiddy.example/child/learning#observation-o1");
    const row = await queryGet("SELECT read_at FROM notification WHERE id = ?", id);
    expect(row?.read_at).toBeTruthy();
  });

  it("redirects a staff row to the portal surface", async () => {
    const ownerId = await account("owner");
    await signIn(ownerId, "owner");
    const id = await insertNotification(ownerId, "consent_response", {
      batchId: "b1",
      consentId: "c1",
    });
    const res = await open(id);
    expect(res.headers.get("location")).toBe(
      "https://kiddy.example/portal/consents/b1#consent-c1"
    );
  });
});

describe("KID-2609 whole notification row is clickable", () => {
  it("wraps the title and body of each row in the notification link", () => {
    const html = renderToStaticMarkup(
      <NotificationsCenter
        dict={dictionaries.en}
        rows={[
          {
            id: "n1",
            unread: true,
            title: "New consent request",
            body: "Tap anywhere to open this consent",
            meta: "",
            href: "/api/notifications/open?id=n1",
            fullTime: "now",
            timeAgo: "now",
          },
        ]}
      />
    );
    const linkMatch = html.match(/<a href="\/api\/notifications\/open\?id=n1"[^>]*>([\s\S]*?)<\/a>/);
    expect(linkMatch).toBeTruthy();
    expect(linkMatch![1]).toContain("New consent request");
    expect(linkMatch![1]).toContain("Tap anywhere to open this consent");
  });

  it("keeps internal portal links as full-row links too", () => {
    const html = renderToStaticMarkup(
      <NotificationsCenter
        dict={dictionaries.en}
        internalLinks
        rows={[
          {
            id: "n2",
            unread: false,
            title: "New activity",
            body: "Tap anywhere to open this activity",
            meta: "",
            href: "/portal/events#event-e1",
            fullTime: "now",
            timeAgo: "now",
          },
        ]}
      />
    );
    const linkMatch = html.match(/<a href="\/portal\/events#event-e1"[^>]*>([\s\S]*?)<\/a>/);
    expect(linkMatch).toBeTruthy();
    expect(linkMatch![1]).toContain("New activity");
    expect(linkMatch![1]).toContain("Tap anywhere to open this activity");
  });
});

describe("KID-2609 notification settings channel labels and box explanation", () => {
  it("labels every parent toggle cell with its channel for mobile + screen readers", () => {
    const source = readFileSync("app/child/settings/page.tsx", "utf8");
    expect(source).toContain('data-label={tr(dict, "account.activity")}');
    expect(source).toContain("data-label={emailLabel}");
    expect(source).toContain("data-label={inAppLabel}");
    expect(source).toContain("data-label={pushLabel}");
    expect(source).toContain('parent.notifChannelEmailHint');
    expect(source).toContain('parent.notifChannelPushHint');
    expect(source).toContain('parent.notifToggleAria');
    // The three channel headers still name Email / In-app / Push.
    expect(source).toContain('tr(dict, "account.email")');
    expect(source).toContain('tr(dict, "account.inApp")');
    expect(source).toContain('tr(dict, "account.push")');
  });

  it("labels the staff notification prefs cells too", () => {
    const source = readFileSync("app/portal/account/page.tsx", "utf8");
    expect(source).toContain('data-label={tr(dict, "account.activity")}');
    expect(source).toContain("data-label={emailLabel}");
    expect(source).toContain("data-label={inAppLabel}");
    expect(source).toContain('parent.notifToggleAria');
  });

  it("ships channel labels and the three-box explanation in EN and AR", () => {
    const keys = [
      "account.email",
      "account.inApp",
      "account.push",
      "account.notificationPrefsHint",
      "parent.notifPrefsHint",
      "parent.notifChannelEmailHint",
      "parent.notifChannelInAppHint",
      "parent.notifChannelPushHint",
      "parent.notifToggleAria",
    ];
    for (const locale of ["en", "ar"] as Locale[]) {
      for (const key of keys) {
        const value = tr(dictionaries[locale], key);
        expect(value, `${locale} empty for ${key}`).not.toBe("");
        expect(value, `${locale} missing ${key}`).not.toContain("MISSING:");
      }
    }
    const enHint = dictionaries.en.parent.notifPrefsHint;
    expect(enHint).toContain("Email");
    expect(enHint).toContain("In-app");
    expect(enHint).toContain("Push");
    expect(enHint).toContain("Each row is one activity");
    const arHint = dictionaries.ar.parent.notifPrefsHint;
    expect(arHint).toContain("البريد الإلكتروني");
    expect(arHint).toContain("داخل التطبيق");
    expect(arHint).toContain("الإشعار الفوري");
    expect(arHint).toContain("كل صف نشاط واحد");
  });
});
