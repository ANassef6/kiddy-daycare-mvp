// KID-2651 acceptance: the parent daily report section on /child/[id] shows
// the selected day's check-in/out ledger. A check-in never writes a
// daily_report row (KID-215 founder report, 2026-12-30: "checked in Becca
// yesterday but it's not showing in the daily report section"), so the page
// now reads the same check_in ledger the staff history card uses —
// parent-appropriate content only (in/out labels + times, no staff metadata),
// with an explicit empty state for days without records.

process.env.TZ = "UTC";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createAccount, createSessionToken } from "@/lib/auth";
import { queryGet, queryRun } from "@/lib/db";
import { linkFamily } from "@/lib/store";
import { getDictionary, tr } from "@/lib/i18n";
import { seedFixture } from "../helpers";

const SESSION_COOKIE = "kiddy_sess";
const sessionCookie = { value: "" };
vi.mock("next/headers", () => ({
  cookies: () => ({
    get: (name: string) => (name === SESSION_COOKIE ? { value: sessionCookie.value } : undefined),
    set: () => undefined,
  }),
  headers: () =>
    new Headers(sessionCookie.value ? { cookie: `${SESSION_COOKIE}=${sessionCookie.value}` } : undefined),
}));

// renderToStaticMarkup leaves usePathname() null; ActiveLink needs a string.
vi.mock("next/navigation", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, usePathname: () => "/" };
});

import { fmtTimeFor } from "@/lib/i18n";

const en = getDictionary("en");

function label(key: string, vars?: Record<string, string | number>): string {
  return tr(en, key, vars);
}

type NextError = { digest?: unknown; message: string };

async function expectNotFound(run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
  } catch (err) {
    const digest = String((err as NextError)?.digest ?? "");
    if (digest.startsWith("NEXT_HTTP_ERROR_FALLBACK")) return;
    if (digest.startsWith("NEXT_REDIRECT")) return;
    throw err;
  }
  throw new Error("expected the KID-372 gate to refuse the child");
}

const PAST_DAY = "2026-12-29";

let parentId: string;
let parentId2: string;
let recorderId: string;
let childId: string;
let childId2: string;

function parentCookie(id: string): string {
  return createSessionToken({
    accountId: id,
    role: "parent",
    email: "kid2651@example.test",
    emailConfirmed: true,
  } as never);
}

async function renderChild(id: string, date: string): Promise<string> {
  const { default: ChildDetailPage } = await import("@/app/child/[id]/page");
  sessionCookie.value = parentCookie(parentId);
  return renderToStaticMarkup(
    await ChildDetailPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({ date }) })
  );
}

async function insertCheckIn(
  type: "in" | "out",
  recordedAt: string,
  accountId: string,
  source: string | null = null
): Promise<void> {
  await queryRun(
    `INSERT INTO check_in (id, child_id, account_id, type, is_edit, recorded_at${source ? ", source" : ""})
     VALUES (?, ?, ?, ?, 0, ?${source ? ", ?" : ""})`,
    crypto.randomUUID(),
    childId,
    accountId,
    type,
    recordedAt,
    ...(source ? [source] : [])
  );
}

beforeEach(async () => {
  sessionCookie.value = "";
  await seedFixture();
  childId = String((await queryGet("SELECT id FROM child WHERE first_name = 'Ella'"))!.id);
  childId2 = String(
    (await queryGet("SELECT id FROM child WHERE first_name <> 'Ella' ORDER BY first_name LIMIT 1"))!.id
  );
  const owner = await queryGet("SELECT id FROM account WHERE role = 'owner' LIMIT 1");
  void owner;
  // A dedicated staff recorder whose name appears nowhere else on the page,
  // so the test can assert the recorder name never leaks into the
  // parent-facing attendance section.
  const recorder = await createAccount({
    email: "kid2651-staff@example.test",
    password: "x",
    fullName: "Staffa Recorder",
    role: "staff",
  });
  recorderId = String(recorder.id);
  const parent = await createAccount({
    email: "kid2651@example.test",
    password: "x",
    fullName: "Pat Parent",
    role: "parent",
  });
  const other = await createAccount({
    email: "kid2651-other@example.test",
    password: "x",
    fullName: "Other Parent",
    role: "parent",
  });
  parentId = String(parent.id);
  parentId2 = String(other.id);
  await linkFamily(parentId, childId, "parent");
});

afterEach(() => {
  sessionCookie.value = "";
  vi.restoreAllMocks();
});

describe("KID-2651: parent daily report shows the selected day's check-in/out", () => {
  it("renders the day's recorded check-in on the picked date", async () => {
    // 08:05 UTC with the fixture pinned to UTC; the section shows center-local
    // times either way.
    await insertCheckIn("in", "2026-12-29T08:05:00.000Z", recorderId);
    const html = await renderChild(childId, PAST_DAY);
    expect(html).toContain(label("child.attendanceTitle"));
    expect(html).toContain(label("attendance.historyIn"));
    expect(html).toContain("Checked in at 08:05");
    // Staff-only metadata stays out of the parent view.
    expect(html).not.toContain("Staffa Recorder");
    expect(html).not.toContain("geofence");
  });

  it("renders in and out pairs, including the automatic end-of-day wording", async () => {
    await insertCheckIn("in", "2026-12-29T08:05:00.000Z", recorderId);
    await insertCheckIn("out", "2026-12-29T15:30:00.000Z", recorderId);
    await insertCheckIn("in", "2026-12-28T08:00:00.000Z", recorderId);
    await insertCheckIn("out", "2026-12-28T16:00:00.000Z", recorderId, "auto_end_of_day");
    const html = await renderChild(childId, PAST_DAY);
    expect(html).toContain("Checked in at 08:05");
    expect(html).toContain("Checked out at 15:30");
    expect(html).not.toContain("08:00");
    expect(html).not.toContain("16:00");
  });

  it("shows the empty state for a day without records", async () => {
    await insertCheckIn("in", "2026-12-29T08:05:00.000Z", recorderId);
    const html = await renderChild(childId, "2026-12-23");
    expect(html).toContain(label("child.attendanceTitle"));
    expect(html).toContain(label("child.attendanceNone"));
    expect(html).not.toContain("08:05");
  });

  it("never exposes attendance for a child without a family link (KID-372 gate)", async () => {
    await insertCheckIn("in", "2026-12-29T08:05:00.000Z", recorderId);
    // The gate runs on the page for the other parent's session.
    sessionCookie.value = parentCookie(parentId2);
    await expectNotFound(async () => {
      const { default: ChildDetailPage } = await import("@/app/child/[id]/page");
      await ChildDetailPage({
        params: Promise.resolve({ id: childId }),
        searchParams: Promise.resolve({ date: PAST_DAY }),
      });
    });
  });
});

describe("KID-2651 i18n parity", () => {
  it("has the new keys in both dictionaries", () => {
    const ar = getDictionary("ar");
    for (const key of ["child.attendanceTitle", "child.attendanceNone"]) {
      expect(tr(en, key)).toBeTruthy();
      expect(tr(ar, key)).toBeTruthy();
      expect(tr(ar, key)).not.toBe(tr(en, key));
    }
    expect(fmtTimeFor("en", "2026-12-29T08:05:00.000Z", "UTC")).toBe("08:05");
  });
});
