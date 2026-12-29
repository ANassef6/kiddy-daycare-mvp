// KID-2534 (F-01/F-02 from the KID-2533 pentest): responding to a consent and
// acknowledging an incident used to authorize the RAW form id alone. A parent
// of one centre could therefore write to another centre's row, and a parent
// could acknowledge an incident for a child that is not their family's.
//
// These are behavioural pins: they drive the real server action and then read
// the row back. A refusal must mean no write AND a refusal redirect; the
// positive cases keep the existing parent flows working.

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

import * as store from "@/lib/store";
import { createSessionToken } from "@/lib/auth";
import { queryGet, queryAll } from "@/lib/db";
import { seedFixture } from "../helpers";

const TENANT_REFUSAL = "/login?error=wrong-tenant";

let sunshineIid: string;
let sunshineRoomId: string;
let parentAccountId: string;
let ellaId: string;

function signInAsParent(): void {
  mockState.cookies = {
    kiddy_sess: createSessionToken({
      accountId: parentAccountId,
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
    const m = /NEXT_REDIRECT;replace;([^;]+);/.exec(String((err as Error & { digest?: string })?.digest ?? ""));
    if (m) return m[1];
    throw err;
  }
}

function formData(entries: Record<string, string>): FormData {
  const form = new FormData();
  for (const [k, v] of Object.entries(entries)) form.set(k, v);
  return form;
}

async function respondConsent(id: string, status = "approved"): Promise<string> {
  const { respondConsentAction } = await import("@/lib/actions");
  return redirectTargetFor(() => respondConsentAction(formData({ id, status })));
}

async function acknowledgeIncident(id: string): Promise<string> {
  const { acknowledgeIncidentAction } = await import("@/lib/actions");
  return redirectTargetFor(() => acknowledgeIncidentAction(formData({ id })));
}

async function consentRow(id: string) {
  return (await queryGet("SELECT status, responded_by_account_id FROM consent_request WHERE id = ?", id))!;
}

async function incidentRow(id: string) {
  return (await queryGet("SELECT acknowledged FROM incident_report WHERE id = ?", id))!;
}

beforeEach(async () => {
  mockState.cookies = {};
  await seedFixture();
  sunshineIid = String((await queryGet("SELECT id FROM institute WHERE name = 'Sunshine Daycare'"))!.id);
  sunshineRoomId = String(
    (await queryGet("SELECT id FROM room WHERE name = 'Toddlers' AND institute_id = ?", sunshineIid))!.id
  );
  parentAccountId = String((await queryGet("SELECT id FROM account WHERE email = 'parent@example.test'"))!.id);
  ellaId = String((await queryGet("SELECT id FROM child WHERE first_name = 'Ella'"))!.id);
});

describe("KID-2534 F-01: consent response ownership", () => {
  it("lets a parent respond to their own child's consent (positive)", async () => {
    const [consent] = await store.createConsents({
      instituteId: sunshineIid,
      title: "KID2534 own consent",
      childIds: [ellaId],
    });
    signInAsParent();
    const target = await respondConsent(String(consent.id));
    expect(target).toBe("/child/consents");
    const row = await consentRow(String(consent.id));
    expect(String(row.status)).toBe("approved");
    expect(String(row.responded_by_account_id)).toBe(parentAccountId);
  });

  it("refuses a consent id from another institute and leaves the row untouched", async () => {
    const maple = await store.createDaycare({
      name: "Maple Tree Daycare",
      subdomain: "kid2534maple",
      ownerEmail: "owner@kid2534maple.test",
      ownerPassword: "maple-owner-1",
      ownerFullName: "Maple Owner",
    });
    const mapleRoom = await store.createRoom(maple.instituteId, "Maple Room", 5);
    const mapleChild = await store.createChild({
      instituteId: maple.instituteId,
      firstName: "Maple",
      lastName: "Kid",
      roomId: String(mapleRoom.id),
    });
    const [consent] = await store.createConsents({
      instituteId: maple.instituteId,
      title: "KID2534 foreign consent",
      childIds: [String(mapleChild.id)],
    });

    signInAsParent();
    const target = await respondConsent(String(consent.id));
    expect(target).toBe(TENANT_REFUSAL);
    const row = await consentRow(String(consent.id));
    expect(String(row.status)).toBe("pending");
    expect(row.responded_by_account_id ?? null).toBeNull();

    const refusals = await queryAll(
      "SELECT id FROM audit_event WHERE action = 'refuse' AND entity_type = 'consent_request' AND entity_id = ?",
      String(consent.id)
    );
    expect(refusals).toHaveLength(1);
  });

  it("refuses a same-centre consent for a child with no family link", async () => {
    const stranger = await store.createChild({
      instituteId: sunshineIid,
      firstName: "No",
      lastName: "Link",
      roomId: sunshineRoomId,
    });
    const [consent] = await store.createConsents({
      instituteId: sunshineIid,
      title: "KID2534 cross-family consent",
      childIds: [String(stranger.id)],
    });

    signInAsParent();
    const target = await respondConsent(String(consent.id));
    expect(target).toBe("/child/consents?error=scope");
    const row = await consentRow(String(consent.id));
    expect(String(row.status)).toBe("pending");
    expect(row.responded_by_account_id ?? null).toBeNull();
  });

  it("refuses a legacy general (null-child) consent rather than guessing ownership", async () => {
    const [consent] = await store.createConsents({
      instituteId: sunshineIid,
      title: "KID2534 general consent",
      childIds: [],
    });
    expect(consent.child_id ?? null).toBeNull();

    signInAsParent();
    const target = await respondConsent(String(consent.id));
    expect(target).toBe("/child/consents?error=scope");
    expect(String((await consentRow(String(consent.id))).status)).toBe("pending");
  });
});

describe("KID-2534 F-02: incident acknowledgement ownership", () => {
  it("lets a parent acknowledge their own child's incident (positive)", async () => {
    const incident = await store.createIncident({
      instituteId: sunshineIid,
      childId: ellaId,
      accountId: parentAccountId,
      type: "incident",
      description: "KID2534 own incident",
    });

    signInAsParent();
    const target = await acknowledgeIncident(String(incident.id));
    expect(target).toBe("/child/incidents");
    expect(Number((await incidentRow(String(incident.id))).acknowledged)).toBe(1);
  });

  it("refuses an incident id from another institute and leaves the row untouched", async () => {
    const maple = await store.createDaycare({
      name: "Maple Tree Daycare",
      subdomain: "kid2534maple2",
      ownerEmail: "owner@kid2534maple2.test",
      ownerPassword: "maple-owner-1",
      ownerFullName: "Maple Owner",
    });
    const mapleRoom = await store.createRoom(maple.instituteId, "Maple Room", 5);
    const mapleChild = await store.createChild({
      instituteId: maple.instituteId,
      firstName: "Maple",
      lastName: "Kid",
      roomId: String(mapleRoom.id),
    });
    const incident = await store.createIncident({
      instituteId: maple.instituteId,
      childId: String(mapleChild.id),
      accountId: maple.ownerAccountId,
      type: "incident",
      description: "KID2534 foreign incident",
    });

    signInAsParent();
    const target = await acknowledgeIncident(String(incident.id));
    expect(target).toBe(TENANT_REFUSAL);
    expect(Number((await incidentRow(String(incident.id))).acknowledged)).toBe(0);
  });

  it("refuses a same-centre incident for a child with no family link", async () => {
    const stranger = await store.createChild({
      instituteId: sunshineIid,
      firstName: "No",
      lastName: "Link",
      roomId: sunshineRoomId,
    });
    const incident = await store.createIncident({
      instituteId: sunshineIid,
      childId: String(stranger.id),
      accountId: parentAccountId,
      type: "incident",
      description: "KID2534 cross-family incident",
    });

    signInAsParent();
    const target = await acknowledgeIncident(String(incident.id));
    expect(target).toBe("/child/incidents?error=scope");
    expect(Number((await incidentRow(String(incident.id))).acknowledged)).toBe(0);
  });
});
