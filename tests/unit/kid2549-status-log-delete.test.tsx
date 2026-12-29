// KID-2549: a status entry may be deleted (never edited), but only by the
// right role and day. Every case invokes the server action directly with a
// hand-built FormData — the same boundary a raw form POST reaches — so the
// permission ladder and the audit row are proven on the server.
//
// Pinned here:
//   1. Owner/admin may delete any entry (any actor, any day).
//   2. A teacher ("staff") may delete their own entry from the current
//      center-local day.
//   3. A teacher may not delete another person's entry or an older-day entry.
//   4. A caregiver ("carer") is refused and sees no delete affordance.
//   5. Every successful delete writes one audit_event row.
//   6. The daily tab shows the trash affordance only where the role allows it.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import * as store from "@/lib/store";
import { createAccount, createSessionToken, type Session } from "@/lib/auth";
import { queryAll, queryGet, queryRun, uid } from "@/lib/db";
import { dictionaries, tr } from "@/lib/i18n";
import { seedFixture } from "../helpers";

const mockState = vi.hoisted(() => ({
  cookie: "" as string,
  host: "" as string,
  cookies: {} as Record<string, string>,
}));
vi.mock("next/headers", () => ({
  headers: () => {
    const entries: Record<string, string> = {};
    if (mockState.cookie) entries.cookie = mockState.cookie;
    if (mockState.host) entries.host = mockState.host;
    return new Headers(entries);
  },
  cookies: () => ({
    get: (name: string) => (mockState.cookies[name] ? { name, value: mockState.cookies[name] } : undefined),
    set: () => undefined,
  }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  notFound: () => {
    throw Object.assign(new Error("NEXT_NOT_FOUND"), { digest: "NEXT_NOT_FOUND" });
  },
  redirect: (url: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;replace;${url};307;` });
  },
}));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));

import ChildPage from "@/app/portal/children/[id]/page";
import { deleteChildStatusAction } from "@/lib/actions";

function sessionCookieFor(accountId: string, role: string, email: string): string {
  const session: Session = { accountId, role, email, emailConfirmed: true };
  const token = createSessionToken(session);
  mockState.cookies = { kiddy_sess: token };
  return `kiddy_sess=${token}`;
}

async function targetOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (err) {
    const digest = String((err as { digest?: unknown })?.digest ?? "");
    if (digest.startsWith("NEXT_REDIRECT")) return digest.split(";")[2] ?? "";
    throw err;
  }
  throw new Error("expected the action to redirect");
}

function queryOf(target: string): Record<string, string> {
  return Object.fromEntries(new URLSearchParams(target.split("?")[1] ?? "").entries());
}

let childId: string;
let iid: string;
let roomId: string;
let ownerId: string;
let ownerEmail: string;
let teacherId: string;
let teacherEmail: string;
let caregiverId: string;
let caregiverEmail: string;

async function makeStaffAccount(fullName: string, staffRole: string, accountRole: string, email: string) {
  const staff = await store.createStaff({ instituteId: iid, fullName, role: staffRole, roomIds: [roomId] });
  const account = await createAccount({ email, password: "x", fullName, role: accountRole });
  await queryRun("UPDATE account SET staff_id = ? WHERE id = ?", String(staff.id), String(account.id));
  return String(account.id);
}

async function insertStatus(opts: {
  accountId: string;
  kind?: string;
  value?: string;
  recordedAt?: string;
}): Promise<string> {
  const id = uid();
  await queryRun(
    `INSERT INTO child_status (id, child_id, kind, value, note, recorded_by_account_id, recorded_at)
     VALUES (?, ?, ?, ?, NULL, ?, ?)`,
    id,
    childId,
    opts.kind ?? "diaper",
    opts.value ?? "wet",
    opts.accountId,
    opts.recordedAt ?? new Date().toISOString()
  );
  return id;
}

function deleteForm(statusId: string): FormData {
  const form = new FormData();
  form.set("childId", childId);
  form.set("statusId", statusId);
  return form;
}

async function statusCount(): Promise<number> {
  return (await queryAll("SELECT id FROM child_status WHERE child_id = ?", childId)).length;
}

async function auditRowsFor(statusId: string) {
  return queryAll(
    "SELECT * FROM audit_event WHERE entity_type = 'child_status' AND entity_id = ?",
    statusId
  );
}

beforeEach(async () => {
  await seedFixture();
  mockState.cookie = "";
  mockState.host = "";
  mockState.cookies = {};
  const owner = await queryGet("SELECT id, email FROM account WHERE role = 'owner'");
  ownerId = String(owner!.id);
  ownerEmail = String(owner!.email);
  iid = String((await queryGet("SELECT id FROM institute LIMIT 1"))!.id);
  roomId = String((await queryGet("SELECT id FROM room WHERE name = 'Toddlers'"))!.id);
  const child = await store.createChild({ instituteId: iid, firstName: "Lina", lastName: "Kid2549", roomId });
  childId = String(child.id);
  teacherId = await makeStaffAccount("KID2549 Teacher", "teacher", "staff", "kid2549.teacher@test");
  teacherEmail = "kid2549.teacher@test";
  caregiverId = await makeStaffAccount("KID2549 Caregiver", "caregiver", "carer", "kid2549.caregiver@test");
  caregiverEmail = "kid2549.caregiver@test";
});

afterEach(() => {
  mockState.cookie = "";
  mockState.cookies = {};
});

describe("KID-2549 delete permissions", () => {
  it("lets an owner delete any entry, including another actor's older entry", async () => {
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const statusId = await insertStatus({ accountId: teacherId, recordedAt: yesterday });
    mockState.cookie = sessionCookieFor(ownerId, "owner", ownerEmail);

    const target = await targetOf(() => deleteChildStatusAction(deleteForm(statusId)));
    expect(queryOf(target).deleted).toBe("1");
    expect(await statusCount()).toBe(0);
    expect((await auditRowsFor(statusId)).length).toBe(1);
  });

  it("lets a teacher delete their own entry from today", async () => {
    const statusId = await insertStatus({ accountId: teacherId });
    mockState.cookie = sessionCookieFor(teacherId, "staff", teacherEmail);

    const target = await targetOf(() => deleteChildStatusAction(deleteForm(statusId)));
    expect(queryOf(target).deleted).toBe("1");
    expect(await statusCount()).toBe(0);
    expect((await auditRowsFor(statusId)).length).toBe(1);
  });

  it("refuses a teacher deleting another person's entry", async () => {
    const statusId = await insertStatus({ accountId: ownerId });
    mockState.cookie = sessionCookieFor(teacherId, "staff", teacherEmail);

    const target = await targetOf(() => deleteChildStatusAction(deleteForm(statusId)));
    expect(queryOf(target).error).toBe("delete_forbidden");
    expect(await statusCount()).toBe(1);
    expect((await auditRowsFor(statusId)).length).toBe(0);
  });

  it("refuses a teacher deleting their own entry from an older day", async () => {
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const statusId = await insertStatus({ accountId: teacherId, recordedAt: yesterday });
    mockState.cookie = sessionCookieFor(teacherId, "staff", teacherEmail);

    const target = await targetOf(() => deleteChildStatusAction(deleteForm(statusId)));
    expect(queryOf(target).error).toBe("delete_forbidden");
    expect(await statusCount()).toBe(1);
    expect((await auditRowsFor(statusId)).length).toBe(0);
  });

  it("refuses a caregiver even for their own entry", async () => {
    const statusId = await insertStatus({ accountId: caregiverId });
    mockState.cookie = sessionCookieFor(caregiverId, "carer", caregiverEmail);

    const target = await targetOf(() => deleteChildStatusAction(deleteForm(statusId)));
    expect(queryOf(target).error).toBe("delete_forbidden");
    expect(await statusCount()).toBe(1);
    expect((await auditRowsFor(statusId)).length).toBe(0);
  });
});

describe("KID-2549 delete audit", () => {
  it("writes the actor, child, day, kind and value", async () => {
    const statusId = await insertStatus({ accountId: teacherId, kind: "mood", value: "happy" });
    mockState.cookie = sessionCookieFor(teacherId, "staff", teacherEmail);
    await targetOf(() => deleteChildStatusAction(deleteForm(statusId)));

    const rows = await auditRowsFor(statusId);
    expect(rows.length).toBe(1);
    const row = rows[0];
    expect(String(row.action)).toBe("delete");
    expect(String(row.actor_account_id)).toBe(teacherId);
    expect(String(row.institute_id)).toBe(iid);
    const metadata = JSON.parse(String(row.metadata));
    expect(metadata.childId).toBe(childId);
    expect(metadata.kind).toBe("mood");
    expect(metadata.value).toBe("happy");
    expect(String(metadata.day)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe("KID-2549 delete affordance", () => {
  it("shows the trash action to a teacher for their own today entry", async () => {
    await insertStatus({ accountId: teacherId });
    mockState.cookie = sessionCookieFor(teacherId, "staff", teacherEmail);
    const html = renderToStaticMarkup(
      await ChildPage({
        params: Promise.resolve({ id: childId }),
        searchParams: Promise.resolve({ tab: "daily" }),
      })
    );
    expect(html).toContain(`aria-label="${tr(dictionaries.en, "profile.deleteStatusEntry")}"`);
  });

  it("hides the trash action from a teacher for another person's entry", async () => {
    await insertStatus({ accountId: ownerId });
    mockState.cookie = sessionCookieFor(teacherId, "staff", teacherEmail);
    const html = renderToStaticMarkup(
      await ChildPage({
        params: Promise.resolve({ id: childId }),
        searchParams: Promise.resolve({ tab: "daily" }),
      })
    );
    expect(html).not.toContain(`aria-label="${tr(dictionaries.en, "profile.deleteStatusEntry")}"`);
  });

  it("hides the trash action from a caregiver", async () => {
    await insertStatus({ accountId: caregiverId });
    mockState.cookie = sessionCookieFor(caregiverId, "carer", caregiverEmail);
    const html = renderToStaticMarkup(
      await ChildPage({
        params: Promise.resolve({ id: childId }),
        searchParams: Promise.resolve({ tab: "daily" }),
      })
    );
    expect(html).not.toContain(`aria-label="${tr(dictionaries.en, "profile.deleteStatusEntry")}"`);
  });
});
