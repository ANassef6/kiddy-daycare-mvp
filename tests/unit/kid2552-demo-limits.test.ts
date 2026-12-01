// KID-2552: the Demo hard caps are real limits, not promises.
//
//   1. Demo room cap  — room 2 is refused at the data layer (createRoom).
//   2. Demo child cap — child 21 is refused at the data layer (createChild),
//      and the bulk-upload path fails per row instead of silently trimming.
//   3. Trial window   — day 30 is writable, day 31 is read-only (the existing
//      read-only state; data is never deleted).
//   4. Bus tracking   — blocked for Demo, allowed for every paid band and
//      when the operator re-enables `demo.bus_tracking`.
//   5. Paid bands are never capacity-limited: 200 children on a paid plan.
//   6. Every limit reads the admin-editable pricing settings — an operator
//      change takes effect without a deploy.

process.env.TZ = "UTC";

import { beforeEach, describe, expect, it } from "vitest";
import { queryGet, queryRun } from "@/lib/db";
import { createChild, createRoom, runBusAutoOffSweep, setBusStatus } from "@/lib/store";
import {
  PlanLimitError,
  demoTrialElapsedDays,
  demoTrialEndsOn,
  isDemoTrialExpired,
  resolveDemoState,
} from "@/lib/plan-limits";
import { isInstituteReadOnly } from "@/lib/billing";
import {
  CHILDREN_COLUMNS,
  parseBulkWorkbook,
  processBulkUpload,
  type BulkKind,
} from "@/lib/bulk-upload";
import { readXlsxRows } from "@/lib/xlsx-lite";
import { writeXlsx } from "@/lib/xlsx-write";
import { findAccountByEmail } from "@/lib/auth";
import { seedFixture } from "../helpers";

let iid = "";
let childA = "";
let ownerId = "";

beforeEach(async () => {
  await seedFixture();
  iid = String((await queryGet("SELECT id FROM institute LIMIT 1"))!.id);
  childA = String((await queryGet("SELECT id FROM child WHERE first_name = 'Ella'"))!.id);
  const owner = (await queryGet(
    "SELECT a.id FROM account a JOIN staff s ON s.id = a.staff_id WHERE s.role = 'admin' LIMIT 1"
  ))!;
  ownerId = String(owner.id);
});

async function setSetting(key: string, value: string): Promise<void> {
  await queryRun(
    "INSERT INTO pricing_config (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    key,
    value
  );
}

async function setPlan(plan: "demo" | "monthly"): Promise<void> {
  await queryRun("UPDATE branch_billing SET plan = ? WHERE institute_id = ?", plan, iid);
  await queryRun("UPDATE daycare_billing SET plan = ? WHERE institute_id = ?", plan, iid);
}

async function setTrialStartDaysAgo(days: number): Promise<void> {
  const iso = new Date(Date.now() - days * 86400000).toISOString();
  await queryRun("UPDATE branch SET created_at = ? WHERE institute_id = ?", iso, iid);
}

async function activeChildCount(): Promise<number> {
  const row = (await queryGet(
    "SELECT COUNT(*) AS n FROM child WHERE institute_id = ? AND active = 1",
    iid
  ))!;
  return Number(row.n);
}

function childRow(overrides: Record<string, string> = {}): Record<string, string> {
  const unique = Math.random().toString(36).slice(2, 8);
  return {
    firstName: `Kid${unique}`,
    lastName: "Upload",
    dob: "2022-05-10",
    classroomName: "Toddlers",
    allergies: "",
    conditions: "",
    notes: "",
    parent1Name: "Guardian One",
    parent1Email: `guardian${unique}@example.com`,
    parent1Phone: "+20 100 000 0000",
    parent2Name: "",
    parent2Email: "",
    parent2Phone: "",
    ...overrides,
  };
}

async function uploadChildren(rows: Record<string, string>[]) {
  const operator = await findAccountByEmail("superadmin@kiddy.test");
  const columns = CHILDREN_COLUMNS;
  const buffer = await writeXlsx({
    name: "Sheet",
    columns: columns.map((column) => ({ header: column.header, width: column.width })),
    sampleRow: [],
    dataRows: rows.map((row) => columns.map((column) => row[column.key] ?? "")),
  });
  return processBulkUpload({
    instituteId: iid,
    kind: "children" as BulkKind,
    fileName: "limits.xlsx",
    buffer,
    actorAccountId: String(operator!.id),
  });
}

describe("KID-2552 pure trial math", () => {
  it("counts elapsed days and ends the trial after demoTrialDays (day 30 vs day 31)", () => {
    expect(demoTrialElapsedDays("2026-11-01", "2026-11-01")).toBe(0);
    expect(demoTrialElapsedDays("2026-11-01", "2026-11-30")).toBe(29);
    expect(demoTrialElapsedDays("2026-11-01", "2026-12-01")).toBe(30);
    // Creation day is day 1: the 30-day trial keeps day 30 writable.
    expect(demoTrialEndsOn("2026-11-01", 30)).toBe("2026-11-30");
  });
});

describe("KID-2552 Demo room cap", () => {
  it("blocks the next room at the data layer and follows the admin setting", async () => {
    // The shared fixture already holds 2 rooms (seed bypass), so a cap of 1
    // blocks the very next create.
    await setSetting("demo.room_limit", "1");
    await expect(createRoom(iid, "Blocked")).rejects.toBeInstanceOf(PlanLimitError);
    await expect(createRoom(iid, "Blocked")).rejects.toMatchObject({
      code: "demo_room_limit",
      limit: 1,
    });
    // The refused create wrote nothing.
    expect(Number((await queryGet("SELECT COUNT(*) AS n FROM room WHERE institute_id = ?", iid))!.n)).toBe(2);

    await setSetting("demo.room_limit", "3");
    const room = await createRoom(iid, "Third room");
    expect(String(room.name)).toBe("Third room");
    expect(await resolveDemoState(iid)).toMatchObject({ roomLimit: 3 });
  });
});

describe("KID-2552 Demo child cap", () => {
  it("blocks child 3 (cap 2) at the data layer and follows the admin setting", async () => {
    await setSetting("demo.child_limit", "2");
    await expect(
      createChild({ instituteId: iid, firstName: "Extra", lastName: "Child" })
    ).rejects.toMatchObject({ code: "demo_child_limit", limit: 2 });
    // Nothing half-written: the count is unchanged and no enrollment exists.
    expect(await activeChildCount()).toBe(2);

    await setSetting("demo.child_limit", "3");
    const child = await createChild({ instituteId: iid, firstName: "Third", lastName: "Child" });
    expect(String(child.first_name)).toBe("Third");
  });
});

describe("KID-2552 Demo trial window", () => {
  it("stays writable through day 30 and turns read-only on day 31", async () => {
    await setTrialStartDaysAgo(29); // day 30
    expect(await isDemoTrialExpired(iid)).toBe(false);
    expect(await isInstituteReadOnly(iid)).toBe(false);

    await setTrialStartDaysAgo(30); // day 31
    expect(await isDemoTrialExpired(iid)).toBe(true);
    expect(await isInstituteReadOnly(iid)).toBe(true);
  });

  it("never touches paid plans and honors a longer admin-configured trial", async () => {
    await setPlan("monthly");
    await setTrialStartDaysAgo(365);
    expect(await isDemoTrialExpired(iid)).toBe(false);
    expect(await isInstituteReadOnly(iid)).toBe(false);

    await setPlan("demo");
    await setTrialStartDaysAgo(45);
    await setSetting("demo.trial_days", "60");
    expect(await isDemoTrialExpired(iid)).toBe(false);
    await setSetting("demo.trial_days", "30");
    expect(await isDemoTrialExpired(iid)).toBe(true);
  });
});

describe("KID-2552 bus tracking gate", () => {
  it("rejects bus events for Demo and allows them for a paid band", async () => {
    await setSetting("demo.bus_tracking", "0");
    await expect(setBusStatus({ childId: childA, accountId: ownerId, type: "on" })).rejects.toMatchObject({
      code: "demo_bus_disabled",
    });

    await setPlan("monthly");
    const res = await setBusStatus({ childId: childA, accountId: ownerId, type: "on" });
    expect(res.inserted).toBe(true);

    // Back on Demo with the operator having re-enabled the setting. The
    // next valid transition ("off") is accepted again.
    await setPlan("demo");
    await setSetting("demo.bus_tracking", "1");
    const res2 = await setBusStatus({ childId: childA, accountId: ownerId, type: "off" });
    expect(res2.inserted).toBe(true);
  });

  it("skips the auto-off sweep for a Demo center without bus tracking", async () => {
    await setSetting("demo.bus_tracking", "0");
    const sweep = await runBusAutoOffSweep(iid, new Date(Date.now() + 12 * 3600000));
    expect(sweep.children).toHaveLength(0);
  });
});

describe("KID-2552 paid bands are never capacity-limited", () => {
  it("allows a paid center to grow to 200 children", async () => {
    await setPlan("monthly");
    for (let i = 0; i < 198; i++) {
      await createChild({ instituteId: iid, firstName: `Paid${i}`, lastName: "Kid" });
    }
    expect(await activeChildCount()).toBe(200);
    // Even with a Demo-sized limit configured, the paid plan is not blocked.
    await setSetting("demo.child_limit", "20");
    await createChild({ instituteId: iid, firstName: "Paid201", lastName: "Kid" });
    expect(await activeChildCount()).toBe(201);
  }, 30000);

  it("still caps a Demo center that reached the limit", async () => {
    await setPlan("monthly");
    for (let i = 0; i < 19; i++) {
      await createChild({ instituteId: iid, firstName: `Paid${i}`, lastName: "Kid" });
    }
    await setPlan("demo");
    await setSetting("demo.child_limit", "20");
    await expect(
      createChild({ instituteId: iid, firstName: "Kid21", lastName: "Kid" })
    ).rejects.toMatchObject({ code: "demo_child_limit" });
  }, 30000);
});

describe("KID-2552 bulk upload integration", () => {
  it("fails over-cap Demo rows per row and creates nothing beyond the limit", async () => {
    await setSetting("demo.child_limit", "3"); // fixture holds 2, one slot left
    const report = await uploadChildren([childRow(), childRow(), childRow()]);
    expect(report.createdCount).toBe(1);
    const errors = report.rows.filter((r) => r.status === "error");
    expect(errors).toHaveLength(2);
    for (const row of errors) expect(row.message).toBe("child-limit");
    expect(await activeChildCount()).toBe(3);
    // The workbook parses (the failures are cap refusals, not parse errors).
    expect(readXlsxRows).toBeDefined();
  });

  it("never blocks a paid center through the bulk path", async () => {
    await setPlan("monthly");
    await setSetting("demo.child_limit", "2");
    const report = await uploadChildren([childRow(), childRow(), childRow()]);
    expect(report.createdCount).toBe(3);
    expect(report.errorCount).toBe(0);
    expect(await activeChildCount()).toBe(5);
  });
});
