"use server";

// KID-2643 Wave 2A: portal server actions for the Payroll & HR pages.
//
// Every action follows the same shape: re-derive the session + payroll scope
// server-side (the pages 404 without a grant, the actions re-verify because a
// tampered POST must never succeed), call the lib/payroll.ts backend inside a
// try/catch, then revalidate and redirect back to the originating page with
// ?ok=1 on success or ?error=<code> on failure. The stable thrown codes of
// lib/payroll.ts map onto the payroll.errors.* dictionary keys:
//
//   payroll-forbidden        -> ?error=forbidden
//   out-of-scope             -> ?error=outOfScope
//   payroll-run-locked       -> ?error=runLocked
//   payroll-run-not-draft    -> ?error=notDraft
//   payroll-run-not-approved -> ?error=notApproved
//   payroll-run-not-locked   -> ?error=notApproved  (same family, one message)
//   reason-required          -> ?error=reasonRequired
//   anything else            -> ?error=generic
//
// The ?error= vocabulary the pages render via payroll.errors.* is exactly:
// forbidden | outOfScope | runLocked | notDraft | notApproved | reasonRequired | generic
//
// Audit rows are written inside lib/payroll.ts for every backend call — no
// double-auditing here. saveAdvance is the one mutation lib/payroll.ts does
// not own (advances are created by managers before a run exists), so it
// records its own audit_event row.

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { queryGet, queryRun, uid } from "@/lib/db";
import { recordAuditEvent } from "@/lib/audit";
import { requireSessionWithWithdrawalCheck } from "@/lib/require";
import {
  addAttendanceCorrection,
  approveRun as approveRunBackend,
  getOrCreateRun,
  lockRun as lockRunBackend,
  markLinePaid,
  payrollScopeForSession,
  rebuildRunLines,
  reopenRun as reopenRunBackend,
  setRolePermission,
  updateRunLine,
  upsertBranchRule as upsertBranchRuleBackend,
  upsertPayConfig,
  type PayrollScope,
  type RunLinePatch,
} from "@/lib/payroll";

const ERROR_QUERY_CODES: Record<string, string> = {
  "payroll-forbidden": "forbidden",
  "out-of-scope": "outOfScope",
  "payroll-run-locked": "runLocked",
  "payroll-run-not-draft": "notDraft",
  "payroll-run-not-approved": "notApproved",
  "payroll-run-not-locked": "notApproved",
  "reason-required": "reasonRequired",
};

function errorCode(err: unknown): string {
  const code = ERROR_QUERY_CODES[String((err as Error | undefined)?.message ?? "")];
  return code ?? "generic";
}

function str(value: FormDataEntryValue | null): string {
  return String(value ?? "").trim();
}

function num(value: FormDataEntryValue | null, fallback = 0): number {
  const raw = str(value);
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

function numOrNull(value: FormDataEntryValue | null): number | null {
  const raw = str(value);
  if (!raw) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

function monthOrThrow(value: FormDataEntryValue | null): string {
  const month = str(value);
  if (!MONTH_RE.test(month)) throw new Error("invalid-month");
  return month;
}

async function requirePayrollScope(): Promise<{
  accountId: string;
  instituteId: string;
  scope: PayrollScope;
}> {
  const session = await requireSessionWithWithdrawalCheck();
  const scope = await payrollScopeForSession(session);
  if (!scope.instituteId || !scope.can) throw new Error("payroll-forbidden");
  return { accountId: session.accountId, instituteId: scope.instituteId, scope };
}

// Branch visibility check mirrored from lib/payroll.ts (every backend call
// re-verifies the scope itself — this avoids a doomed round-trip).
function branchInScope(scope: PayrollScope, branchId: unknown): boolean {
  if (!scope.can) return false;
  if (scope.allBranches) return true;
  const id = branchId == null ? "" : String(branchId);
  return id !== "" && scope.branchIds.includes(id);
}

function payrollUrl(month: string, error: string): string {
  const search = new URLSearchParams({ month });
  if (error) search.set("error", error);
  else search.set("ok", "1");
  return `/portal/payroll?${search.toString()}`;
}

function subpageUrl(path: string, error: string): string {
  return error ? `${path}?error=${error}` : `${path}?ok=1`;
}

// ---------------------------------------------------------------------------
// Monthly worksheet (/portal/payroll)
// ---------------------------------------------------------------------------

// Create run = create the draft AND populate it from attendance — a fresh run
// with zero lines would only force a second click on Rebuild.
export async function createRun(formData: FormData): Promise<void> {
  let month = "";
  let error = "";
  try {
    month = monthOrThrow(formData.get("month"));
    const { accountId, instituteId, scope } = await requirePayrollScope();
    const run = await getOrCreateRun(instituteId, month, accountId);
    await rebuildRunLines(instituteId, scope, String(run.id));
  } catch (err) {
    error = errorCode(err);
  }
  revalidatePath("/portal/payroll");
  redirect(payrollUrl(month || str(formData.get("month")), error));
}

export async function rebuildRun(formData: FormData): Promise<void> {
  let month = "";
  let error = "";
  try {
    month = monthOrThrow(formData.get("month"));
    const { accountId, instituteId, scope } = await requirePayrollScope();
    const runId = str(formData.get("runId"));
    if (!runId) throw new Error("payroll-run-not-found");
    await getOrCreateRun(instituteId, month, accountId);
    await rebuildRunLines(instituteId, scope, runId);
  } catch (err) {
    error = errorCode(err);
  }
  revalidatePath("/portal/payroll");
  redirect(payrollUrl(month || str(formData.get("month")), error));
}

export async function approveRun(formData: FormData): Promise<void> {
  let month = "";
  let error = "";
  try {
    month = monthOrThrow(formData.get("month"));
    const { accountId, instituteId, scope } = await requirePayrollScope();
    await approveRunBackend(instituteId, scope, str(formData.get("runId")), accountId);
  } catch (err) {
    error = errorCode(err);
  }
  revalidatePath("/portal/payroll");
  // Approving freezes the snapshot, which is what the self-service payslips
  // list reads — refresh that page too.
  revalidatePath("/portal/payslips");
  redirect(payrollUrl(month || str(formData.get("month")), error));
}

export async function lockRun(formData: FormData): Promise<void> {
  let month = "";
  let error = "";
  try {
    month = monthOrThrow(formData.get("month"));
    const { accountId, instituteId, scope } = await requirePayrollScope();
    await lockRunBackend(instituteId, scope, str(formData.get("runId")), accountId);
  } catch (err) {
    error = errorCode(err);
  }
  revalidatePath("/portal/payroll");
  redirect(payrollUrl(month || str(formData.get("month")), error));
}

export async function reopenRun(formData: FormData): Promise<void> {
  let month = "";
  let error = "";
  try {
    month = monthOrThrow(formData.get("month"));
    const { accountId, instituteId, scope } = await requirePayrollScope();
    await reopenRunBackend(instituteId, scope, str(formData.get("runId")), str(formData.get("reason")), accountId);
  } catch (err) {
    error = errorCode(err);
  }
  revalidatePath("/portal/payroll");
  redirect(payrollUrl(month || str(formData.get("month")), error));
}

// Draft-only line edit: bonus, penalty, adjustment (+reason). Auto values are
// deliberately not editable here — overriding them needs an override_reason
// and belongs to a later wave.
export async function updateLine(formData: FormData): Promise<void> {
  let month = "";
  let error = "";
  try {
    month = monthOrThrow(formData.get("month"));
    const { instituteId, scope } = await requirePayrollScope();
    const lineId = str(formData.get("lineId"));
    if (!lineId) throw new Error("payroll-line-not-found");
    const reason = str(formData.get("reason"));
    const patch: RunLinePatch = {
      bonus: num(formData.get("bonus")),
      penalty: num(formData.get("penalty")),
      adjustment: num(formData.get("adjustment")),
    };
    if (reason) patch.adjustmentReason = reason;
    await updateRunLine(instituteId, scope, lineId, patch);
  } catch (err) {
    error = errorCode(err);
  }
  revalidatePath("/portal/payroll");
  redirect(payrollUrl(month || str(formData.get("month")), error));
}

export async function addCorrection(formData: FormData): Promise<void> {
  let month = "";
  let error = "";
  try {
    month = monthOrThrow(formData.get("month"));
    const { accountId, instituteId, scope } = await requirePayrollScope();
    const kind = str(formData.get("kind"));
    await addAttendanceCorrection(
      instituteId,
      scope,
      {
        month,
        staffId: str(formData.get("staffId")),
        workDate: str(formData.get("workDate")),
        kind: kind as "absent" | "late_minutes" | "overtime_minutes" | "unpaid_leave" | "present",
        value: num(formData.get("value")),
        reason: str(formData.get("reason")),
      },
      accountId
    );
  } catch (err) {
    error = errorCode(err);
  }
  revalidatePath("/portal/payroll");
  redirect(payrollUrl(month || str(formData.get("month")), error));
}

// Approved/locked runs only (enforced again inside markLinePaid).
export async function markPaid(formData: FormData): Promise<void> {
  let month = "";
  let error = "";
  try {
    month = monthOrThrow(formData.get("month"));
    const { accountId, instituteId, scope } = await requirePayrollScope();
    const lineId = str(formData.get("lineId"));
    if (!lineId) throw new Error("payroll-line-not-found");
    const ref = str(formData.get("paymentRef"));
    await markLinePaid(instituteId, scope, lineId, accountId, ref || undefined);
  } catch (err) {
    error = errorCode(err);
  }
  revalidatePath("/portal/payroll");
  redirect(payrollUrl(month || str(formData.get("month")), error));
}

// ---------------------------------------------------------------------------
// Pay setup (/portal/payroll/config)
// ---------------------------------------------------------------------------

export async function upsertConfig(formData: FormData): Promise<void> {
  let error = "";
  try {
    const { accountId, instituteId, scope } = await requirePayrollScope();
    await upsertPayConfig(
      instituteId,
      scope,
      {
        staffId: str(formData.get("staffId")),
        branchId: str(formData.get("branchId")),
        salaryType: str(formData.get("salaryType")) as "monthly" | "daily" | "hourly",
        basePay: num(formData.get("basePay")),
        fixedAllowance: num(formData.get("fixedAllowance")),
        overtimeRate: numOrNull(formData.get("overtimeRate")),
        absenceDayDeduction: numOrNull(formData.get("absenceDayDeduction")),
        lateDeductionPerMinute: numOrNull(formData.get("lateDeductionPerMinute")),
        startDate: str(formData.get("startDate")) || null,
        status: str(formData.get("status")) === "inactive" ? "inactive" : "active",
      },
      accountId
    );
  } catch (err) {
    error = errorCode(err);
  }
  revalidatePath("/portal/payroll");
  revalidatePath("/portal/payroll/config");
  redirect(subpageUrl("/portal/payroll/config", error));
}

export async function upsertBranchRule(formData: FormData): Promise<void> {
  let error = "";
  try {
    const { accountId, instituteId, scope } = await requirePayrollScope();
    await upsertBranchRuleBackend(
      instituteId,
      scope,
      {
        branchId: str(formData.get("branchId")),
        overtimeMultiplier: num(formData.get("overtimeMultiplier"), 1.5),
        standardDailyHours: num(formData.get("standardDailyHours"), 8),
        lateGraceMinutes: Math.round(num(formData.get("lateGraceMinutes"), 15)),
        lateDeductionPerMinute: num(formData.get("lateDeductionPerMinute")),
        absenceDayDeduction: num(formData.get("absenceDayDeduction")),
      },
      accountId
    );
  } catch (err) {
    error = errorCode(err);
  }
  revalidatePath("/portal/payroll");
  revalidatePath("/portal/payroll/config");
  redirect(subpageUrl("/portal/payroll/config", error));
}

// ---------------------------------------------------------------------------
// Advances (/portal/payroll/advances)
// ---------------------------------------------------------------------------

// Advances are created before any run exists, so lib/payroll.ts (which only
// plans and settles them) has no creator — the action owns the INSERT and its
// audit_event row. The branch is taken from the staff member's pay config so
// branch-scoped managers only ever grant advances inside their branches.
export async function saveAdvance(formData: FormData): Promise<void> {
  let error = "";
  try {
    const { accountId, instituteId, scope } = await requirePayrollScope();
    const staffId = str(formData.get("staffId"));
    const amount = num(formData.get("amount"));
    const deductMonth = monthOrThrow(formData.get("deductMonth"));
    if (!staffId) throw new Error("invalid-staff");
    if (!(amount > 0)) throw new Error("invalid-amount");
    const staff = await queryGet("SELECT id FROM staff WHERE id = ? AND institute_id = ?", staffId, instituteId);
    if (!staff) throw new Error("invalid-staff");
    const config = await queryGet("SELECT branch_id FROM payroll_config WHERE staff_id = ?", staffId);
    const branchId = config?.branch_id == null ? null : String(config.branch_id);
    if (!branchInScope(scope, branchId)) throw new Error("out-of-scope");
    const id = uid();
    await queryRun(
      `INSERT INTO payroll_advance
        (id, institute_id, staff_id, branch_id, amount, paid_amount, granted_at, deduct_month, status, note, created_by_account_id)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?, 'open', ?, ?)`,
      id,
      instituteId,
      staffId,
      branchId,
      amount,
      new Date().toISOString(),
      deductMonth,
      str(formData.get("note")) || null,
      accountId
    );
    await recordAuditEvent({
      instituteId,
      actorAccountId: accountId,
      action: "payroll_advance_create",
      entityType: "payroll_advance",
      entityId: id,
      summary: `Salary advance of ${amount.toFixed(2)} for staff ${staffId}, to deduct in ${deductMonth}`,
      metadata: { staffId, branchId, amount, deductMonth },
    });
  } catch (err) {
    error = errorCode(err);
  }
  revalidatePath("/portal/payroll");
  revalidatePath("/portal/payroll/advances");
  redirect(subpageUrl("/portal/payroll/advances", error));
}

// ---------------------------------------------------------------------------
// Role configuration (/portal/payroll/roles — owner only)
// ---------------------------------------------------------------------------

export async function setRolePermissionAction(formData: FormData): Promise<void> {
  let error = "";
  try {
    const session = await requireSessionWithWithdrawalCheck();
    // The page 404s for non-owners; the action refuses them the same way —
    // setRolePermission re-verifies the DB role a third time.
    if (session.role !== "owner") throw new Error("payroll-forbidden");
    const scope = await payrollScopeForSession(session);
    if (!scope.instituteId) throw new Error("invalid-institute");
    const role = str(formData.get("role"));
    const branchId = str(formData.get("branchId"));
    const enabled = str(formData.get("enabled")) === "1";
    await setRolePermission(scope.instituteId, role, branchId || null, enabled, session.accountId);
  } catch (err) {
    error = errorCode(err);
  }
  revalidatePath("/portal/payroll");
  revalidatePath("/portal/payroll/roles");
  redirect(subpageUrl("/portal/payroll/roles", error));
}
