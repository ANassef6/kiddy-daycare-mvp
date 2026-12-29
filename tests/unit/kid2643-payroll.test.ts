// KID-2643 backend foundation tests: permission matrix, branch isolation, the
// pay-line calculator, month attendance, the run lifecycle (draft → approved →
// locked → reopen), expense idempotency, advances (FIFO + partial settlement)
// and the PDF/CSV writers.

import { beforeEach, describe, expect, it } from "vitest";
import {
  addAttendanceCorrection,
  approveRun,
  calculatePayLine,
  computeStaffMonthAttendance,
  getOrCreateRun,
  listPayConfigs,
  lockRun,
  markLinePaid,
  ownPayslipLineIds,
  payrollBranchFilter,
  payrollScope,
  postRunExpenses,
  rebuildRunLines,
  reopenRun,
  setRolePermission,
  updateRunLine,
  upsertBranchRule,
  upsertPayConfig,
  type PayrollScope,
} from "@/lib/payroll";
import { paymentListCsv, payslipPdf } from "@/lib/payroll-pdf";
import { createAccount } from "@/lib/auth";
import { queryAll, queryGet, queryRun, uid } from "@/lib/db";
import { seedFixture } from "../helpers";

let iid: string;
let ownerAcc: string;
let branchA: string;
let branchB: string;
let staffA: string;
let staffB: string;

const ownerScope: PayrollScope = { can: true, allBranches: true, branchIds: [] };

async function insertBranch(name: string): Promise<string> {
  const id = uid();
  await queryRun("INSERT INTO branch (id, institute_id, name) VALUES (?, ?, ?)", id, iid, name);
  return id;
}

async function insertStaff(name: string): Promise<string> {
  const id = uid();
  await queryRun("INSERT INTO staff (id, institute_id, full_name, role) VALUES (?, ?, ?, 'carer')", id, iid, name);
  return id;
}

async function insertEvent(staffId: string, kind: string, at: string): Promise<void> {
  await queryRun("INSERT INTO staff_status (id, staff_id, kind, created_at) VALUES (?, ?, ?, ?)", uid(), staffId, kind, at);
}

async function insertSchedule(staffId: string, dayOfWeek: number, start: string, end: string): Promise<void> {
  await queryRun(
    "INSERT INTO staff_schedule (id, staff_id, day_of_week, start_time, end_time) VALUES (?, ?, ?, ?, ?)",
    uid(),
    staffId,
    dayOfWeek,
    start,
    end
  );
}

async function insertAdvance(
  staffId: string,
  amount: number,
  paidAmount: number,
  grantedAt: string,
  deductMonth: string
): Promise<void> {
  await queryRun(
    `INSERT INTO payroll_advance (id, institute_id, staff_id, branch_id, amount, paid_amount, granted_at, deduct_month, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open')`,
    uid(),
    iid,
    staffId,
    branchA,
    amount,
    paidAmount,
    grantedAt,
    deductMonth
  );
}

async function staffLine(runId: string, staffId: string) {
  return queryGet("SELECT * FROM payroll_run_line WHERE run_id = ? AND staff_id = ?", runId, staffId);
}

beforeEach(async () => {
  await seedFixture();
  iid = String((await queryGet("SELECT id FROM institute LIMIT 1"))!.id);
  ownerAcc = String((await queryGet("SELECT id FROM account WHERE role = 'owner'"))!.id);
  branchA = await insertBranch("Alpha");
  branchB = await insertBranch("Beta");
  staffA = await insertStaff("Amira");
  staffB = await insertStaff("Bilal");
});

describe("permission matrix", () => {
  it("owner is always fully enabled", async () => {
    const scope = await payrollScope(iid, ownerAcc, "owner");
    expect(scope.can).toBe(true);
    expect(scope.allBranches).toBe(true);
    expect(await payrollBranchFilter(scope)).toBe("*");
  });

  it("denies a role with no rows, grants an enabled row, revokes with enabled=0", async () => {
    expect((await payrollScope(iid, ownerAcc, "manager")).can).toBe(false);
    await setRolePermission(iid, "manager", null, true, ownerAcc);
    const granted = await payrollScope(iid, ownerAcc, "manager");
    expect(granted.can).toBe(true);
    expect(granted.allBranches).toBe(true);
    await setRolePermission(iid, "manager", null, false, ownerAcc);
    expect((await payrollScope(iid, ownerAcc, "manager")).can).toBe(false);
  });

  it("grants another role a single branch and filters by it", async () => {
    await setRolePermission(iid, "viewer", branchA, true, ownerAcc);
    const scope = await payrollScope(iid, ownerAcc, "viewer");
    expect(scope.can).toBe(true);
    expect(scope.allBranches).toBe(false);
    expect(scope.branchIds).toEqual([branchA]);
    expect(await payrollBranchFilter(scope)).toEqual([branchA]);
  });

  it("audits permission changes", async () => {
    await setRolePermission(iid, "manager", null, true, ownerAcc);
    const row = await queryGet("SELECT * FROM audit_event WHERE action = 'payroll_permission_update'");
    expect(row).toBeTruthy();
  });
});

describe("branch isolation", () => {
  it("listPayConfigs and rebuilt runs stay inside the scope; out-of-scope writes throw", async () => {
    await upsertPayConfig(iid, ownerScope, { staffId: staffA, branchId: branchA, salaryType: "monthly", basePay: 3000 }, ownerAcc);
    await upsertPayConfig(iid, ownerScope, { staffId: staffB, branchId: branchB, salaryType: "monthly", basePay: 2500 }, ownerAcc);
    const scopeA: PayrollScope = { can: true, allBranches: false, branchIds: [branchA] };

    const configs = await listPayConfigs(iid, scopeA);
    expect(configs.map((r) => String(r.staff_id))).toEqual([staffA]);
    expect(String(configs[0].branch_name)).toBe("Alpha");

    await expect(
      upsertPayConfig(iid, scopeA, { staffId: staffB, branchId: branchB, salaryType: "monthly", basePay: 100 }, ownerAcc)
    ).rejects.toThrow("out-of-scope");

    const run = await getOrCreateRun(iid, "2026-01", ownerAcc);
    await rebuildRunLines(iid, scopeA, String(run.id));
    const lines = await queryAll("SELECT * FROM payroll_run_line WHERE run_id = ?", String(run.id));
    expect(lines.map((l) => String(l.staff_id))).toEqual([staffA]);

    const all = await listPayConfigs(iid, ownerScope);
    expect(all.length).toBe(2);
  });
});

describe("calculatePayLine totals", () => {
  it("monthly salary follows the binding formula", () => {
    const r = calculatePayLine({
      salaryType: "monthly",
      basePay: 3000,
      fixedAllowance: 200,
      workedDays: 20,
      workedMinutes: 9600,
      overtimeMinutes: 120,
      absentDays: 1,
      lateMinutes: 30,
      unpaidLeaveDays: 1,
      overtimeMultiplier: 1.5,
      standardDailyHours: 8,
      absenceDayDeduction: 100,
      lateDeductionPerMinute: 5,
      bonus: 50,
      penalty: 25,
      advanceDeduction: 300,
      adjustment: 10,
    });
    expect(r.basePay).toBe(3000);
    expect(r.allowances).toBe(200);
    expect(r.overtimePay).toBe(37.5);
    expect(r.absenceDeduction).toBe(100);
    expect(r.lateDeduction).toBe(150);
    expect(r.unpaidLeaveDeduction).toBe(100);
    expect(r.gross).toBe(3237.5);
    expect(r.net).toBe(2622.5);
  });

  it("daily salary pays per worked day", () => {
    const r = calculatePayLine({
      salaryType: "daily",
      basePay: 100,
      fixedAllowance: 0,
      workedDays: 18,
      workedMinutes: 0,
      overtimeMinutes: 60,
      absentDays: 0,
      lateMinutes: 0,
      unpaidLeaveDays: 0,
      overtimeMultiplier: 1.5,
      standardDailyHours: 8,
      absenceDayDeduction: 0,
      lateDeductionPerMinute: 0,
      bonus: 0,
      penalty: 0,
      advanceDeduction: 0,
      adjustment: 0,
    });
    expect(r.basePay).toBe(1800);
    expect(r.overtimePay).toBe(18.75);
    expect(r.gross).toBe(1818.75);
    expect(r.net).toBe(1818.75);
  });

  it("hourly salary pays per worked minute", () => {
    const r = calculatePayLine({
      salaryType: "hourly",
      basePay: 25,
      fixedAllowance: 50,
      workedDays: 0,
      workedMinutes: 960,
      overtimeMinutes: 120,
      absentDays: 0,
      lateMinutes: 0,
      unpaidLeaveDays: 3,
      overtimeMultiplier: 2,
      standardDailyHours: 8,
      absenceDayDeduction: 0,
      lateDeductionPerMinute: 0,
      bonus: 0,
      penalty: 0,
      advanceDeduction: 0,
      adjustment: 0,
    });
    expect(r.basePay).toBe(400);
    expect(r.overtimePay).toBe(100);
    expect(r.unpaidLeaveDeduction).toBe(0);
    expect(r.gross).toBe(550);
    expect(r.net).toBe(550);
  });

  it("rounds every output to 2 decimals", () => {
    const r = calculatePayLine({
      salaryType: "monthly",
      basePay: 1000.25,
      fixedAllowance: 0,
      workedDays: 0,
      workedMinutes: 0,
      overtimeMinutes: 61,
      absentDays: 0,
      lateMinutes: 0,
      unpaidLeaveDays: 1,
      overtimeMultiplier: 1.5,
      standardDailyHours: 8,
      absenceDayDeduction: 0,
      lateDeductionPerMinute: 0,
      bonus: 0,
      penalty: 0,
      advanceDeduction: 0,
      adjustment: 0,
    });
    expect(r.overtimePay).toBe(6.36);
    expect(r.unpaidLeaveDeduction).toBe(33.34);
    expect(r.gross).toBe(1006.61);
    expect(r.net).toBe(973.27);
  });

  it("uses the per-hour overtime rate override when set", () => {
    const r = calculatePayLine({
      salaryType: "monthly",
      basePay: 3000,
      fixedAllowance: 0,
      workedDays: 0,
      workedMinutes: 0,
      overtimeMinutes: 60,
      absentDays: 0,
      lateMinutes: 0,
      unpaidLeaveDays: 0,
      overtimeMultiplier: 1.5,
      standardDailyHours: 8,
      absenceDayDeduction: 0,
      lateDeductionPerMinute: 0,
      bonus: 0,
      penalty: 0,
      advanceDeduction: 0,
      adjustment: 0,
      overtimeRate: 30,
    });
    expect(r.overtimePay).toBe(30);
  });
});

describe("attendance computation", () => {
  beforeEach(async () => {
    await upsertBranchRule(
      iid,
      ownerScope,
      { branchId: branchA, standardDailyHours: 8, lateGraceMinutes: 15, lateDeductionPerMinute: 2, absenceDayDeduction: 100 },
      ownerAcc
    );
    await upsertPayConfig(iid, ownerScope, { staffId: staffA, branchId: branchA, salaryType: "monthly", basePay: 3000 }, ownerAcc);
    await insertSchedule(staffA, 1, "08:00", "16:00");
    await insertEvent(staffA, "checkin", "2026-01-05 08:20:00");
    await insertEvent(staffA, "out", "2026-01-05 17:30:00");
  });

  it("computes worked/late/overtime/absent days from the ledger, schedule and corrections", async () => {
    const config = await queryGet("SELECT * FROM payroll_config WHERE staff_id = ?", staffA);
    const attendance = await computeStaffMonthAttendance(iid, staffA, "2026-01", config);
    expect(attendance.workedDays).toBe(1);
    expect(attendance.workedMinutes).toBe(550);
    expect(attendance.overtimeMinutes).toBe(70);
    expect(attendance.absentDays).toBe(3);
    expect(attendance.lateMinutes).toBe(5);

    const day5 = attendance.days.find((d) => d.date === "2026-01-05")!;
    expect(day5.lateMinutes).toBe(5);
    expect(day5.overtimeMinutes).toBe(70);
    expect(day5.absent).toBe(false);
    const day12 = attendance.days.find((d) => d.date === "2026-01-12")!;
    expect(day12.absent).toBe(true);

    await addAttendanceCorrection(
      iid,
      ownerScope,
      { month: "2026-01", staffId: staffA, workDate: "2026-01-19", kind: "late_minutes", value: 42, reason: "gate queue" },
      ownerAcc
    );
    const after = await computeStaffMonthAttendance(iid, staffA, "2026-01", config);
    const day19 = after.days.find((d) => d.date === "2026-01-19")!;
    expect(day19.lateMinutes).toBe(42);
    expect(day19.corrected).toBe(true);
    expect(attendance.lateMinutes).toBe(5);
  });

  it("rebuild turns attendance + branch rule into the draft line", async () => {
    const run = await getOrCreateRun(iid, "2026-01", ownerAcc);
    await rebuildRunLines(iid, ownerScope, String(run.id));
    const line = await staffLine(String(run.id), staffA);
    expect(line).toBeTruthy();
    expect(Number(line!.overtime_minutes)).toBe(70);
    expect(Number(line!.overtime_pay)).toBe(21.88);
    expect(Number(line!.late_minutes)).toBe(5);
    expect(Number(line!.late_deduction)).toBe(10);
    expect(Number(line!.absence_deduction)).toBe(300);
    expect(Number(line!.gross)).toBe(3021.88);
    expect(Number(line!.net)).toBe(2711.88);
  });

  it("corrections require a reason, upsert by key, audit, and are rejected once the run is not draft", async () => {
    await addAttendanceCorrection(
      iid,
      ownerScope,
      { month: "2026-01", staffId: staffA, workDate: "2026-01-19", kind: "late_minutes", value: 10, reason: "traffic" },
      ownerAcc
    );
    await addAttendanceCorrection(
      iid,
      ownerScope,
      { month: "2026-01", staffId: staffA, workDate: "2026-01-19", kind: "late_minutes", value: 20, reason: "updated after review" },
      ownerAcc
    );
    const rows = await queryAll(
      "SELECT * FROM payroll_attendance_correction WHERE staff_id = ? AND month = ?",
      staffA,
      "2026-01"
    );
    expect(rows.length).toBe(1);
    expect(Number(rows[0].value)).toBe(20);
    expect(await queryGet("SELECT * FROM audit_event WHERE action = 'payroll_correction'")).toBeTruthy();

    await expect(
      addAttendanceCorrection(
        iid,
        ownerScope,
        { month: "2026-07", staffId: staffA, workDate: "2026-07-06", kind: "absent", value: 1, reason: " " },
        ownerAcc
      )
    ).rejects.toThrow("reason-required");

    const run = await getOrCreateRun(iid, "2026-07", ownerAcc);
    await rebuildRunLines(iid, ownerScope, String(run.id));
    await approveRun(iid, ownerScope, String(run.id), ownerAcc);
    await expect(
      addAttendanceCorrection(
        iid,
        ownerScope,
        { month: "2026-07", staffId: staffA, workDate: "2026-07-06", kind: "absent", value: 1, reason: "sick day" },
        ownerAcc
      )
    ).rejects.toThrow("payroll-run-locked");
  });
});

describe("run lifecycle", () => {
  it("draft → approve → lock rejects edits; reopen requires a reason and writes audit", async () => {
    await upsertPayConfig(iid, ownerScope, { staffId: staffA, branchId: branchA, salaryType: "monthly", basePay: 3000 }, ownerAcc);
    const run = await getOrCreateRun(iid, "2026-02", ownerAcc);
    const again = await getOrCreateRun(iid, "2026-02", ownerAcc);
    expect(String(again.id)).toBe(String(run.id));
    expect(String(run.currency)).toBe("EGP");
    expect(String(run.status)).toBe("draft");

    await rebuildRunLines(iid, ownerScope, String(run.id));
    const line = await staffLine(String(run.id), staffA);
    const lineId = String(line!.id);
    await updateRunLine(iid, ownerScope, lineId, { bonus: 100 });
    let refreshed = await staffLine(String(run.id), staffA);
    expect(Number(refreshed!.net)).toBe(3100);

    await approveRun(iid, ownerScope, String(run.id), ownerAcc);
    const approved = await queryGet("SELECT * FROM payroll_run WHERE id = ?", String(run.id));
    expect(String(approved!.status)).toBe("approved");
    const snapshot = JSON.parse(String(approved!.snapshot));
    expect(snapshot.lines.length).toBe(1);
    expect(snapshot.lines[0].net).toBe(3100);
    expect(snapshot.currency).toBe("EGP");
    expect(snapshot.lines[0].inputs.overtimeMultiplier).toBe(1.5);

    await lockRun(iid, ownerScope, String(run.id), ownerAcc);
    const locked = await queryGet("SELECT * FROM payroll_run WHERE id = ?", String(run.id));
    expect(String(locked!.status)).toBe("locked");
    await expect(updateRunLine(iid, ownerScope, lineId, { bonus: 1 })).rejects.toThrow("payroll-run-locked");

    await markLinePaid(iid, ownerScope, lineId, ownerAcc, "TRF-1");
    refreshed = await staffLine(String(run.id), staffA);
    expect(Number(refreshed!.paid)).toBe(1);
    expect(String(refreshed!.payment_ref)).toBe("TRF-1");

    await expect(reopenRun(iid, ownerScope, String(run.id), "   ", ownerAcc)).rejects.toThrow("reason-required");
    await reopenRun(iid, ownerScope, String(run.id), "wrong overtime inputs", ownerAcc);
    const reopened = await queryGet("SELECT * FROM payroll_run WHERE id = ?", String(run.id));
    expect(String(reopened!.status)).toBe("draft");
    const audit = await queryGet("SELECT * FROM audit_event WHERE action = 'payroll_run_reopen'");
    expect(audit).toBeTruthy();
    expect(String(audit!.summary)).toContain("wrong overtime inputs");

    const expenses = await queryAll("SELECT * FROM expense WHERE source = 'payroll' AND source_id = ?", String(run.id));
    expect(expenses.length).toBe(1);
    await approveRun(iid, ownerScope, String(run.id), ownerAcc);
    const expensesAfter = await queryAll("SELECT * FROM expense WHERE source = 'payroll' AND source_id = ?", String(run.id));
    expect(expensesAfter.length).toBe(1);
  });

  it("exposes only the linked staff's own payslip lines", async () => {
    await upsertPayConfig(iid, ownerScope, { staffId: staffA, branchId: branchA, salaryType: "monthly", basePay: 3000 }, ownerAcc);
    const run = await getOrCreateRun(iid, "2026-08", ownerAcc);
    await rebuildRunLines(iid, ownerScope, String(run.id));
    await approveRun(iid, ownerScope, String(run.id), ownerAcc);
    const line = await staffLine(String(run.id), staffA);

    const acc = await createAccount({ email: "amira@test", password: "x", fullName: "Amira", role: "staff" });
    await queryRun("UPDATE account SET staff_id = ? WHERE id = ?", staffA, String(acc.id));
    expect(await ownPayslipLineIds(String(acc.id))).toEqual([String(line!.id)]);
    expect(await ownPayslipLineIds(ownerAcc)).toEqual([]);
    expect(await ownPayslipLineIds("")).toEqual([]);
  });
});

describe("expense idempotency", () => {
  it("posts exactly one expense per branch and stays idempotent", async () => {
    await upsertPayConfig(iid, ownerScope, { staffId: staffA, branchId: branchA, salaryType: "monthly", basePay: 3000 }, ownerAcc);
    await upsertPayConfig(iid, ownerScope, { staffId: staffB, branchId: branchB, salaryType: "monthly", basePay: 1200 }, ownerAcc);
    const run = await getOrCreateRun(iid, "2026-03", ownerAcc);
    await rebuildRunLines(iid, ownerScope, String(run.id));
    await approveRun(iid, ownerScope, String(run.id), ownerAcc);

    const expenses = await queryAll("SELECT * FROM expense WHERE source = 'payroll' AND source_id = ?", String(run.id));
    expect(expenses.length).toBe(2);
    expect(expenses.map((e) => Number(e.amount)).sort((a, b) => a - b)).toEqual([1200, 3000]);
    expect(expenses.every((e) => String(e.currency) === "EGP")).toBe(true);
    expect(expenses.every((e) => String(e.category) === "salary")).toBe(true);

    await postRunExpenses(iid, String(run.id), ownerAcc);
    const after = await queryAll("SELECT * FROM expense WHERE source = 'payroll' AND source_id = ?", String(run.id));
    expect(after.length).toBe(2);
    expect(after.map((e) => Number(e.amount)).sort((a, b) => a - b)).toEqual([1200, 3000]);
    expect(await queryGet("SELECT * FROM audit_event WHERE action = 'payroll_expense_post'")).toBeTruthy();
  });
});

describe("advances", () => {
  beforeEach(async () => {
    await upsertPayConfig(iid, ownerScope, { staffId: staffA, branchId: branchA, salaryType: "monthly", basePay: 3000 }, ownerAcc);
  });

  it("plans the open balance FIFO and settles everything on approval", async () => {
    const run = await getOrCreateRun(iid, "2026-04", ownerAcc);
    await insertAdvance(staffA, 500, 0, "2026-03-20 10:00:00", "2026-04");
    await insertAdvance(staffA, 300, 0, "2026-03-25 10:00:00", "2026-04");
    await rebuildRunLines(iid, ownerScope, String(run.id));
    const line = await staffLine(String(run.id), staffA);
    expect(Number(line!.advance_deduction)).toBe(800);
    expect(Number(line!.net)).toBe(2200);

    await approveRun(iid, ownerScope, String(run.id), ownerAcc);
    const advances = await queryAll("SELECT * FROM payroll_advance WHERE staff_id = ? ORDER BY granted_at", staffA);
    expect(advances.map((a) => String(a.status))).toEqual(["settled", "settled"]);
    expect(advances.map((a) => Number(a.paid_amount))).toEqual([500, 300]);
  });

  it("caps the deduction at what fits and stays partially open", async () => {
    const run = await getOrCreateRun(iid, "2026-05", ownerAcc);
    await insertAdvance(staffA, 4000, 0, "2026-04-01 10:00:00", "2026-05");
    await rebuildRunLines(iid, ownerScope, String(run.id));
    const line = await staffLine(String(run.id), staffA);
    expect(Number(line!.advance_deduction)).toBe(3000);
    expect(Number(line!.net)).toBe(0);

    await approveRun(iid, ownerScope, String(run.id), ownerAcc);
    const advance = await queryGet("SELECT * FROM payroll_advance WHERE staff_id = ?", staffA);
    expect(Number(advance!.paid_amount)).toBe(3000);
    expect(String(advance!.status)).toBe("open");
  });

  it("plans only the remaining open balance of a partially paid advance", async () => {
    const run = await getOrCreateRun(iid, "2026-06", ownerAcc);
    await insertAdvance(staffA, 500, 200, "2026-05-01 10:00:00", "2026-06");
    await rebuildRunLines(iid, ownerScope, String(run.id));
    const line = await staffLine(String(run.id), staffA);
    expect(Number(line!.advance_deduction)).toBe(300);
    expect(Number(line!.net)).toBe(2700);

    await approveRun(iid, ownerScope, String(run.id), ownerAcc);
    const advance = await queryGet("SELECT * FROM payroll_advance WHERE staff_id = ?", staffA);
    expect(Number(advance!.paid_amount)).toBe(500);
    expect(String(advance!.status)).toBe("settled");
  });
});

describe("payslip PDF and payment list CSV", () => {
  it("renders a PDF that starts with %PDF and contains the net amount", () => {
    const bytes = payslipPdf({
      centerName: "Sunshine Daycare",
      month: "2026-02",
      currency: "EGP",
      staffName: 'Amira "A"',
      branchName: "Alpha",
      salaryType: "monthly",
      basePay: 3000,
      allowances: 0,
      overtimePay: 0,
      absenceDeduction: 0,
      lateDeduction: 0,
      unpaidLeaveDeduction: 0,
      bonus: 100,
      penalty: 0,
      advanceDeduction: 0,
      adjustment: 0,
      gross: 3100,
      net: 3100,
    });
    expect(bytes instanceof Uint8Array).toBe(true);
    const text = Buffer.from(bytes).toString("latin1");
    expect(text.startsWith("%PDF")).toBe(true);
    expect(text).toContain("EGP 3100.00");
    expect(text).toContain("Payslip 2026-02");
    expect(text).toContain("not a tax or statutory document");
  });

  it("CSV has headers, the net value and RFC4180 quoting", () => {
    const csv = paymentListCsv(
      [
        {
          staff: 'Amira "A"',
          branch: "Alpha",
          month: "2026-02",
          salaryType: "monthly",
          gross: 3100,
          deductions: 0,
          net: 3100,
          paid: true,
          paidAt: "2026-03-05T10:00:00Z",
          paymentRef: "TRF-1",
        },
      ],
      { centerName: "Sunshine Daycare" }
    );
    const lines = csv.split("\r\n");
    expect(lines[0]).toBe(
      '"staff","branch","month","salary type","gross","total deductions","net","paid","paid at","payment ref"'
    );
    expect(csv).toContain('"3100.00"');
    expect(csv).toContain('"yes"');
    expect(csv).toContain('"TRF-1"');
    expect(csv).toContain('"Amira ""A"""');
  });
});
