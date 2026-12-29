// KID-2553: the child daily tab has ONE day selector.
//
// Pinned here:
//   1. The top navigator's `?date=` drives the daily report, the status log and
//      the check-in/out history together; each section shows the selected day
//      and nothing from another day.
//   2. The history card has no second date control (no histFrom/histTo inputs
//      and no "Show history" submit).
//   3. Attendance delete permissions: owner/admin any row, teacher own manual
//      same-day row only, caregiver none. Every delete writes one audit_event.
//   4. The trash affordance follows the same ladder in the rendered page.
//   5. The mobile-friendly classes that let the navigator and the log rows
//      reflow on a narrow viewport are present.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import * as store from "@/lib/store";
import { createAccount, createSessionToken, type Session } from "@/lib/auth";
import { queryAll, queryGet, queryRun, uid } from "@/lib/db";
import { dictionaries, fmtDateFor, tr } from "@/lib/i18n";
import { shiftIsoDate, todayIso } from "@/lib/report-dates";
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
    get: (name: string) =>
      mockState.cookies[name] ? { name, value: mockState.cookies[name] } : undefined,
    set: () => undefined,
  }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  notFound: () => {
    throw Object.assign(new Error("NEXT_NOT_FOUND"), { digest: "NEXT_NOT_FOUND" });
  },
  redirect: (url: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), {
      digest: `NEXT_REDIRECT;replace;${url};307;`,
    });
  },
}));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

import ChildPage from "@/app/portal/children/[id]/page";
import { deleteCheckInRecordAction } from "@/lib/actions";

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

async function makeStaffAccount(
  fullName: string,
  staffRole: string,
  accountRole: string,
  email: string
) {
  const staff = await store.createStaff({
    instituteId: iid,
    fullName,
    role: staffRole,
    roomIds: [roomId],
  });
  const account = await createAccount({ email, password: "x", fullName, role: accountRole });
  await queryRun("UPDATE account SET staff_id = ? WHERE id = ?", String(staff.id), String(account.id));
  return String(account.id);
}

async function insertStatus(opts: {
  accountId: string;
  kind?: string;
  value?: string;
  note?: string;
  recordedAt?: string;
}): Promise<string> {
  const id = uid();
  await queryRun(
    `INSERT INTO child_status (id, child_id, kind, value, note, recorded_by_account_id, recorded_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id,
    childId,
    opts.kind ?? "diaper",
    opts.value ?? "wet",
    opts.note ?? null,
    opts.accountId,
    opts.recordedAt ?? new Date().toISOString()
  );
  return id;
}

async function insertAttendance(opts: {
  accountId: string;
  type?: "in" | "out";
  source?: string | null;
  recordedAt?: string;
}): Promise<string> {
  const id = uid();
  await queryRun(
    "INSERT INTO check_in (id, child_id, account_id, type, is_edit, recorded_at, source) VALUES (?, ?, ?, ?, 0, ?, ?)",
    id,
    childId,
    opts.accountId,
    opts.type ?? "in",
    opts.recordedAt ?? new Date().toISOString(),
    opts.source ?? null
  );
  return id;
}

function deleteForm(attendanceId: string, day?: string): FormData {
  const form = new FormData();
  form.set("childId", childId);
  form.set("attendanceId", attendanceId);
  form.set("day", day ?? todayIso());
  return form;
}

async function attendanceRows(): Promise<number> {
  return (await queryAll("SELECT id FROM check_in WHERE child_id = ?", childId)).length;
}

async function auditRowsFor(attendanceId: string) {
  return queryAll(
    "SELECT * FROM audit_event WHERE entity_type = 'attendance' AND entity_id = ?",
    attendanceId
  );
}

async function renderPage(date?: string): Promise<string> {
  return renderToStaticMarkup(
    await ChildPage({
      params: Promise.resolve({ id: childId }),
      searchParams: Promise.resolve({ tab: "daily", ...(date ? { date } : {}) }),
    })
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
  const child = await store.createChild({
    instituteId: iid,
    firstName: "Lina",
    lastName: "Kid2553",
    roomId,
  });
  childId = String(child.id);
  teacherId = await makeStaffAccount("KID2553 Teacher", "teacher", "staff", "kid2553.teacher@test");
  teacherEmail = "kid2553.teacher@test";
  caregiverId = await makeStaffAccount(
    "KID2553 Caregiver",
    "caregiver",
    "carer",
    "kid2553.caregiver@test"
  );
  caregiverEmail = "kid2553.caregiver@test";
});

afterEach(() => {
  mockState.cookie = "";
  mockState.cookies = {};
});

describe("KID-2553 one day selector drives the tab", () => {
  it("renders only the selected day's status and attendance in every section", async () => {
    const today = todayIso();
    const past = shiftIsoDate(today, -3);
    const todayIn = `${today}T08:00:00.000Z`;
    const pastOut = `${past}T15:00:00.000Z`;
    await insertStatus({
      accountId: ownerId,
      kind: "mood",
      value: "happy",
      note: "KID2553-TODAY-STATUS",
      recordedAt: `${today}T09:00:00.000Z`,
    });
    await insertStatus({
      accountId: ownerId,
      kind: "mood",
      value: "tired",
      note: "KID2553-PAST-STATUS",
      recordedAt: `${past}T09:00:00.000Z`,
    });
    await insertAttendance({ accountId: ownerId, type: "in", recordedAt: todayIn });
    await insertAttendance({ accountId: ownerId, type: "out", recordedAt: pastOut });

    mockState.cookie = sessionCookieFor(ownerId, "owner", ownerEmail);

    const pastHtml = await renderPage(past);
    const pastDateLabel = fmtDateFor("en", past, "UTC");
    expect(pastHtml).toContain(
      tr(dictionaries.en, "profile.statusLogForDate", { date: pastDateLabel })
    );
    expect(pastHtml).toContain(
      tr(dictionaries.en, "attendance.historyForDate", { date: pastDateLabel })
    );
    expect(pastHtml).toContain("KID2553-PAST-STATUS");
    expect(pastHtml).not.toContain("KID2553-TODAY-STATUS");
    expect(pastHtml).toContain(fmtDateFor("en", `${past}T15:00:00.000Z`, "UTC"));
    expect(pastHtml).not.toContain(fmtDateFor("en", `${today}T08:00:00.000Z`, "UTC"));

    const todayHtml = await renderPage();
    expect(todayHtml).toContain(
      tr(dictionaries.en, "profile.statusLogForDate", { date: fmtDateFor("en", today, "UTC") })
    );
    expect(todayHtml).toContain("KID2553-TODAY-STATUS");
    expect(todayHtml).not.toContain("KID2553-PAST-STATUS");
    expect(todayHtml).toContain(fmtDateFor("en", `${today}T08:00:00.000Z`, "UTC"));
    expect(todayHtml).not.toContain(fmtDateFor("en", `${past}T15:00:00.000Z`, "UTC"));
  });

  it("has no second date control inside the history card", async () => {
    mockState.cookie = sessionCookieFor(ownerId, "owner", ownerEmail);
    const html = await renderPage(todayIso());
    expect(html).not.toContain('name="histFrom"');
    expect(html).not.toContain('name="histTo"');
    expect(html).not.toContain(tr(dictionaries.en, "attendance.historyApply"));
    // The single navigator is still present.
    expect(html).toContain('data-testid="daily-report-date-nav"');
  });

  it("marks the navigator and log rows with the mobile reflow classes", async () => {
    mockState.cookie = sessionCookieFor(ownerId, "owner", ownerEmail);
    await insertAttendance({ accountId: ownerId, type: "in" });
    const html = await renderPage();
    expect(html).toContain("daily-date-nav-row");
    expect(html).toContain("daily-date-nav-main");
    expect(html).toContain("daily-date-nav-chips");
    expect(html).toContain("daily-log-item");
  });
});

describe("KID-2553 attendance delete permissions", () => {
  it("lets an owner delete any record, including a bus row from an older day", async () => {
    const older = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString();
    const attendanceId = await insertAttendance({ accountId: teacherId, source: "bus", recordedAt: older });
    mockState.cookie = sessionCookieFor(ownerId, "owner", ownerEmail);

    const target = await targetOf(() =>
      deleteCheckInRecordAction(deleteForm(attendanceId, shiftIsoDate(todayIso(), -3)))
    );
    expect(queryOf(target).histDeleted).toBe("1");
    expect(await attendanceRows()).toBe(0);
    expect((await auditRowsFor(attendanceId)).length).toBe(1);
  });

  it("lets a teacher delete their own manual record from today", async () => {
    const attendanceId = await insertAttendance({ accountId: teacherId });
    mockState.cookie = sessionCookieFor(teacherId, "staff", teacherEmail);

    const target = await targetOf(() => deleteCheckInRecordAction(deleteForm(attendanceId)));
    expect(queryOf(target).histDeleted).toBe("1");
    expect(await attendanceRows()).toBe(0);
    expect((await auditRowsFor(attendanceId)).length).toBe(1);
  });

  it("refuses a teacher deleting their own manual record from an older day", async () => {
    const older = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const attendanceId = await insertAttendance({ accountId: teacherId, recordedAt: older });
    mockState.cookie = sessionCookieFor(teacherId, "staff", teacherEmail);

    const target = await targetOf(() =>
      deleteCheckInRecordAction(deleteForm(attendanceId, shiftIsoDate(todayIso(), -1)))
    );
    expect(queryOf(target).error).toBe("attendance_delete_forbidden");
    expect(await attendanceRows()).toBe(1);
    expect((await auditRowsFor(attendanceId)).length).toBe(0);
  });

  it("refuses a teacher deleting their own bus row even today", async () => {
    const attendanceId = await insertAttendance({ accountId: teacherId, source: "bus" });
    mockState.cookie = sessionCookieFor(teacherId, "staff", teacherEmail);

    const target = await targetOf(() => deleteCheckInRecordAction(deleteForm(attendanceId)));
    expect(queryOf(target).error).toBe("attendance_delete_forbidden");
    expect(await attendanceRows()).toBe(1);
  });

  it("refuses a teacher deleting another person's manual row", async () => {
    const attendanceId = await insertAttendance({ accountId: ownerId });
    mockState.cookie = sessionCookieFor(teacherId, "staff", teacherEmail);

    const target = await targetOf(() => deleteCheckInRecordAction(deleteForm(attendanceId)));
    expect(queryOf(target).error).toBe("attendance_delete_forbidden");
    expect(await attendanceRows()).toBe(1);
  });

  it("refuses a caregiver even for their own manual row", async () => {
    const attendanceId = await insertAttendance({ accountId: caregiverId });
    mockState.cookie = sessionCookieFor(caregiverId, "carer", caregiverEmail);

    const target = await targetOf(() => deleteCheckInRecordAction(deleteForm(attendanceId)));
    expect(queryOf(target).error).toBe("attendance_delete_forbidden");
    expect(await attendanceRows()).toBe(1);
  });

  it("writes the actor, child, day, source and direction to the audit row", async () => {
    const attendanceId = await insertAttendance({
      accountId: teacherId,
      type: "out",
      source: "bus",
    });
    mockState.cookie = sessionCookieFor(ownerId, "owner", ownerEmail);
    await targetOf(() => deleteCheckInRecordAction(deleteForm(attendanceId)));

    const rows = await auditRowsFor(attendanceId);
    expect(rows.length).toBe(1);
    const row = rows[0];
    expect(String(row.action)).toBe("delete");
    expect(String(row.actor_account_id)).toBe(ownerId);
    expect(String(row.institute_id)).toBe(iid);
    const metadata = JSON.parse(String(row.metadata));
    expect(metadata.childId).toBe(childId);
    expect(metadata.source).toBe("bus");
    expect(metadata.direction).toBe("out");
    expect(String(metadata.day)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe("KID-2553 attendance delete affordance", () => {
  it("shows the trash action to an owner on any row", async () => {
    await insertAttendance({ accountId: teacherId, source: "bus" });
    mockState.cookie = sessionCookieFor(ownerId, "owner", ownerEmail);
    const html = await renderPage();
    expect(html).toContain(`aria-label="${tr(dictionaries.en, "attendance.deleteRecord")}"`);
  });

  it("shows the trash action to a teacher only on their own manual today row", async () => {
    await insertAttendance({ accountId: teacherId });
    mockState.cookie = sessionCookieFor(teacherId, "staff", teacherEmail);
    const html = await renderPage();
    expect(html).toContain(`aria-label="${tr(dictionaries.en, "attendance.deleteRecord")}"`);
  });

  it("hides the trash action from a teacher on a bus row", async () => {
    await insertAttendance({ accountId: teacherId, source: "bus" });
    mockState.cookie = sessionCookieFor(teacherId, "staff", teacherEmail);
    const html = await renderPage();
    expect(html).not.toContain(`aria-label="${tr(dictionaries.en, "attendance.deleteRecord")}"`);
  });

  it("hides the trash action from a caregiver", async () => {
    await insertAttendance({ accountId: caregiverId });
    mockState.cookie = sessionCookieFor(caregiverId, "carer", caregiverEmail);
    const html = await renderPage();
    expect(html).not.toContain(`aria-label="${tr(dictionaries.en, "attendance.deleteRecord")}"`);
  });
});

// KID-2549 follow-up (founder review): the daily tab must never let a delete
// leave an orphan check-out. A check-in ("in") that has a newer check-out on
// the same day is not deletable until that check-out is removed first.
describe("KID-2549 attendance delete cannot orphan a check-out", () => {
  function trashCount(html: string): number {
    return html.split(`aria-label="${tr(dictionaries.en, "attendance.deleteRecord")}"`).length - 1;
  }

  it("refuses deleting a check-in that has a later check-out", async () => {
    const before = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const checkInId = await insertAttendance({ accountId: ownerId, type: "in", recordedAt: before });
    await insertAttendance({ accountId: ownerId, type: "out" });
    mockState.cookie = sessionCookieFor(ownerId, "owner", ownerEmail);

    const target = await targetOf(() => deleteCheckInRecordAction(deleteForm(checkInId)));
    expect(queryOf(target).error).toBe("attendance_delete_dependent");
    expect(await attendanceRows()).toBe(2);
    expect((await auditRowsFor(checkInId)).length).toBe(0);
  });

  it("allows the check-in after the dependent check-out is removed", async () => {
    const before = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const checkInId = await insertAttendance({ accountId: ownerId, type: "in", recordedAt: before });
    const checkOutId = await insertAttendance({ accountId: ownerId, type: "out" });
    mockState.cookie = sessionCookieFor(ownerId, "owner", ownerEmail);

    const outTarget = await targetOf(() => deleteCheckInRecordAction(deleteForm(checkOutId)));
    expect(queryOf(outTarget).histDeleted).toBe("1");
    const inTarget = await targetOf(() => deleteCheckInRecordAction(deleteForm(checkInId)));
    expect(queryOf(inTarget).histDeleted).toBe("1");
    expect(await attendanceRows()).toBe(0);
    expect((await auditRowsFor(checkInId)).length).toBe(1);
  });

  it("allows deleting an open check-in with no later check-out", async () => {
    const checkInId = await insertAttendance({ accountId: ownerId, type: "in" });
    mockState.cookie = sessionCookieFor(ownerId, "owner", ownerEmail);

    const target = await targetOf(() => deleteCheckInRecordAction(deleteForm(checkInId)));
    expect(queryOf(target).histDeleted).toBe("1");
    expect(await attendanceRows()).toBe(0);
  });

  it("hides the trash on the dependent check-in but keeps it on the check-out", async () => {
    const before = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    await insertAttendance({ accountId: ownerId, type: "in", recordedAt: before });
    await insertAttendance({ accountId: ownerId, type: "out" });
    mockState.cookie = sessionCookieFor(ownerId, "owner", ownerEmail);

    const html = await renderPage();
    expect(trashCount(html)).toBe(1);
  });

  it("lets a teacher delete their own check-out first, then the check-in", async () => {
    const before = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const checkInId = await insertAttendance({
      accountId: teacherId,
      type: "in",
      recordedAt: before,
    });
    const checkOutId = await insertAttendance({ accountId: teacherId, type: "out" });
    mockState.cookie = sessionCookieFor(teacherId, "staff", teacherEmail);

    const blocked = await targetOf(() => deleteCheckInRecordAction(deleteForm(checkInId)));
    expect(queryOf(blocked).error).toBe("attendance_delete_dependent");
    expect(await attendanceRows()).toBe(2);

    const outTarget = await targetOf(() => deleteCheckInRecordAction(deleteForm(checkOutId)));
    expect(queryOf(outTarget).histDeleted).toBe("1");
    const inTarget = await targetOf(() => deleteCheckInRecordAction(deleteForm(checkInId)));
    expect(queryOf(inTarget).histDeleted).toBe("1");
    expect(await attendanceRows()).toBe(0);
  });
});
