// KID-2550: check-in/out history.
//
//   1. attendanceHistoryForChild returns the raw events for a center-local
//      range, newest first, with the writing account and source marker.
//   2. The range normalizer defaults to today, clamps to 30 days, and collapses
//      an inverted window.
//   3. The attendance CSV export honors a chosen day and a capped from/to
//      range instead of always exporting today, and applies classroom scope.

process.env.TZ = "UTC";

import { beforeEach, describe, expect, it, vi } from "vitest";

const mockState = vi.hoisted(() => ({ token: "" }));

vi.mock("next/headers", () => ({
  headers: () => {
    const entries: Record<string, string> = {};
    if (mockState.token) entries.cookie = `kiddy_sess=${mockState.token}`;
    return new Headers(entries);
  },
  cookies: () => ({
    get: (name: string) =>
      name === "kiddy_sess" && mockState.token ? { name, value: mockState.token } : undefined,
    set: () => undefined,
  }),
}));

import { GET } from "@/app/api/export/route";
import { createAccount, createSessionToken } from "@/lib/auth";
import { queryGet, queryRun } from "@/lib/db";
import {
  ATTENDANCE_HISTORY_MAX_DAYS,
  attendanceHistoryForChild,
  createStaff,
  normalizeAttendanceHistoryRange,
  setBusStatus,
} from "@/lib/store";
import { seedFixture } from "../helpers";

let iid = "";
let childA = "";
let childB = "";
let roomA = "";
let ownerId = "";
let ownerName = "";

function ownerCookie(): string {
  return createSessionToken({
    accountId: ownerId,
    role: "owner",
    email: "trois4ever+admin@gmail.com",
    emailConfirmed: true,
  } as never);
}

async function addEvent(
  childId: string,
  type: "in" | "out",
  at: string,
  opts: { source?: string; isEdit?: boolean; accountId?: string } = {}
): Promise<void> {
  const id = `ci-${Math.random().toString(36).slice(2)}`;
  await queryRun(
    "INSERT INTO check_in (id, child_id, account_id, type, is_edit, recorded_at, source) VALUES (?, ?, ?, ?, ?, ?, ?)",
    id,
    childId,
    opts.accountId ?? ownerId,
    type,
    opts.isEdit ? 1 : 0,
    at,
    opts.source ?? null
  );
}

beforeEach(async () => {
  mockState.token = "";
  await seedFixture();
  iid = String((await queryGet("SELECT id FROM institute LIMIT 1"))!.id);
  const ella = (await queryGet("SELECT id, room_id FROM child WHERE first_name = 'Ella'"))!;
  childA = String(ella.id);
  roomA = String(ella.room_id);
  const leo = (await queryGet("SELECT id, room_id FROM child WHERE first_name = 'Leo'"))!;
  childB = String(leo.id);
  const owner = (await queryGet("SELECT id, full_name FROM account WHERE role = 'owner' LIMIT 1"))!;
  ownerId = String(owner.id);
  ownerName = String(owner.full_name);
});

describe("KID-2550 attendance history range", () => {
  const today = "2026-11-30";

  it("defaults both ends to today for missing or malformed values", () => {
    expect(normalizeAttendanceHistoryRange(undefined, undefined, today)).toEqual({
      from: today,
      to: today,
    });
    expect(normalizeAttendanceHistoryRange("nope", "2026-13-01", today)).toEqual({
      from: today,
      to: today,
    });
  });

  it("clamps the start to the 30-day window and collapses an inverted range", () => {
    const capped = normalizeAttendanceHistoryRange("2026-01-01", today, today);
    expect(capped.to).toBe(today);
    expect(capped.from).toBe("2026-11-01");
    // Exactly the cap (30 days inclusive) is preserved.
    expect(normalizeAttendanceHistoryRange("2026-11-01", today, today)).toEqual({
      from: "2026-11-01",
      to: today,
    });
    expect(ATTENDANCE_HISTORY_MAX_DAYS).toBe(30);

    expect(normalizeAttendanceHistoryRange("2026-12-15", "2026-12-01", today)).toEqual({
      from: "2026-12-01",
      to: "2026-12-01",
    });
  });
});

describe("KID-2550 attendanceHistoryForChild", () => {
  it("returns the events in the center-local range, newest first, with actor and source", async () => {
    await addEvent(childA, "in", "2026-11-10T08:00:00.000Z");
    await addEvent(childA, "out", "2026-11-10T15:00:00.000Z");
    await addEvent(childA, "in", "2026-11-11T08:10:00.000Z", { isEdit: true });
    // Outside the requested window.
    await addEvent(childA, "out", "2026-11-09T15:00:00.000Z");
    // Another child must never leak into the log.
    await addEvent(childB, "in", "2026-11-11T08:05:00.000Z");

    const rows = await attendanceHistoryForChild(childA, {
      from: "2026-11-10",
      to: "2026-11-11",
    });

    expect(rows.map((r) => String(r.recorded_at))).toEqual([
      "2026-11-11T08:10:00.000Z",
      "2026-11-10T15:00:00.000Z",
      "2026-11-10T08:00:00.000Z",
    ]);
    expect(rows.map((r) => String(r.type))).toEqual(["in", "out", "in"]);
    expect(String(rows[0].is_edit)).toBe("1");
    expect(String(rows[0].recorded_by_name)).toBe(ownerName);
  });

  it("exposes the bus source written by the bus cycle", async () => {
    await setBusStatus({
      childId: childA,
      accountId: ownerId,
      type: "on",
      recordedAt: "2026-11-11T07:00:00.000Z",
    });
    await setBusStatus({
      childId: childA,
      accountId: ownerId,
      type: "off",
      recordedAt: "2026-11-11T07:30:00.000Z",
    });

    const rows = await attendanceHistoryForChild(childA, {
      from: "2026-11-11",
      to: "2026-11-11",
    });
    const busIn = rows.find((r) => String(r.type) === "in");
    expect(busIn).toBeTruthy();
    expect(String(busIn!.source)).toBe("bus");
  });

  it("defaults to the child's center-local today", async () => {
    await queryRun("UPDATE institute SET timezone = 'UTC' WHERE id = ?", iid);
    const today = new Date().toISOString().slice(0, 10);
    await addEvent(childA, "in", `${today}T08:00:00.000Z`);
    const rows = await attendanceHistoryForChild(childA);
    expect(rows.some((r) => String(r.type) === "in")).toBe(true);
  });
});

describe("KID-2550 attendance CSV export", () => {
  async function exportCsv(query: string): Promise<{ body: string; disposition: string }> {
    const res = await GET(new Request(`http://localhost/api/export?${query}`));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/csv");
    return {
      body: await res.text(),
      disposition: res.headers.get("Content-Disposition") ?? "",
    };
  }

  it("honors the chosen day and includes the day column", async () => {
    await addEvent(childA, "in", "2026-11-10T08:00:00.000Z");
    mockState.token = ownerCookie();

    const { body, disposition } = await exportCsv("type=attendance&day=2026-11-10");
    const [header, ...lines] = body.trim().split("\n");
    expect(header.split(",")).toContain("day");
    const row = lines.find((l) => l.includes("Ella"));
    expect(row).toContain('"2026-11-10"');
    expect(disposition).toContain("attendance-2026-11-10.csv");
  });

  it("exports a from/to range and caps it at 30 days", async () => {
    await addEvent(childA, "in", "2026-01-20T08:00:00.000Z");
    mockState.token = ownerCookie();

    const { body, disposition } = await exportCsv(
      "type=attendance&from=2026-01-01&to=2026-02-15"
    );
    const lines = body.trim().split("\n").slice(1);
    const days = new Set(lines.map((l) => l.split(",")[0].replace(/"/g, "")));
    expect(days.size).toBeLessThanOrEqual(30);
    expect(days.has("2026-01-17")).toBe(true);
    expect(days.has("2026-02-15")).toBe(true);
    expect(days.has("2026-01-16")).toBe(false);
    expect(disposition).toContain("attendance-2026-01-17-to-2026-02-15.csv");
  });

  it("applies classroom scope to the export", async () => {
    await addEvent(childA, "in", "2026-11-10T08:00:00.000Z");
    await addEvent(childB, "in", "2026-11-10T08:05:00.000Z");
    const staff = await createStaff({
      instituteId: iid,
      fullName: "Scoped Staff",
      role: "staff",
      roomIds: [roomA],
    });
    const staffAccount = await createAccount({
      email: "kid2550-staff@example.test",
      password: "kiddy-staff",
      fullName: "Scoped Staff",
      role: "staff",
    });
    await queryRun(
      "UPDATE account SET staff_id = ? WHERE id = ?",
      String(staff.id),
      String(staffAccount.id)
    );
    mockState.token = createSessionToken({
      accountId: String(staffAccount.id),
      role: "staff",
      email: "kid2550-staff@example.test",
      emailConfirmed: true,
    } as never);

    const { body } = await exportCsv("type=attendance&day=2026-11-10");
    expect(body).toContain("Ella");
    expect(body).not.toContain("Leo");
  });
});
