// KID-2568: the closing-day registry. The pure scope/range gate (daycare vs
// classroom, inclusive ranges, unaffected days), the store gate helper used
// by every check-in path, the legacy `institute.closing_days` seed absorption,
// and the create fan-out notification to all parents + all staff.

// Force UTC so every date manipulation in this suite is deterministic
// regardless of the host timezone.
process.env.TZ = "UTC";

import { beforeEach, describe, expect, it } from "vitest";
import { queryGet, queryAll, queryRun } from "@/lib/db";
import { seedFixture, mustGet } from "../helpers";
import {
  closingCoversDate,
  closingDatesLabel,
  closingGateFor,
} from "@/lib/closing-days";
import {
  createClosingDay,
  closingDayGateForChild,
  closingDayGateForDaycare,
  closingBannerFor,
  listClosingDays,
  notifyClosingDay,
  deleteClosingDay,
} from "@/lib/store";

let iid: string;
let roomA: string;
let roomB: string;
let childA: string;

// Fixed weekday in fixtures. Jan 5 2026 == Monday (getDay() === 1), a plain
// open day (the fixture has no working-hours config for it).
const MONDAY_NOON = new Date(2026, 0, 5, 12, 0, 0, 0);

const daycare = (startDate: string, endDate = startDate) => ({
  scope: "daycare",
  roomId: null,
  startDate,
  endDate,
});
const classroom = (roomId: string, startDate: string, endDate = startDate) => ({
  scope: "classroom",
  roomId,
  startDate,
  endDate,
});

beforeEach(async () => {
  await seedFixture();
  iid = String((await queryGet("SELECT id FROM institute LIMIT 1"))!.id);
  roomA = String((await queryGet("SELECT id FROM room WHERE name = 'Toddlers'"))!.id);
  roomB = String((await queryGet("SELECT id FROM room WHERE name = 'Preschool'"))!.id);
  childA = String((await queryGet("SELECT id FROM child WHERE first_name = 'Ella'"))!.id);
});

describe("closingGateFor (pure gate)", () => {
  it("a daycare-scope closing affects every child, with or without a room", () => {
    const closings = [daycare("2026-01-05")];
    expect(closingGateFor(closings, null, "2026-01-05").closed).toBe(true);
    expect(closingGateFor(closings, roomA, "2026-01-05").closed).toBe(true);
    expect(closingGateFor(closings, roomB, "2026-01-05").closed).toBe(true);
  });

  it("a classroom-scope closing affects only that room's children", () => {
    const closings = [classroom(roomA, "2026-01-05")];
    expect(closingGateFor(closings, roomA, "2026-01-05").closed).toBe(true);
    expect(closingGateFor(closings, roomB, "2026-01-05").closed).toBe(false);
    expect(closingGateFor(closings, null, "2026-01-05").closed).toBe(false);
  });

  it("the range is inclusive on both ends", () => {
    const closings = [daycare("2026-01-05", "2026-01-07")];
    expect(closingCoversDate(closings[0], "2026-01-04")).toBe(false);
    expect(closingGateFor(closings, roomA, "2026-01-05").closed).toBe(true);
    expect(closingGateFor(closings, roomA, "2026-01-06").closed).toBe(true);
    expect(closingGateFor(closings, roomA, "2026-01-07").closed).toBe(true);
    expect(closingGateFor(closings, roomA, "2026-01-08").closed).toBe(false);
  });

  it("other days are unaffected", () => {
    const closings = [daycare("2026-01-05"), classroom(roomB, "2026-01-06", "2026-01-08")];
    expect(closingGateFor(closings, roomB, "2026-01-05").closed).toBe(true);
    expect(closingGateFor(closings, roomA, "2026-01-06").closed).toBe(false);
    expect(closingGateFor(closings, roomA, "2026-01-09").closed).toBe(false);
  });

  it("labels a single date and an inclusive range", () => {
    expect(closingDatesLabel("2026-01-05", "2026-01-05")).toBe("2026-01-05");
    expect(closingDatesLabel("2026-01-05", "2026-01-07")).toBe("2026-01-05 – 2026-01-07");
  });
});

describe("store closing-day gate (every check-in path uses this one helper)", () => {
  it("blocks all children on a daycare-scope day and clears the next day", async () => {
    const row = await createClosingDay({
      instituteId: iid,
      scope: "daycare",
      startDate: "2026-01-05",
      endDate: "2026-01-05",
    });
    expect(row.scope).toBe("daycare");
    const gate = await closingDayGateForChild(iid, roomA, MONDAY_NOON);
    expect(gate.closed).toBe(true);
    expect(gate.dates).toBe("2026-01-05");
    expect(gate.daycareName).toBeTruthy();
    expect(await closingDayGateForChild(iid, roomA, new Date(2026, 0, 6, 12)).then((g) => g.closed)).toBe(false);
  });

  it("blocks only the closed classroom's children", async () => {
    await createClosingDay({
      instituteId: iid,
      scope: "classroom",
      roomId: roomA,
      startDate: "2026-01-05",
      endDate: "2026-01-06",
    });
    const toddler = await closingDayGateForChild(iid, roomA, MONDAY_NOON);
    expect(toddler.closed).toBe(true);
    expect(toddler.scope).toBe("classroom");
    expect(toddler.roomName).toBe("Toddlers");
    const preschool = await closingDayGateForChild(iid, roomB, MONDAY_NOON);
    expect(preschool.closed).toBe(false);
  });

  it("the daycare-wide staff gate only reacts to daycare-scope closings", async () => {
    await createClosingDay({
      instituteId: iid,
      scope: "classroom",
      roomId: roomA,
      startDate: "2026-01-05",
      endDate: "2026-01-05",
    });
    expect((await closingDayGateForDaycare(iid, MONDAY_NOON)).closed).toBe(false);
    await createClosingDay({
      instituteId: iid,
      scope: "daycare",
      startDate: "2026-01-06",
      endDate: "2026-01-07",
    });
    const gate = await closingDayGateForDaycare(iid, new Date(2026, 0, 7, 12));
    expect(gate.closed).toBe(true);
    expect(gate.dates).toBe("2026-01-06 – 2026-01-07");
  });

  it("cancelling (deleting) the row reopens the day", async () => {
    const row = await createClosingDay({
      instituteId: iid,
      scope: "daycare",
      startDate: "2026-01-05",
      endDate: "2026-01-05",
    });
    expect((await closingDayGateForChild(iid, null, MONDAY_NOON)).closed).toBe(true);
    await deleteClosingDay(iid, String(row.id));
    expect((await closingDayGateForChild(iid, null, MONDAY_NOON)).closed).toBe(false);
  });
});

describe("closingBannerFor (shared home-surface banner data)", () => {
  it("shows a daycare-scope closing to every viewer and only on the covered day", async () => {
    await createClosingDay({
      instituteId: iid,
      scope: "daycare",
      startDate: "2026-01-05",
      endDate: "2026-01-05",
      title: "Holiday",
    });
    const on = await closingBannerFor(iid, [roomA, roomB], MONDAY_NOON);
    expect(on.closings).toHaveLength(1);
    expect(on.closings[0].scope).toBe("daycare");
    expect(on.instituteName).toBeTruthy();
    expect(on.today).toBe("2026-01-05");
    const nextDay = await closingBannerFor(iid, [roomA], new Date(2026, 0, 6, 12));
    expect(nextDay.closings).toHaveLength(0);
  });

  it("shows a classroom closing only to viewers with a child in that room", async () => {
    await createClosingDay({
      instituteId: iid,
      scope: "classroom",
      roomId: roomA,
      startDate: "2026-01-05",
      endDate: "2026-01-06",
    });
    const inRoom = await closingBannerFor(iid, [roomA], MONDAY_NOON);
    expect(inRoom.closings).toHaveLength(1);
    expect(inRoom.closings[0].roomName).toBeTruthy();
    const otherRoom = await closingBannerFor(iid, [roomB], MONDAY_NOON);
    expect(otherRoom.closings).toHaveLength(0);
    const noRoom = await closingBannerFor(iid, [null], MONDAY_NOON);
    expect(noRoom.closings).toHaveLength(0);
  });
});

describe("legacy institute.closing_days absorption", () => {
  it("absorbs the seed array into daycare-scope rows and clears the column", async () => {
    await queryRun(
      "UPDATE institute SET closing_days = ? WHERE id = ?",
      JSON.stringify(["2026-01-05", "2026-01-12", "not-a-date"]),
      iid
    );
    const rows = await listClosingDays(iid);
    const absorbed = rows.filter((r) => r.scope === "daycare");
    expect(absorbed.map((r) => String(r.start_date)).sort()).toEqual(["2026-01-05", "2026-01-12"]);
    expect(String((await mustGet("SELECT closing_days FROM institute WHERE id = ?", iid)).closing_days)).toBe("[]");
    expect((await closingDayGateForChild(iid, null, MONDAY_NOON)).closed).toBe(true);
  });
});

describe("closing-day notification fan-out (create)", () => {
  it("notifies every parent AND every staff account of the institute once", async () => {
    const parents = await queryAll(
      `SELECT DISTINCT fm.account_id FROM family_member fm
       JOIN child c ON c.id = fm.child_id
       JOIN account a ON a.id = fm.account_id
       WHERE c.institute_id = ? AND a.role = 'parent'`,
      iid
    );
    const staff = await queryAll(
      `SELECT DISTINCT a.id FROM account a
       JOIN staff s ON s.id = a.staff_id
       WHERE s.institute_id = ? AND s.active = 1`,
      iid
    );
    expect(parents.length).toBeGreaterThan(0);
    expect(staff.length).toBeGreaterThan(0);

    const row = await createClosingDay({
      instituteId: iid,
      scope: "daycare",
      startDate: "2026-01-05",
      endDate: "2026-01-07",
      title: "Winter break",
      note: "Building maintenance",
    });
    await notifyClosingDay(iid, row, "created");

    const notices = await queryAll(
      "SELECT account_id, kind, payload, ref FROM notification WHERE activity = 'attendance' AND kind LIKE 'closing_%'"
    );
    const notified = new Set(notices.map((n) => String(n.account_id)));
    for (const p of parents) expect(notified.has(String(p.account_id))).toBe(true);
    for (const s of staff) expect(notified.has(String(s.id))).toBe(true);
    expect(notices.length).toBe(parents.length + staff.length);
    for (const n of notices) {
      expect(String(n.kind)).toBe("closing_created");
      expect(String(n.ref)).toBe(`closing-created-${String(row.id)}`);
      const payload = JSON.parse(String(n.payload));
      expect(payload.scope).toBe("daycare");
      expect(payload.dates).toBe("2026-01-05 – 2026-01-07");
    }

    const before = notices.length;
    await notifyClosingDay(iid, row, "created");
    const replayed = await queryAll(
      "SELECT COUNT(*) c FROM notification WHERE activity = 'attendance' AND kind LIKE 'closing_%'"
    );
    expect(Number(replayed[0].c)).toBe(before);
  });

  it("an edit is a real re-notice with its own ref, and a cancel too", async () => {
    const row = await createClosingDay({
      instituteId: iid,
      scope: "daycare",
      startDate: "2026-01-05",
      endDate: "2026-01-05",
    });
    await notifyClosingDay(iid, row, "created");
    const updated = { ...row, end_date: "2026-01-06" };
    await notifyClosingDay(iid, updated, "updated");
    const cancelled = await notifyClosingDay(iid, row, "cancelled").then(() =>
      queryAll("SELECT ref FROM notification WHERE kind IN ('closing_updated','closing_cancelled')")
    );
    const refs = cancelled.map((n) => String(n.ref));
    expect(refs).toContain(`closing-updated-${String(row.id)}-2026-01-05-2026-01-06`);
    expect(refs).toContain(`closing-cancelled-${String(row.id)}`);
  });
});
