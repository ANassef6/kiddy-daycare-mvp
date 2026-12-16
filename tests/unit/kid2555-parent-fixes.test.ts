// KID-2555: parent-side fixes.
//   1. Consent/incident creation notifies the child's parents (in-app pref
//      gated), and a parent's response/acknowledgement notifies the creator.
//   2. A parent can reply to a form/survey exactly once (DB constraint and a
//      friendly action-level refusal).
//   3. The child-profile incident card links to the acknowledge path.

import { beforeEach, describe, expect, it, vi } from "vitest";

const mockState = vi.hoisted(() => ({ cookies: {} as Record<string, string> }));
vi.mock("next/headers", () => ({
  headers: () =>
    new Headers(
      mockState.cookies.kiddy_sess ? { cookie: `kiddy_sess=${mockState.cookies.kiddy_sess}` } : {}
    ),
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

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createSessionToken } from "@/lib/auth";
import { queryGet, queryRun, uid } from "@/lib/db";
import { dictionaries, feedCopyFor } from "@/lib/i18n";
import { pushDeepUrl } from "@/lib/push";
import {
  PARENT_NOTIFICATION_ACTIVITIES,
  createConsents,
  createForm,
  createIncident,
  DuplicateFormResponseError,
  listNotificationsFor,
  notificationViewCopy,
  respondConsentForAccount,
  acknowledgeIncidentForAccount,
  saveFormResponse,
} from "@/lib/store";
import { seedFixture } from "../helpers";

let iid = "";
let ownerId = "";
let parentId = "";
let ellaId = "";

function signInAsParent(): void {
  mockState.cookies = {
    kiddy_sess: createSessionToken({
      accountId: parentId,
      role: "parent",
      email: "parent@example.test",
      emailConfirmed: true,
    }),
  };
}

async function redirectTargetFor(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return "";
  } catch (err) {
    const m = /NEXT_REDIRECT;replace;([^;]+);/.exec(
      String((err as Error & { digest?: string })?.digest ?? "")
    );
    if (m) return m[1];
    throw err;
  }
}

function formData(entries: Record<string, string>): FormData {
  const form = new FormData();
  for (const [k, v] of Object.entries(entries)) form.set(k, v);
  return form;
}

async function disableInAppPref(accountId: string, activity: string): Promise<void> {
  await queryRun(
    `INSERT INTO notification_pref (account_id, activity, channel, enabled)
     VALUES (?, ?, 'inapp', 0)`,
    accountId,
    activity
  );
}

async function parentNotifications(kind: string): Promise<any[]> {
  return (await listNotificationsFor(parentId)).filter((r) => String(r.kind) === kind);
}

beforeEach(async () => {
  mockState.cookies = {};
  await seedFixture();
  iid = String((await queryGet("SELECT id FROM institute WHERE name = 'Sunshine Daycare'"))!.id);
  ownerId = String(
    (await queryGet("SELECT id FROM account WHERE email = 'trois4ever+admin@gmail.com'"))!.id
  );
  parentId = String((await queryGet("SELECT id FROM account WHERE email = 'parent@example.test'"))!.id);
  ellaId = String((await queryGet("SELECT id FROM child WHERE first_name = 'Ella'"))!.id);
});

describe("KID-2555 consent notifications", () => {
  it("notifies the child's parents when a consent is created", async () => {
    const [consent] = await createConsents({
      instituteId: iid,
      title: "Field trip permission",
      childIds: [ellaId],
    });

    const rows = await parentNotifications("consent");
    expect(rows).toHaveLength(1);
    expect(String(rows[0].activity)).toBe("consents");
    expect(String(rows[0].ref)).toBe(`consent-created-${String(consent.id)}`);
    const payload = JSON.parse(String(rows[0].payload));
    expect(payload.consentId).toBe(String(consent.id));
    expect(payload.childId).toBe(ellaId);
    expect(payload.childName).toContain("Ella");
    expect(pushDeepUrl("consent", payload)).toBe(
      `/child/consents#consent-${String(consent.id)}`
    );
  });

  it("stops consent notifications when the parent disables the consents pref", async () => {
    await disableInAppPref(parentId, "consents");
    await createConsents({
      instituteId: iid,
      title: "Suppressed consent",
      childIds: [ellaId],
    });
    expect(await parentNotifications("consent")).toHaveLength(0);
  });

  it("notifies the consent creator when a parent responds, once per same response", async () => {
    const [consent] = await createConsents({
      instituteId: iid,
      title: "Photo permission",
      childIds: [ellaId],
    });
    // createConsentAction writes this audit snapshot right after the insert;
    // the response path reads it to find the author (no creator column).
    await queryRun(
      `INSERT INTO audit_event
        (id, institute_id, actor_account_id, actor_name, action, entity_type, entity_id, summary)
       VALUES (?, ?, ?, ?, 'create', 'consent_request', ?, ?)`,
      uid(),
      iid,
      ownerId,
      "Owner",
      String(consent.id),
      "Created a consent request"
    );

    expect(
      await respondConsentForAccount(String(consent.id), "approved", parentId, iid, ellaId)
    ).toBe(true);

    const creatorRows = (await listNotificationsFor(ownerId)).filter(
      (r) => String(r.kind) === "consent_response"
    );
    expect(creatorRows).toHaveLength(1);
    expect(String(creatorRows[0].activity)).toBe("consents");
    expect(String(creatorRows[0].ref)).toBe(
      `consent-response-${String(consent.id)}-${parentId}-approved`
    );
    const payload = JSON.parse(String(creatorRows[0].payload));
    expect(payload.status).toBe("approved");
    expect(payload.childName).toContain("Ella");
    expect(payload.parentName).toBeTruthy();
    expect(pushDeepUrl("consent_response", payload)).toBe(
      `/portal/consents/${String(payload.batchId)}`
    );

    // A repeated same-status write keeps the first notification.
    await respondConsentForAccount(String(consent.id), "approved", parentId, iid, ellaId);
    const after = (await listNotificationsFor(ownerId)).filter(
      (r) => String(r.kind) === "consent_response"
    );
    expect(after).toHaveLength(1);
  });
});

describe("KID-2555 incident notifications", () => {
  it("notifies the parents on creation and the creator on acknowledgement", async () => {
    const incident = await createIncident({
      instituteId: iid,
      childId: ellaId,
      accountId: ownerId,
      type: "incident",
      description: "Bumped elbow",
    });

    const parentRows = await parentNotifications("incident");
    expect(parentRows).toHaveLength(1);
    expect(String(parentRows[0].activity)).toBe("incidents");
    expect(String(parentRows[0].ref)).toBe(`incident-created-${String(incident.id)}`);
    const parentPayload = JSON.parse(String(parentRows[0].payload));
    expect(parentPayload.childName).toContain("Ella");
    expect(pushDeepUrl("incident", parentPayload)).toBe(
      `/child/incidents#incident-${String(incident.id)}`
    );

    expect(
      await acknowledgeIncidentForAccount(String(incident.id), iid, ellaId, parentId)
    ).toBe(true);

    const creatorRows = (await listNotificationsFor(ownerId)).filter(
      (r) => String(r.kind) === "incident_acknowledged"
    );
    expect(creatorRows).toHaveLength(1);
    expect(String(creatorRows[0].ref)).toBe(`incident-ack-${String(incident.id)}`);
    const payload = JSON.parse(String(creatorRows[0].payload));
    expect(payload.childName).toContain("Ella");
    expect(payload.parentName).toBeTruthy();
    expect(pushDeepUrl("incident_acknowledged", payload)).toBe(
      `/portal/incidents#incident-${String(incident.id)}`
    );

    await acknowledgeIncidentForAccount(String(incident.id), iid, ellaId, parentId);
    const after = (await listNotificationsFor(ownerId)).filter(
      (r) => String(r.kind) === "incident_acknowledged"
    );
    expect(after).toHaveLength(1);
  });

  it("links the child-profile incident card to the acknowledge path", () => {
    const source = readFileSync(join(process.cwd(), "app", "child", "[id]", "page.tsx"), "utf8");
    expect(source).toContain("/child/incidents#incident-${i.id}");
  });
});

describe("KID-2555 single form reply", () => {
  it("rejects a second reply from the same parent and keeps the first", async () => {
    const form = await createForm({ instituteId: iid, kind: "survey", title: "One reply" });
    const first = await saveFormResponse({
      formId: String(form.id),
      accountId: parentId,
      childId: ellaId,
      answersJson: "{}",
    });
    expect(first.id).toBeTruthy();

    await expect(
      saveFormResponse({
        formId: String(form.id),
        accountId: parentId,
        childId: ellaId,
        answersJson: "{}",
      })
    ).rejects.toBeInstanceOf(DuplicateFormResponseError);

    const remaining = await queryGet(
      "SELECT COUNT(*) AS c FROM form_response WHERE form_id = ? AND account_id = ?",
      String(form.id),
      parentId
    );
    expect(Number(remaining!.c)).toBe(1);
  });

  it("leaves the public no-login submission path unconstrained", async () => {
    const form = await createForm({ instituteId: iid, kind: "survey", title: "Public reply" });
    await saveFormResponse({ formId: String(form.id), answersJson: "{}" });
    await saveFormResponse({ formId: String(form.id), answersJson: "{}" });
    const count = await queryGet(
      "SELECT COUNT(*) AS c FROM form_response WHERE form_id = ? AND account_id IS NULL",
      String(form.id)
    );
    expect(Number(count!.c)).toBe(2);
  });

  it("sends the parent back with friendly copy instead of an error", async () => {
    const form = await createForm({ instituteId: iid, kind: "survey", title: "Action reply" });
    signInAsParent();
    const { submitFormAction } = await import("@/lib/actions");
    const payload = {
      formId: String(form.id),
      childId: ellaId,
      field_0_label: "Q1",
      field_0_key: "q1",
      field_0: "A1",
    };
    expect(await redirectTargetFor(() => submitFormAction(formData(payload)))).toBe(
      `/child/forms?sent=${String(form.id)}`
    );
    expect(await redirectTargetFor(() => submitFormAction(formData(payload)))).toBe(
      `/child/forms?error=already-replied&open=${String(form.id)}`
    );
  });
});

describe("KID-2555 settings and copy", () => {
  it("lists consents in the parent activity preferences with EN/AR copy", () => {
    expect(PARENT_NOTIFICATION_ACTIVITIES as readonly string[]).toContain("consents");
    expect(dictionaries.en.parent.prefConsents).toBe("Consents");
    expect(dictionaries.ar.parent.prefConsents).toBe("الموافقات");
    expect(dictionaries.en.forms.alreadyReplied).not.toContain("MISSING:");
    expect(dictionaries.ar.forms.alreadyReplied).not.toContain("MISSING:");
  });

  it("renders the new notification kinds in English and Arabic", () => {
    const consentPayload = {
      consentId: "c1",
      childId: "child-1",
      childName: "Ella",
      title: "Field trip",
    };
    const en = notificationViewCopy("consent", consentPayload, feedCopyFor("en"));
    expect(en.title).toBe("Consent request: Field trip");
    expect(en.body).toContain("Ella");
    const ar = notificationViewCopy("consent", consentPayload, feedCopyFor("ar"));
    expect(ar.title).toContain("Field trip");
    expect(ar.title).not.toBe(en.title);
    expect(ar.body).not.toContain("MISSING:");

    const response = notificationViewCopy(
      "consent_response",
      { childName: "Ella", parentName: "Mona", status: "denied" },
      feedCopyFor("en")
    );
    expect(response.title).toBe("Consent response for Ella");
    expect(response.body).toContain("Mona");
    expect(response.body).toContain("Denied");

    const ack = notificationViewCopy(
      "incident_acknowledged",
      { childName: "Ella", parentName: "Mona" },
      feedCopyFor("ar")
    );
    expect(ack.title).toContain("Ella");
    expect(ack.title).not.toContain("MISSING:");
  });
});
