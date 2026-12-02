// KID-2554: the operator-managed Demo-enforcement exemption
// (`institute.demo_exempt`). Sunshine, the sales-demo tenant, is an old Demo
// center, so KID-2552 made it read-only and capped it; the exemption lifts
// the enforcement for one operator-picked daycare while every other Demo
// center keeps all four KID-2552 limits.
//
//   1. Exempt Demo — not read-only at day 31, room/child caps and the bus
//      gate do not apply, bulk upload works past the child cap.
//   2. Non-exempt Demo — all four limits still enforce (trial, room, child,
//      bus) exactly as KID-2552 shipped.
//   3. Paid plans — unchanged: no limits either way, the exemption flag is
//      inert, and the tenant still resolves as not-Demo.
//   4. isDemo survives the exemption — billing/reporting still see a Demo
//      tenant.

process.env.TZ = "UTC";

import { beforeEach, describe, expect, it } from "vitest";
import { queryGet, queryRun } from "@/lib/db";
import { createChild, createRoom, setBusStatus } from "@/lib/store";
import { PlanLimitError, resolveDemoState } from "@/lib/plan-limits";
import { isInstituteReadOnly } from "@/lib/billing";
import {
  CHILDREN_COLUMNS,
  processBulkUpload,
  type BulkKind,
} from "@/lib/bulk-upload";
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

async function setExempt(exempt: boolean): Promise<void> {
  await queryRun("UPDATE institute SET demo_exempt = ? WHERE id = ?", exempt ? 1 : 0, iid);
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
    lastName: "Exempt",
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
    fileName: "exempt.xlsx",
    buffer,
    actorAccountId: String(operator!.id),
  });
}

describe("KID-2554 exempt Demo tenant", () => {
  it("is not read-only at day 31 and keeps isDemo for billing/reporting", async () => {
    await setTrialStartDaysAgo(30); // day 31 of the 30-day trial
    await setExempt(true);
    const state = await resolveDemoState(iid);
    expect(state.isDemo).toBe(true); // still a Demo tenant for billing
    expect(state.demoExempt).toBe(true);
    expect(state.trialExpired).toBe(false);
    expect(await isInstituteReadOnly(iid)).toBe(false);

    // The exemption is the operator's, not a plan change: unchecking it on
    // the same old tenant restores the read-only state immediately.
    await setExempt(false);
    expect((await resolveDemoState(iid)).trialExpired).toBe(true);
    expect(await isInstituteReadOnly(iid)).toBe(true);
  });

  it("can create rooms and children past the Demo caps", async () => {
    await setExempt(true);
    // The fixture holds 2 rooms and 2 children; caps of 1 and 2 would block
    // the next create on a non-exempt Demo center.
    await queryRun(
      "INSERT INTO pricing_config (key, value) VALUES ('demo.room_limit', '1') ON CONFLICT (key) DO UPDATE SET value = '1'"
    );
    await queryRun(
      "INSERT INTO pricing_config (key, value) VALUES ('demo.child_limit', '2') ON CONFLICT (key) DO UPDATE SET value = '2'"
    );
    const room = await createRoom(iid, "Demo room three");
    expect(String(room.name)).toBe("Demo room three");
    const child = await createChild({ instituteId: iid, firstName: "Third", lastName: "Child" });
    expect(String(child.first_name)).toBe("Third");
    expect(await activeChildCount()).toBe(3);
  });

  it("allows bus tracking without touching the demo.bus_tracking setting", async () => {
    await setExempt(true);
    await queryRun(
      "INSERT INTO pricing_config (key, value) VALUES ('demo.bus_tracking', '0') ON CONFLICT (key) DO UPDATE SET value = '0'"
    );
    expect((await resolveDemoState(iid)).busTrackingAllowed).toBe(true);
    const res = await setBusStatus({ childId: childA, accountId: ownerId, type: "on" });
    expect(res.inserted).toBe(true);
  });

  it("lets the bulk upload exceed the child cap (per-row, no silent trim)", async () => {
    await setExempt(true);
    await queryRun(
      "INSERT INTO pricing_config (key, value) VALUES ('demo.child_limit', '2') ON CONFLICT (key) DO UPDATE SET value = '2'"
    );
    const report = await uploadChildren([childRow(), childRow()]);
    expect(report.createdCount).toBe(2);
    expect(report.errorCount).toBe(0);
    expect(await activeChildCount()).toBe(4);
  });
});

describe("KID-2554 non-exempt Demo keeps the KID-2552 enforcement", () => {
  it("enforces the trial read-only state, room cap, child cap and bus gate", async () => {
    await setExempt(false);
    await setTrialStartDaysAgo(30); // day 31
    await queryRun(
      "INSERT INTO pricing_config (key, value) VALUES ('demo.room_limit', '1') ON CONFLICT (key) DO UPDATE SET value = '1'"
    );
    await queryRun(
      "INSERT INTO pricing_config (key, value) VALUES ('demo.child_limit', '2') ON CONFLICT (key) DO UPDATE SET value = '2'"
    );
    await queryRun(
      "INSERT INTO pricing_config (key, value) VALUES ('demo.bus_tracking', '0') ON CONFLICT (key) DO UPDATE SET value = '0'"
    );

    const state = await resolveDemoState(iid);
    expect(state.demoExempt).toBe(false);
    expect(state.trialExpired).toBe(true);
    expect(await isInstituteReadOnly(iid)).toBe(true);
    await expect(createRoom(iid, "Blocked")).rejects.toMatchObject({
      code: "demo_room_limit",
      limit: 1,
    });
    await expect(createRoom(iid, "Blocked")).rejects.toBeInstanceOf(PlanLimitError);
    await expect(
      createChild({ instituteId: iid, firstName: "Blocked", lastName: "Child" })
    ).rejects.toMatchObject({ code: "demo_child_limit", limit: 2 });
    await expect(
      setBusStatus({ childId: childA, accountId: ownerId, type: "on" })
    ).rejects.toMatchObject({ code: "demo_bus_disabled" });
    expect(await activeChildCount()).toBe(2);
  });
});

describe("KID-2554 paid plans are unchanged by the exemption", () => {
  it("resolves a monthly center as not-Demo with no limits either way", async () => {
    await setPlan("monthly");
    await setTrialStartDaysAgo(365);
    await setExempt(false);
    const before = await resolveDemoState(iid);
    expect(before.isDemo).toBe(false);
    expect(before.trialExpired).toBe(false);
    expect(before.busTrackingAllowed).toBe(true);

    // The flag is inert on a paid center: nothing about the plan shape moves.
    await setExempt(true);
    const after = await resolveDemoState(iid);
    expect(after.isDemo).toBe(false);
    expect(after.demoExempt).toBe(true);
    expect(after.trialExpired).toBe(false);
    expect(after.busTrackingAllowed).toBe(true);
    expect(await isInstituteReadOnly(iid)).toBe(false);
    const res = await setBusStatus({ childId: childA, accountId: ownerId, type: "on" });
    expect(res.inserted).toBe(true);
  });
});
