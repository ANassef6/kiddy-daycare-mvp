// KID-2643: role-configurable Payroll and HR — server-side foundation.
//
// Everything the Wave 2 UI needs lives here: permission scope ('payroll'
// feature grants per role), pay setup + branch rule CRUD, month attendance
// computed from the staff_status ledger (lib/store.ts staffStatusEventsBetween)
// with manager corrections on top, the pure pay-line calculator, and the
// payroll run lifecycle (draft → approved → locked, reopen back to draft).
//
// Conventions pinned by the spec:
// - Money is a plain REAL decimal rounded through the single round2 helper
//   below; no integer-cents conversion anywhere.
// - Every query is portable between SQLite and Postgres (no PRAGMA, no
//   engine-specific ON CONFLICT targets — upserts use INSERT ... ON CONFLICT
//   DO NOTHING followed by an UPDATE, the codebase-wide pattern).
// - Every mutation records exactly one audit_event row (best-effort per
//   lib/audit.ts) with the action names the spec binds.
// - Locked runs reject ALL edits: every mutating function re-reads the run
//   status first instead of trusting the caller.
// - Advances are only PLANNED during rebuild (deduct min(open balance, what
//   fits under the net)); they are settled for real when the run is approved.

import {
  isUniqueViolation,
  queryAll,
  queryGet,
  queryRun,
  uid,
  type Row,
} from "./db";
import { recordAuditEvent } from "./audit";
import { DEFAULT_CURRENCY, normalizeCurrency } from "./currency";
import {
  getInstitute,
  primaryInstituteIdForAccount,
  staffStatusEventsBetween,
} from "./store";
import {
  localDayBoundsUtc,
  normalizeTimeZone,
  zonedDateKey,
  zonedMinutesOfDay,
} from "./timezone";

export const PAYROLL_PERMISSION = "payroll";

export type PayrollScope = { can: boolean; allBranches: boolean; branchIds: string[] };

export type PayrollSessionLike = { accountId?: string | null; role?: string | null } | null | undefined;

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CORRECTION_KINDS = ["absent", "late_minutes", "overtime_minutes", "unpaid_leave", "present"] as const;
export type CorrectionKind = (typeof CORRECTION_KINDS)[number];

function round2(value: number): number {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function numOr(value: unknown, fallback: number): number {
  if (value === null || value === undefined || value === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function nowIso(): string {
  return new Date().toISOString();
}

// ---------------------------------------------------------------------------
// Permission scope
// ---------------------------------------------------------------------------

// Owner role ("owner") is always fully enabled; every other role needs at
// least one enabled=1 role_permission row. Only enabled rows count — an
// enabled=0 row is an explicit revoke and can never grant by itself.
export async function payrollScope(instituteId: string, accountId: string, role: string): Promise<PayrollScope> {
  const denied: PayrollScope = { can: false, allBranches: false, branchIds: [] };
  if (!instituteId || !accountId) return denied;
  if (String(role ?? "") === "owner") return { can: true, allBranches: true, branchIds: [] };
  const rows = await queryAll(
    `SELECT branch_id, enabled FROM role_permission
     WHERE institute_id = ? AND role = ? AND permission = ?`,
    instituteId,
    String(role ?? ""),
    PAYROLL_PERMISSION
  );
  const enabled = rows.filter((row) => Number(row.enabled ?? 1) !== 0);
  if (enabled.length === 0) return denied;
  const allBranches = enabled.some((row) => row.branch_id == null);
  const branchIds = [
    ...new Set(enabled.filter((row) => row.branch_id != null).map((row) => String(row.branch_id))),
  ];
  return { can: true, allBranches, branchIds };
}

// Throws nothing — pages turn { can: false } into notFound(), APIs into 403.
export async function payrollScopeForSession(
  session: PayrollSessionLike
): Promise<PayrollScope & { instituteId: string | null }> {
  const denied = { can: false, allBranches: false, branchIds: [], instituteId: null } as PayrollScope & {
    instituteId: string | null;
  };
  try {
    const accountId = session?.accountId ? String(session.accountId) : "";
    if (!accountId) return denied;
    const instituteId = await primaryInstituteIdForAccount(accountId);
    if (!instituteId) return denied;
    const scope = await payrollScope(instituteId, accountId, String(session?.role ?? ""));
    return { ...scope, instituteId };
  } catch {
    return denied;
  }
}

// Owner-only management of the role configuration screen: the actor's account
// role is re-verified here so a tampered action cannot grant payroll access.
export async function setRolePermission(
  instituteId: string,
  role: string,
  branchId: string | null,
  enabled: boolean,
  actorAccountId: string
): Promise<void> {
  if (!instituteId) throw new Error("invalid-institute");
  const cleanRole = String(role ?? "").trim();
  if (!cleanRole) throw new Error("invalid-role");
  const actor = actorAccountId
    ? await queryGet("SELECT role FROM account WHERE id = ?", actorAccountId)
    : undefined;
  if (!actor || String(actor.role ?? "") !== "owner") throw new Error("payroll-forbidden");
  const normalizedBranch = branchId ? String(branchId) : null;
  if (normalizedBranch) {
    const branch = await queryGet(
      "SELECT id FROM branch WHERE id = ? AND institute_id = ?",
      normalizedBranch,
      instituteId
    );
    if (!branch) throw new Error("out-of-scope");
  }
  const id = uid();
  await queryRun(
    `INSERT INTO role_permission (id, institute_id, role, permission, branch_id, enabled)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT DO NOTHING`,
    id,
    instituteId,
    cleanRole,
    PAYROLL_PERMISSION,
    normalizedBranch,
    enabled ? 1 : 0
  );
  await queryRun(
    `UPDATE role_permission SET enabled = ?
     WHERE institute_id = ? AND role = ? AND permission = ? AND COALESCE(branch_id, '') = ?`,
    enabled ? 1 : 0,
    instituteId,
    cleanRole,
    PAYROLL_PERMISSION,
    normalizedBranch ?? ""
  );
  await recordAuditEvent({
    instituteId,
    actorAccountId,
    action: "payroll_permission_update",
    entityType: "role_permission",
    entityId: id,
    summary: `Payroll permission ${enabled ? "granted to" : "revoked from"} role "${cleanRole}"${
      normalizedBranch ? " (one branch)" : " (all branches)"
    }`,
    metadata: { role: cleanRole, branchId: normalizedBranch, enabled: !!enabled },
  });
}

export async function listRolePermissions(instituteId: string): Promise<Row[]> {
  return queryAll(
    `SELECT rp.*, b.name AS branch_name
     FROM role_permission rp
     LEFT JOIN branch b ON b.id = rp.branch_id
     WHERE rp.institute_id = ?
     ORDER BY rp.role, rp.permission, b.name`,
    instituteId
  );
}

// Branch visibility filter: the "*" sentinel means every branch of the
// institute (scope.allBranches); an empty array means nothing is visible.
export async function payrollBranchFilter(scope: PayrollScope): Promise<string[] | "*"> {
  if (!scope.can) return [];
  if (scope.allBranches) return "*";
  return scope.branchIds;
}

// ---------------------------------------------------------------------------
// Pay setup + branch rules
// ---------------------------------------------------------------------------

function branchInScope(scope: PayrollScope, branchId: unknown): boolean {
  if (!scope.can) return false;
  if (scope.allBranches) return true;
  const id = branchId == null ? "" : String(branchId);
  return id !== "" && scope.branchIds.includes(id);
}

function scopeClause(scope: PayrollScope, column: string): { clauses: string[]; args: string[] } {
  if (scope.allBranches) return { clauses: [], args: [] };
  return {
    clauses: [`${column} IN (${scope.branchIds.map(() => "?").join(", ")})`],
    args: scope.branchIds,
  };
}

export async function listPayConfigs(instituteId: string, scope: PayrollScope): Promise<Row[]> {
  if (!scope.can) return [];
  if (!scope.allBranches && scope.branchIds.length === 0) return [];
  const { clauses, args } = scopeClause(scope, "pc.branch_id");
  return queryAll(
    `SELECT pc.*, s.full_name AS staff_name, s.role AS staff_role, s.active AS staff_active,
            s.email AS staff_email, b.name AS branch_name
     FROM payroll_config pc
     JOIN staff s ON s.id = pc.staff_id
     LEFT JOIN branch b ON b.id = pc.branch_id
     WHERE pc.institute_id = ?${clauses.length ? ` AND ${clauses.join(" AND ")}` : ""}
     ORDER BY s.full_name, s.id`,
    instituteId,
    ...args
  );
}

export type PayConfigInput = {
  staffId: string;
  branchId: string;
  salaryType: "monthly" | "daily" | "hourly";
  basePay?: number;
  fixedAllowance?: number;
  overtimeRate?: number | null;
  absenceDayDeduction?: number | null;
  lateDeductionPerMinute?: number | null;
  startDate?: string | null;
  status?: "active" | "inactive";
};

export async function upsertPayConfig(
  instituteId: string,
  scope: PayrollScope,
  data: PayConfigInput,
  actorAccountId: string
): Promise<void> {
  if (!scope.can) throw new Error("payroll-forbidden");
  const staffId = String(data.staffId ?? "");
  const branchId = String(data.branchId ?? "");
  const salaryType = String(data.salaryType ?? "");
  if (!staffId) throw new Error("invalid-staff");
  if (salaryType !== "monthly" && salaryType !== "daily" && salaryType !== "hourly") {
    throw new Error("invalid-salary-type");
  }
  if (!branchInScope(scope, branchId)) throw new Error("out-of-scope");
  const staff = await queryGet("SELECT id FROM staff WHERE id = ? AND institute_id = ?", staffId, instituteId);
  if (!staff) throw new Error("invalid-staff");
  const branch = await queryGet("SELECT id FROM branch WHERE id = ? AND institute_id = ?", branchId, instituteId);
  if (!branch) throw new Error("out-of-scope");
  const existing = await queryGet("SELECT * FROM payroll_config WHERE staff_id = ?", staffId);
  if (existing && !branchInScope(scope, existing.branch_id)) throw new Error("out-of-scope");

  const values = [
    branchId,
    salaryType,
    round2(numOr(data.basePay, 0)),
    round2(numOr(data.fixedAllowance, 0)),
    data.overtimeRate == null ? null : round2(Number(data.overtimeRate)),
    data.absenceDayDeduction == null ? null : round2(Number(data.absenceDayDeduction)),
    data.lateDeductionPerMinute == null ? null : round2(Number(data.lateDeductionPerMinute)),
    data.startDate == null ? null : String(data.startDate),
    data.status === "inactive" ? "inactive" : "active",
  ];
  if (!existing) {
    await queryRun(
      `INSERT INTO payroll_config
        (id, institute_id, staff_id, branch_id, salary_type, base_pay, fixed_allowance,
         overtime_rate, absence_day_deduction, late_deduction_per_minute, start_date, status, updated_by_account_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT DO NOTHING`,
      uid(),
      instituteId,
      staffId,
      ...values,
      actorAccountId ?? null
    );
  }
  await queryRun(
    `UPDATE payroll_config SET branch_id = ?, salary_type = ?, base_pay = ?, fixed_allowance = ?,
       overtime_rate = ?, absence_day_deduction = ?, late_deduction_per_minute = ?, start_date = ?,
       status = ?, updated_by_account_id = ?, updated_at = ?
     WHERE staff_id = ?`,
    ...values,
    actorAccountId ?? null,
    nowIso(),
    staffId
  );
  await recordAuditEvent({
    instituteId,
    actorAccountId,
    action: "payroll_config_update",
    entityType: "payroll_config",
    entityId: staffId,
    summary: `Pay setup saved (${salaryType}) for staff ${staffId}`,
    metadata: { staffId, branchId, salaryType, status: values[8] },
  });
}

export async function listBranchRules(instituteId: string, scope: PayrollScope): Promise<Row[]> {
  if (!scope.can) return [];
  if (!scope.allBranches && scope.branchIds.length === 0) return [];
  const { clauses, args } = scopeClause(scope, "r.branch_id");
  return queryAll(
    `SELECT r.*, b.name AS branch_name
     FROM payroll_branch_rule r
     LEFT JOIN branch b ON b.id = r.branch_id
     WHERE r.institute_id = ?${clauses.length ? ` AND ${clauses.join(" AND ")}` : ""}
     ORDER BY b.name, r.branch_id`,
    instituteId,
    ...args
  );
}

export type BranchRuleInput = {
  branchId: string;
  overtimeMultiplier?: number;
  standardDailyHours?: number;
  lateGraceMinutes?: number;
  lateDeductionPerMinute?: number;
  absenceDayDeduction?: number;
};

export async function upsertBranchRule(
  instituteId: string,
  scope: PayrollScope,
  data: BranchRuleInput,
  actorAccountId: string
): Promise<void> {
  if (!scope.can) throw new Error("payroll-forbidden");
  const branchId = String(data.branchId ?? "");
  if (!branchId) throw new Error("invalid-branch");
  if (!branchInScope(scope, branchId)) throw new Error("out-of-scope");
  const branch = await queryGet("SELECT id FROM branch WHERE id = ? AND institute_id = ?", branchId, instituteId);
  if (!branch) throw new Error("out-of-scope");

  const values = [
    round2(numOr(data.overtimeMultiplier, 1.5)),
    round2(numOr(data.standardDailyHours, 8)),
    Math.max(0, Math.round(numOr(data.lateGraceMinutes, 15))),
    round2(numOr(data.lateDeductionPerMinute, 0)),
    round2(numOr(data.absenceDayDeduction, 0)),
  ];
  const existing = await queryGet("SELECT id FROM payroll_branch_rule WHERE branch_id = ?", branchId);
  if (!existing) {
    await queryRun(
      `INSERT INTO payroll_branch_rule
        (id, institute_id, branch_id, overtime_multiplier, standard_daily_hours, late_grace_minutes,
         late_deduction_per_minute, absence_day_deduction, updated_by_account_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT DO NOTHING`,
      uid(),
      instituteId,
      branchId,
      ...values,
      actorAccountId ?? null
    );
  }
  await queryRun(
    `UPDATE payroll_branch_rule SET overtime_multiplier = ?, standard_daily_hours = ?,
       late_grace_minutes = ?, late_deduction_per_minute = ?, absence_day_deduction = ?,
       updated_by_account_id = ?, updated_at = ?
     WHERE branch_id = ?`,
    ...values,
    actorAccountId ?? null,
    nowIso(),
    branchId
  );
  await recordAuditEvent({
    instituteId,
    actorAccountId,
    action: "payroll_branch_rule_update",
    entityType: "payroll_branch_rule",
    entityId: branchId,
    summary: `Payroll rules updated for branch ${branchId}`,
    metadata: { branchId },
  });
}

async function branchRuleFor(branchId: unknown): Promise<Row | undefined> {
  if (branchId == null || branchId === "") return undefined;
  return queryGet("SELECT * FROM payroll_branch_rule WHERE branch_id = ?", String(branchId));
}

// ---------------------------------------------------------------------------
// Month attendance (staff_status ledger + schedule + corrections)
// ---------------------------------------------------------------------------

export type StaffMonthDay = {
  date: string;
  workedMinutes: number;
  overtimeMinutes: number;
  absent: boolean;
  lateMinutes: number;
  unpaidLeave: boolean;
  corrected: boolean;
};

export type StaffMonthAttendance = {
  workedDays: number;
  workedMinutes: number;
  overtimeMinutes: number;
  absentDays: number;
  lateMinutes: number;
  unpaidLeaveDays: number;
  days: StaffMonthDay[];
};

function hhmmToMinutes(value: string): number {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(value ?? "").trim());
  if (!m) return 0;
  return Number(m[1]) * 60 + Number(m[2]);
}

function shiftMinutes(start: string, end: string): number {
  const s = hhmmToMinutes(start);
  const e = hhmmToMinutes(end);
  return e > s ? e - s : 0;
}

// staff_status.created_at is a UTC instant on both engines (pg returns Date,
// SQLite returns either the datetime('now') "YYYY-MM-DD HH:MM:SS" text or an
// ISO string the writer passed in) — parse all three shapes as UTC.
function eventInstant(value: unknown): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  const s = String(value ?? "").trim();
  if (!s) return null;
  const sqliteStyle = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?)$/.exec(s);
  if (sqliteStyle) return new Date(`${sqliteStyle[1]}T${sqliteStyle[2]}Z`);
  const isoNoZone = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?)$/.exec(s);
  if (isoNoZone) return new Date(`${isoNoZone[1]}Z`);
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

function nextMonth(month: string): string {
  const [year, monthNum] = month.split("-").map(Number);
  return monthNum === 12 ? `${year + 1}-01` : `${year}-${pad2(monthNum + 1)}`;
}

// Attendance for one staff month, evaluated in the CENTER's timezone
// (institute.timezone), matching the child attendance rules (KID-2436).
//
// Day model, pinned for KID-2643 v1:
// - A day is scheduled when a dated staff_schedule row exists for it, else the
//   weekly pattern row for its weekday applies; no row = not scheduled.
// - workedMinutes pairs checkin→out events inside the local day (an open
//   check-in counts until the local day end — the KID-2447 auto check-out
//   sweep normally writes the closing 'out' row).
// - lateMinutes = first check-in minutes past (scheduled start + grace);
//   no schedule = never late.
// - overtimeMinutes = workedMinutes past the day's baseline: the scheduled
//   shift length when one exists, else standard_daily_hours × 60.
// - absent = scheduled day with zero worked minutes.
// - Corrections of any kind override the computed day (corrected = true).
export async function computeStaffMonthAttendance(
  instituteId: string,
  staffId: string,
  month: string,
  config?: Row | null
): Promise<StaffMonthAttendance> {
  if (!MONTH_RE.test(String(month ?? ""))) throw new Error("invalid-month");
  const inst = await getInstitute(instituteId);
  const timeZone = normalizeTimeZone(inst?.timezone);
  const rule = await branchRuleFor(config?.branch_id);
  const standardDailyHours = numOr(rule?.standard_daily_hours, 8);
  const graceMinutes = Math.round(numOr(rule?.late_grace_minutes, 15));

  const [year, monthNum] = String(month).split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(year, monthNum, 0)).getUTCDate();

  const monthStart = localDayBoundsUtc(`${month}-01`, timeZone);
  const monthEnd = localDayBoundsUtc(`${nextMonth(String(month))}-01`, timeZone);
  const events = await staffStatusEventsBetween([staffId], monthStart.start, monthEnd.end);

  const eventsByDay = new Map<string, { kind: string; at: Date }[]>();
  for (const event of events) {
    const at = eventInstant(event.created_at);
    if (!at) continue;
    const key = zonedDateKey(at, timeZone);
    if (!key.startsWith(`${month}-`)) continue;
    const list = eventsByDay.get(key) ?? [];
    list.push({ kind: String(event.kind ?? ""), at });
    eventsByDay.set(key, list);
  }

  const corrections = await queryAll(
    "SELECT * FROM payroll_attendance_correction WHERE staff_id = ? AND month = ?",
    staffId,
    month
  );
  const correctionsByDay = new Map<string, Row[]>();
  for (const correction of corrections) {
    const key = String(correction.work_date ?? "");
    const list = correctionsByDay.get(key) ?? [];
    list.push(correction);
    correctionsByDay.set(key, list);
  }

  const schedules = await queryAll(
    "SELECT * FROM staff_schedule WHERE staff_id = ? ORDER BY day_of_week, start_time",
    staffId
  );

  const days: StaffMonthDay[] = [];
  for (let day = 1; day <= daysInMonth; day++) {
    const date = `${month}-${pad2(day)}`;
    const weekday = new Date(Date.UTC(year, monthNum - 1, day)).getUTCDay();
    const dated = schedules.find((s) => String(s.schedule_date ?? "") === date);
    const weekly = schedules.find(
      (s) => (s.schedule_date == null || String(s.schedule_date) === "") && Number(s.day_of_week) === weekday
    );
    const schedule = dated ?? weekly;
    const scheduledMinutes = schedule ? shiftMinutes(String(schedule.start_time), String(schedule.end_time)) : 0;

    const dayEvents = (eventsByDay.get(date) ?? []).sort((a, b) => a.at.getTime() - b.at.getTime());
    const bounds = localDayBoundsUtc(date, timeZone);
    let workedMs = 0;
    let openSince: number | null = null;
    let firstCheckinMinutes: number | null = null;
    for (const event of dayEvents) {
      if (event.kind === "checkin") {
        if (openSince === null) {
          openSince = event.at.getTime();
          if (firstCheckinMinutes === null) firstCheckinMinutes = zonedMinutesOfDay(event.at, timeZone);
        }
      } else if (event.kind === "out") {
        if (openSince !== null) {
          const until = Math.min(event.at.getTime(), bounds.end.getTime());
          workedMs += Math.max(0, until - openSince);
          openSince = null;
        }
      }
    }
    if (openSince !== null) workedMs += Math.max(0, bounds.end.getTime() - openSince);
    let workedMinutes = Math.round(workedMs / 60000);

    let lateMinutes = 0;
    if (schedule && firstCheckinMinutes !== null) {
      const startMinutes = hhmmToMinutes(String(schedule.start_time));
      lateMinutes = Math.max(0, firstCheckinMinutes - (startMinutes + graceMinutes));
    }
    const baselineMinutes = scheduledMinutes > 0 ? scheduledMinutes : Math.round(standardDailyHours * 60);
    let overtimeMinutes = Math.max(0, workedMinutes - baselineMinutes);
    let absent = scheduledMinutes > 0 && workedMinutes === 0;
    let unpaidLeave = false;
    let corrected = false;

    for (const correction of correctionsByDay.get(date) ?? []) {
      corrected = true;
      const kind = String(correction.kind ?? "");
      const value = numOr(correction.value, 0);
      if (kind === "absent") {
        absent = true;
        unpaidLeave = false;
        workedMinutes = 0;
        overtimeMinutes = 0;
        lateMinutes = 0;
      } else if (kind === "late_minutes") {
        lateMinutes = Math.max(0, Math.round(value));
      } else if (kind === "overtime_minutes") {
        overtimeMinutes = Math.max(0, Math.round(value));
      } else if (kind === "unpaid_leave") {
        unpaidLeave = true;
        absent = false;
        workedMinutes = 0;
        overtimeMinutes = 0;
        lateMinutes = 0;
      } else if (kind === "present") {
        absent = false;
        unpaidLeave = false;
        if (value > 0) workedMinutes = Math.round(value);
      }
    }

    days.push({ date, workedMinutes, overtimeMinutes, absent, lateMinutes, unpaidLeave, corrected });
  }

  return {
    workedDays: days.filter((d) => d.workedMinutes > 0).length,
    workedMinutes: days.reduce((sum, d) => sum + d.workedMinutes, 0),
    overtimeMinutes: days.reduce((sum, d) => sum + d.overtimeMinutes, 0),
    absentDays: days.filter((d) => d.absent).length,
    lateMinutes: days.reduce((sum, d) => sum + d.lateMinutes, 0),
    unpaidLeaveDays: days.filter((d) => d.unpaidLeave).length,
    days,
  };
}

// ---------------------------------------------------------------------------
// The pay-line calculator (pure)
// ---------------------------------------------------------------------------

export type PayLineInput = {
  salaryType: "monthly" | "daily" | "hourly";
  basePay: number;
  fixedAllowance: number;
  workedDays: number;
  workedMinutes: number;
  overtimeMinutes: number;
  absentDays: number;
  lateMinutes: number;
  unpaidLeaveDays: number;
  overtimeMultiplier: number;
  standardDailyHours: number;
  absenceDayDeduction: number;
  lateDeductionPerMinute: number;
  bonus: number;
  penalty: number;
  advanceDeduction: number;
  adjustment: number;
  // Per-hour pay override from the staff's payroll_config; the spec's formula
  // branch `overtimeRate(config) ? ... : ...`. Optional because the base
  // PayLineInput shape leaves it out; absent/0 falls back to the branch
  // multiplier path.
  overtimeRate?: number | null;
};

export type PayLineResult = {
  gross: number;
  net: number;
  overtimePay: number;
  allowances: number;
  absenceDeduction: number;
  lateDeduction: number;
  unpaidLeaveDeduction: number;
  basePay: number;
};

export function calculatePayLine(input: PayLineInput): PayLineResult {
  const salaryType = input.salaryType;
  const basePay = Math.max(0, numOr(input.basePay, 0));
  const dailyRate = salaryType === "monthly" ? basePay / 30 : salaryType === "daily" ? basePay : 0;
  const standardHours = numOr(input.standardDailyHours, 0);
  const hourlyRate = salaryType === "hourly" ? basePay : standardHours > 0 ? dailyRate / standardHours : 0;
  const basePayPart =
    salaryType === "monthly"
      ? basePay
      : salaryType === "daily"
        ? basePay * numOr(input.workedDays, 0)
        : basePay * (numOr(input.workedMinutes, 0) / 60);
  const allowances = numOr(input.fixedAllowance, 0);
  const overtimeMinutes = numOr(input.overtimeMinutes, 0);
  const overrideRate = numOr(input.overtimeRate ?? 0, 0);
  const overtimePay =
    overtimeMinutes <= 0
      ? 0
      : overrideRate > 0
        ? (overtimeMinutes / 60) * overrideRate
        : (overtimeMinutes / 60) * hourlyRate * numOr(input.overtimeMultiplier, 0);
  const absenceDeduction = numOr(input.absentDays, 0) * numOr(input.absenceDayDeduction, 0);
  const lateDeduction = Math.max(0, numOr(input.lateMinutes, 0)) * numOr(input.lateDeductionPerMinute, 0);
  const unpaidLeaveDeduction = numOr(input.unpaidLeaveDays, 0) * dailyRate;
  // Every output is rounded to 2 decimals, and net is summed from the ROUNDED
  // components so a payslip's gross, deductions and net add up exactly as
  // displayed (no independent-rounding cent drift).
  const gross = round2(basePayPart + allowances + overtimePay);
  const absenceR = round2(absenceDeduction);
  const lateR = round2(lateDeduction);
  const unpaidR = round2(unpaidLeaveDeduction);
  const bonus = round2(numOr(input.bonus, 0));
  const penalty = round2(numOr(input.penalty, 0));
  const advance = round2(numOr(input.advanceDeduction, 0));
  const adjustment = round2(numOr(input.adjustment, 0));
  const net = round2(gross + bonus + adjustment - (absenceR + lateR + unpaidR + penalty + advance));
  return {
    gross,
    net,
    overtimePay: round2(overtimePay),
    allowances: round2(allowances),
    absenceDeduction: absenceR,
    lateDeduction: lateR,
    unpaidLeaveDeduction: unpaidR,
    basePay: round2(basePayPart),
  };
}

// ---------------------------------------------------------------------------
// Runs and lifecycle
// ---------------------------------------------------------------------------

async function loadRun(instituteId: string, runId: string): Promise<Row> {
  const run = await queryGet("SELECT * FROM payroll_run WHERE id = ? AND institute_id = ?", runId, instituteId);
  if (!run) throw new Error("payroll-run-not-found");
  return run;
}

export async function getOrCreateRun(instituteId: string, month: string, actorAccountId: string): Promise<Row> {
  if (!instituteId) throw new Error("invalid-institute");
  if (!MONTH_RE.test(String(month ?? ""))) throw new Error("invalid-month");
  const existing = await queryGet(
    "SELECT * FROM payroll_run WHERE institute_id = ? AND month = ?",
    instituteId,
    month
  );
  if (existing) return existing;
  const inst = await queryGet("SELECT default_currency FROM institute WHERE id = ?", instituteId);
  const currency = normalizeCurrency(inst?.default_currency, DEFAULT_CURRENCY);
  const id = uid();
  try {
    await queryRun(
      `INSERT INTO payroll_run (id, institute_id, month, currency, status, created_by_account_id)
       VALUES (?, ?, ?, ?, 'draft', ?)`,
      id,
      instituteId,
      month,
      currency,
      actorAccountId ?? null
    );
  } catch (err) {
    // uq_payroll_run_month lost the race — the winner's run is the answer.
    if (!isUniqueViolation(err)) throw err;
    const raced = await queryGet(
      "SELECT * FROM payroll_run WHERE institute_id = ? AND month = ?",
      instituteId,
      month
    );
    if (!raced) throw err;
    return raced;
  }
  await recordAuditEvent({
    instituteId,
    actorAccountId,
    action: "payroll_run_create",
    entityType: "payroll_run",
    entityId: id,
    summary: `Payroll run created for ${month}`,
    metadata: { month, currency },
  });
  return (await queryGet("SELECT * FROM payroll_run WHERE id = ?", id))!;
}

async function scopedActiveConfigs(instituteId: string, scope: PayrollScope): Promise<Row[]> {
  if (!scope.allBranches && scope.branchIds.length === 0) return [];
  const { clauses, args } = scopeClause(scope, "branch_id");
  return queryAll(
    `SELECT * FROM payroll_config WHERE institute_id = ? AND status = 'active'${
      clauses.length ? ` AND ${clauses.join(" AND ")}` : ""
    } ORDER BY staff_id`,
    instituteId,
    ...args
  );
}

async function lineInputsFor(config: Row): Promise<{ input: PayLineInput; rule: Row | undefined }> {
  const rule = await branchRuleFor(config?.branch_id);
  const salaryTypeRaw = String(config?.salary_type ?? "monthly");
  const salaryType = salaryTypeRaw === "daily" || salaryTypeRaw === "hourly" ? salaryTypeRaw : "monthly";
  const input: PayLineInput = {
    salaryType,
    basePay: numOr(config?.base_pay, 0),
    fixedAllowance: numOr(config?.fixed_allowance, 0),
    workedDays: 0,
    workedMinutes: 0,
    overtimeMinutes: 0,
    absentDays: 0,
    lateMinutes: 0,
    unpaidLeaveDays: 0,
    overtimeMultiplier: numOr(rule?.overtime_multiplier, 1.5),
    standardDailyHours: numOr(rule?.standard_daily_hours, 8),
    // config override (NULL = branch rule) — an explicit 0 on the config wins.
    absenceDayDeduction:
      config?.absence_day_deduction != null ? numOr(config.absence_day_deduction, 0) : numOr(rule?.absence_day_deduction, 0),
    lateDeductionPerMinute:
      config?.late_deduction_per_minute != null
        ? numOr(config.late_deduction_per_minute, 0)
        : numOr(rule?.late_deduction_per_minute, 0),
    bonus: 0,
    penalty: 0,
    advanceDeduction: 0,
    adjustment: 0,
    overtimeRate: config?.overtime_rate != null ? numOr(config.overtime_rate, 0) : null,
  };
  return { input, rule };
}

// Open advances due in `month`, FIFO by granted_at, capped at the open balance
// and at what still fits under the net. Rebuild only PLANS the deduction on
// the line; the money moves when the run is approved (settleAdvances).
async function plannedAdvanceDeduction(staffId: string, month: string, netBeforeAdvance: number): Promise<number> {
  const advances = await queryAll(
    `SELECT * FROM payroll_advance WHERE staff_id = ? AND deduct_month = ? AND status = 'open'
     ORDER BY granted_at, id`,
    staffId,
    month
  );
  let remaining = Math.max(0, netBeforeAdvance);
  let planned = 0;
  for (const advance of advances) {
    if (remaining <= 0) break;
    const open = round2(numOr(advance.amount, 0) - numOr(advance.paid_amount, 0));
    if (open <= 0) continue;
    const take = Math.min(open, remaining);
    planned = round2(planned + take);
    remaining = round2(remaining - take);
  }
  return planned;
}

type LineExtras = { bonus: number; penalty: number; adjustment: number; adjustmentReason: string | null };

// Computes and upserts one staff line of a run: attendance + config + branch
// rule → calculatePayLine, then the planned advance deduction on top.
async function upsertComputedLine(run: Row, config: Row, extras: LineExtras): Promise<void> {
  const instituteId = String(run.institute_id);
  const month = String(run.month);
  const staffId = String(config.staff_id);
  const attendance = await computeStaffMonthAttendance(instituteId, staffId, month, config);
  const { input } = await lineInputsFor(config);
  const provisional = calculatePayLine({
    ...input,
    workedDays: attendance.workedDays,
    workedMinutes: attendance.workedMinutes,
    overtimeMinutes: attendance.overtimeMinutes,
    absentDays: attendance.absentDays,
    lateMinutes: attendance.lateMinutes,
    unpaidLeaveDays: attendance.unpaidLeaveDays,
    bonus: extras.bonus,
    penalty: extras.penalty,
    adjustment: extras.adjustment,
    advanceDeduction: 0,
  });
  const netBeforeAdvance = provisional.net;
  const advanceDeduction = await plannedAdvanceDeduction(staffId, month, netBeforeAdvance);
  const net = round2(netBeforeAdvance - advanceDeduction);

  const columns = {
    branch_id: config.branch_id == null ? null : String(config.branch_id),
    salary_type: input.salaryType,
    base_pay: provisional.basePay,
    allowances: provisional.allowances,
    overtime_minutes: attendance.overtimeMinutes,
    overtime_pay: provisional.overtimePay,
    absent_days: attendance.absentDays,
    absence_deduction: provisional.absenceDeduction,
    late_minutes: attendance.lateMinutes,
    late_deduction: provisional.lateDeduction,
    unpaid_leave_days: attendance.unpaidLeaveDays,
    unpaid_leave_deduction: provisional.unpaidLeaveDeduction,
    bonus: round2(extras.bonus),
    penalty: round2(extras.penalty),
    advance_deduction: advanceDeduction,
    adjustment: round2(extras.adjustment),
    adjustment_reason: extras.adjustmentReason,
    gross: provisional.gross,
    net,
  };

  const existing = await queryGet(
    "SELECT id FROM payroll_run_line WHERE run_id = ? AND staff_id = ?",
    String(run.id),
    staffId
  );
  if (existing) {
    await queryRun(
      `UPDATE payroll_run_line SET branch_id = ?, salary_type = ?, base_pay = ?, allowances = ?,
        overtime_minutes = ?, overtime_pay = ?, absent_days = ?, absence_deduction = ?,
        late_minutes = ?, late_deduction = ?, unpaid_leave_days = ?, unpaid_leave_deduction = ?,
        bonus = ?, penalty = ?, advance_deduction = ?, adjustment = ?, adjustment_reason = ?,
        gross = ?, net = ?, updated_at = ?
       WHERE id = ?`,
      columns.branch_id,
      columns.salary_type,
      columns.base_pay,
      columns.allowances,
      columns.overtime_minutes,
      columns.overtime_pay,
      columns.absent_days,
      columns.absence_deduction,
      columns.late_minutes,
      columns.late_deduction,
      columns.unpaid_leave_days,
      columns.unpaid_leave_deduction,
      columns.bonus,
      columns.penalty,
      columns.advance_deduction,
      columns.adjustment,
      columns.adjustment_reason,
      columns.gross,
      columns.net,
      nowIso(),
      String(existing.id)
    );
    return;
  }
  await queryRun(
    `INSERT INTO payroll_run_line
      (id, run_id, institute_id, staff_id, branch_id, salary_type, base_pay, allowances,
       overtime_minutes, overtime_pay, absent_days, absence_deduction, late_minutes, late_deduction,
       unpaid_leave_days, unpaid_leave_deduction, bonus, penalty, advance_deduction, adjustment,
       adjustment_reason, gross, net, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    uid(),
    String(run.id),
    instituteId,
    staffId,
    columns.branch_id,
    columns.salary_type,
    columns.base_pay,
    columns.allowances,
    columns.overtime_minutes,
    columns.overtime_pay,
    columns.absent_days,
    columns.absence_deduction,
    columns.late_minutes,
    columns.late_deduction,
    columns.unpaid_leave_days,
    columns.unpaid_leave_deduction,
    columns.bonus,
    columns.penalty,
    columns.advance_deduction,
    columns.adjustment,
    columns.adjustment_reason,
    columns.gross,
    columns.net,
    nowIso()
  );
}

// Draft only: deletes and recomputes every in-scope staff line from current
// attendance, configs, rules and open advances (manual line edits are wiped —
// that is what "recompute" means here).
export async function rebuildRunLines(instituteId: string, scope: PayrollScope, runId: string): Promise<void> {
  const run = await loadRun(instituteId, runId);
  if (!scope.can) throw new Error("payroll-forbidden");
  if (String(run.status) !== "draft") throw new Error("payroll-run-not-draft");
  const configs = await scopedActiveConfigs(instituteId, scope);
  await queryRun("DELETE FROM payroll_run_line WHERE run_id = ?", runId);
  for (const config of configs) {
    await upsertComputedLine(run, config, { bonus: 0, penalty: 0, adjustment: 0, adjustmentReason: null });
  }
}

async function recomputeStaffLine(run: Row, config: Row): Promise<void> {
  const existing = await queryGet(
    "SELECT * FROM payroll_run_line WHERE run_id = ? AND staff_id = ?",
    String(run.id),
    String(config.staff_id)
  );
  if (!existing) return;
  await upsertComputedLine(run, config, {
    bonus: numOr(existing.bonus, 0),
    penalty: numOr(existing.penalty, 0),
    adjustment: numOr(existing.adjustment, 0),
    adjustmentReason: (existing.adjustment_reason ?? null) as string | null,
  });
}

export type RunLinePatch = {
  bonus?: number;
  penalty?: number;
  adjustment?: number;
  adjustmentReason?: string | null;
  basePay?: number;
  allowances?: number;
  overtimePay?: number;
  absenceDeduction?: number;
  lateDeduction?: number;
  unpaidLeaveDeduction?: number;
  overrideReason?: string;
};

const OVERRIDE_KEYS: (keyof RunLinePatch)[] = [
  "basePay",
  "allowances",
  "overtimePay",
  "absenceDeduction",
  "lateDeduction",
  "unpaidLeaveDeduction",
];

// Draft only. Manual fields: bonus, penalty, adjustment (+adjustment_reason
// required when adjustment ≠ 0). Auto fields (base/overtime/deductions) are
// overrides and need override_reason, stored on the line's adjustment_reason.
export async function updateRunLine(
  instituteId: string,
  scope: PayrollScope,
  lineId: string,
  patch: RunLinePatch
): Promise<void> {
  const line = await queryGet("SELECT * FROM payroll_run_line WHERE id = ?", lineId);
  if (!line || String(line.institute_id) !== instituteId) throw new Error("payroll-line-not-found");
  if (!scope.can) throw new Error("payroll-forbidden");
  if (!branchInScope(scope, line.branch_id)) throw new Error("out-of-scope");
  const run = await queryGet("SELECT * FROM payroll_run WHERE id = ?", String(line.run_id));
  if (!run) throw new Error("payroll-run-not-found");
  if (String(run.status) !== "draft") throw new Error("payroll-run-locked");

  const hasOverride = OVERRIDE_KEYS.some((key) => patch[key] !== undefined);
  const existingReason = String(line.adjustment_reason ?? "").trim();
  const overrideReason = String(patch.overrideReason ?? "").trim();
  if (hasOverride && !overrideReason && !existingReason) throw new Error("reason-required");

  const next = {
    base_pay: round2(numOr(line.base_pay, 0)),
    allowances: round2(numOr(line.allowances, 0)),
    overtime_pay: round2(numOr(line.overtime_pay, 0)),
    absence_deduction: round2(numOr(line.absence_deduction, 0)),
    late_deduction: round2(numOr(line.late_deduction, 0)),
    unpaid_leave_deduction: round2(numOr(line.unpaid_leave_deduction, 0)),
    bonus: round2(numOr(line.bonus, 0)),
    penalty: round2(numOr(line.penalty, 0)),
    adjustment: round2(numOr(line.adjustment, 0)),
  };
  const setNonNegative = (key: keyof typeof next, value: unknown, name: string) => {
    const v = round2(numOr(value, 0));
    if (v < 0) throw new Error(`invalid-${name}`);
    next[key] = v;
  };
  if (patch.bonus !== undefined) setNonNegative("bonus", patch.bonus, "bonus");
  if (patch.penalty !== undefined) setNonNegative("penalty", patch.penalty, "penalty");
  if (patch.adjustment !== undefined) next.adjustment = round2(numOr(patch.adjustment, 0));
  if (patch.basePay !== undefined) setNonNegative("base_pay", patch.basePay, "base-pay");
  if (patch.allowances !== undefined) setNonNegative("allowances", patch.allowances, "allowances");
  if (patch.overtimePay !== undefined) setNonNegative("overtime_pay", patch.overtimePay, "overtime-pay");
  if (patch.absenceDeduction !== undefined) setNonNegative("absence_deduction", patch.absenceDeduction, "absence-deduction");
  if (patch.lateDeduction !== undefined) setNonNegative("late_deduction", patch.lateDeduction, "late-deduction");
  if (patch.unpaidLeaveDeduction !== undefined) {
    setNonNegative("unpaid_leave_deduction", patch.unpaidLeaveDeduction, "unpaid-leave-deduction");
  }

  const providedReason = patch.adjustmentReason !== undefined ? String(patch.adjustmentReason ?? "").trim() : null;
  if (next.adjustment !== 0 && !providedReason && !existingReason) throw new Error("reason-required");

  let adjustmentReason = existingReason;
  if (providedReason !== null) adjustmentReason = providedReason;
  else if (hasOverride && overrideReason && !existingReason) adjustmentReason = overrideReason;

  const gross = round2(next.base_pay + next.allowances + next.overtime_pay);
  const net = round2(
    gross +
      next.bonus +
      next.adjustment -
      (next.absence_deduction +
        next.late_deduction +
        next.unpaid_leave_deduction +
        next.penalty +
        numOr(line.advance_deduction, 0))
  );
  await queryRun(
    `UPDATE payroll_run_line SET base_pay = ?, allowances = ?, overtime_pay = ?,
       absence_deduction = ?, late_deduction = ?, unpaid_leave_deduction = ?,
       bonus = ?, penalty = ?, adjustment = ?, adjustment_reason = ?, gross = ?, net = ?, updated_at = ?
     WHERE id = ?`,
    next.base_pay,
    next.allowances,
    next.overtime_pay,
    next.absence_deduction,
    next.late_deduction,
    next.unpaid_leave_deduction,
    next.bonus,
    next.penalty,
    next.adjustment,
    adjustmentReason || null,
    gross,
    net,
    nowIso(),
    lineId
  );
  await recordAuditEvent({
    instituteId,
    actorAccountId: null,
    action: "payroll_run_line_update",
    entityType: "payroll_run_line",
    entityId: lineId,
    summary: `Payroll line updated for staff ${String(line.staff_id)} in ${String(run.month)}`,
    metadata: { runId: String(run.id), staffId: String(line.staff_id), fields: Object.keys(patch) },
  });
}

// Freezes the snapshot (every line plus the config/rule inputs used), settles
// advances FIFO, then posts the branch expenses.
export async function approveRun(
  instituteId: string,
  scope: PayrollScope,
  runId: string,
  actorAccountId: string
): Promise<void> {
  const run = await loadRun(instituteId, runId);
  if (!scope.can) throw new Error("payroll-forbidden");
  if (String(run.status) !== "draft") throw new Error("payroll-run-not-draft");
  const lines = await queryAll(
    `SELECT l.*, s.full_name AS staff_name
     FROM payroll_run_line l
     LEFT JOIN staff s ON s.id = l.staff_id
     WHERE l.run_id = ?
     ORDER BY s.full_name, l.id`,
    runId
  );
  const snapshotLines: unknown[] = [];
  for (const line of lines) {
    const config = await queryGet("SELECT * FROM payroll_config WHERE staff_id = ?", String(line.staff_id));
    const { input } = await lineInputsFor(config ?? { branch_id: line.branch_id });
    snapshotLines.push({
      lineId: String(line.id),
      staffId: String(line.staff_id),
      staffName: line.staff_name == null ? null : String(line.staff_name),
      branchId: line.branch_id == null ? null : String(line.branch_id),
      salaryType: String(line.salary_type ?? ""),
      basePay: numOr(line.base_pay, 0),
      allowances: numOr(line.allowances, 0),
      overtimeMinutes: numOr(line.overtime_minutes, 0),
      overtimePay: numOr(line.overtime_pay, 0),
      absentDays: numOr(line.absent_days, 0),
      absenceDeduction: numOr(line.absence_deduction, 0),
      lateMinutes: numOr(line.late_minutes, 0),
      lateDeduction: numOr(line.late_deduction, 0),
      unpaidLeaveDays: numOr(line.unpaid_leave_days, 0),
      unpaidLeaveDeduction: numOr(line.unpaid_leave_deduction, 0),
      bonus: numOr(line.bonus, 0),
      penalty: numOr(line.penalty, 0),
      advanceDeduction: numOr(line.advance_deduction, 0),
      adjustment: numOr(line.adjustment, 0),
      adjustmentReason: line.adjustment_reason == null ? null : String(line.adjustment_reason),
      gross: numOr(line.gross, 0),
      net: numOr(line.net, 0),
      paid: Number(line.paid ?? 0) !== 0,
      inputs: {
        overtimeMultiplier: input.overtimeMultiplier,
        standardDailyHours: input.standardDailyHours,
        absenceDayDeduction: input.absenceDayDeduction,
        lateDeductionPerMinute: input.lateDeductionPerMinute,
        overtimeRate: input.overtimeRate ?? null,
      },
    });
  }
  const snapshot = {
    month: String(run.month),
    currency: String(run.currency ?? ""),
    approvedAt: nowIso(),
    lines: snapshotLines,
  };
  await settleAdvances(run, lines);
  await queryRun(
    `UPDATE payroll_run SET status = 'approved', snapshot = ?, approved_by_account_id = ?, approved_at = ? WHERE id = ?`,
    JSON.stringify(snapshot),
    actorAccountId ?? null,
    nowIso(),
    runId
  );
  await recordAuditEvent({
    instituteId,
    actorAccountId,
    action: "payroll_run_approve",
    entityType: "payroll_run",
    entityId: runId,
    summary: `Payroll run ${String(run.month)} approved (${lines.length} line${lines.length === 1 ? "" : "s"})`,
    metadata: { month: String(run.month), lineCount: lines.length },
  });
  await postRunExpenses(instituteId, runId, actorAccountId);
}

async function settleAdvances(run: Row, lines: Row[]): Promise<void> {
  const month = String(run.month);
  for (const line of lines) {
    let remaining = round2(numOr(line.advance_deduction, 0));
    if (remaining <= 0) continue;
    const advances = await queryAll(
      `SELECT * FROM payroll_advance WHERE staff_id = ? AND deduct_month = ? AND status = 'open'
       ORDER BY granted_at, id`,
      String(line.staff_id),
      month
    );
    for (const advance of advances) {
      if (remaining <= 0) break;
      const open = round2(numOr(advance.amount, 0) - numOr(advance.paid_amount, 0));
      if (open <= 0) continue;
      const take = round2(Math.min(open, remaining));
      const newPaid = round2(numOr(advance.paid_amount, 0) + take);
      const settled = newPaid >= numOr(advance.amount, 0) - 0.004;
      await queryRun(
        "UPDATE payroll_advance SET paid_amount = ?, status = ? WHERE id = ?",
        newPaid,
        settled ? "settled" : "open",
        String(advance.id)
      );
      remaining = round2(remaining - take);
    }
  }
}

export async function lockRun(
  instituteId: string,
  scope: PayrollScope,
  runId: string,
  actorAccountId: string
): Promise<void> {
  const run = await loadRun(instituteId, runId);
  if (!scope.can) throw new Error("payroll-forbidden");
  if (String(run.status) !== "approved") throw new Error("payroll-run-not-approved");
  await queryRun(
    "UPDATE payroll_run SET status = 'locked', locked_by_account_id = ?, locked_at = ? WHERE id = ?",
    actorAccountId ?? null,
    nowIso(),
    runId
  );
  await recordAuditEvent({
    instituteId,
    actorAccountId,
    action: "payroll_run_lock",
    entityType: "payroll_run",
    entityId: runId,
    summary: `Payroll run ${String(run.month)} locked`,
  });
}

// Locked → draft. The posted expenses are NOT deleted; a later re-approve
// updates the same expense rows through the unique-key upsert.
export async function reopenRun(
  instituteId: string,
  scope: PayrollScope,
  runId: string,
  reason: string,
  actorAccountId: string
): Promise<void> {
  const run = await loadRun(instituteId, runId);
  if (!scope.can) throw new Error("payroll-forbidden");
  if (String(run.status) !== "locked") throw new Error("payroll-run-not-locked");
  const trimmed = String(reason ?? "").trim();
  if (!trimmed) throw new Error("reason-required");
  await queryRun(
    `UPDATE payroll_run SET status = 'draft', reopened_by_account_id = ?, reopened_at = ?, reopen_reason = ? WHERE id = ?`,
    actorAccountId ?? null,
    nowIso(),
    trimmed,
    runId
  );
  await recordAuditEvent({
    instituteId,
    actorAccountId,
    action: "payroll_run_reopen",
    entityType: "payroll_run",
    entityId: runId,
    summary: `Payroll run ${String(run.month)} reopened: ${trimmed}`,
    metadata: { month: String(run.month), reason: trimmed },
  });
}

// Approved or locked runs only.
export async function markLinePaid(
  instituteId: string,
  scope: PayrollScope,
  lineId: string,
  actorAccountId: string,
  paymentRef?: string
): Promise<void> {
  const line = await queryGet("SELECT * FROM payroll_run_line WHERE id = ?", lineId);
  if (!line || String(line.institute_id) !== instituteId) throw new Error("payroll-line-not-found");
  if (!scope.can) throw new Error("payroll-forbidden");
  if (!branchInScope(scope, line.branch_id)) throw new Error("out-of-scope");
  const run = await queryGet("SELECT * FROM payroll_run WHERE id = ?", String(line.run_id));
  if (!run) throw new Error("payroll-run-not-found");
  const status = String(run.status);
  if (status !== "approved" && status !== "locked") throw new Error("payroll-run-not-approved");
  await queryRun(
    "UPDATE payroll_run_line SET paid = 1, paid_at = ?, payment_ref = ?, updated_at = ? WHERE id = ?",
    nowIso(),
    paymentRef ? String(paymentRef) : null,
    nowIso(),
    lineId
  );
  await recordAuditEvent({
    instituteId,
    actorAccountId,
    action: "payroll_run_paid",
    entityType: "payroll_run_line",
    entityId: lineId,
    summary: `Payslip marked paid for staff ${String(line.staff_id)} (${String(run.month)})`,
    metadata: { runId: String(run.id), staffId: String(line.staff_id), paymentRef: paymentRef ?? null },
  });
}

// Groups the run's lines by branch and upserts one expense row per branch
// (source='payroll', source_id=runId). Idempotent: the SELECT-first path
// covers re-approvals, and a lost insert race falls back to the same UPDATE
// behind the unique index.
export async function postRunExpenses(
  instituteId: string,
  runId: string,
  actorAccountId: string
): Promise<void> {
  const run = await loadRun(instituteId, runId);
  const status = String(run.status);
  if (status !== "approved" && status !== "locked") throw new Error("payroll-run-not-approved");
  const lines = await queryAll("SELECT branch_id, net FROM payroll_run_line WHERE run_id = ?", runId);
  const totals = new Map<string, { branchId: string | null; total: number }>();
  for (const line of lines) {
    const key = line.branch_id == null ? "" : String(line.branch_id);
    const entry = totals.get(key) ?? { branchId: key === "" ? null : key, total: 0 };
    entry.total = round2(entry.total + numOr(line.net, 0));
    totals.set(key, entry);
  }
  for (const [key, entry] of totals) {
    const amount = round2(entry.total);
    const expenseDate = `${String(run.month)}-01`;
    const summary = `Payroll expense for ${String(run.month)} (branch ${key === "" ? "-" : key})`;
    const existing = await queryGet(
      `SELECT * FROM expense WHERE source = 'payroll' AND source_id = ? AND COALESCE(branch_id, '') = ?`,
      runId,
      key
    );
    if (existing) {
      await queryRun(
        "UPDATE expense SET amount = ?, currency = ? WHERE id = ?",
        amount,
        String(run.currency ?? ""),
        String(existing.id)
      );
      await recordAuditEvent({
        instituteId,
        actorAccountId,
        action: "payroll_expense_post",
        entityType: "expense",
        entityId: String(existing.id),
        summary,
        metadata: { runId, branchId: entry.branchId, amount, updated: true },
      });
      continue;
    }
    const id = uid();
    try {
      await queryRun(
        `INSERT INTO expense
          (id, institute_id, branch_id, expense_date, category, source, source_id, amount, currency, note, created_by_account_id)
         VALUES (?, ?, ?, ?, 'salary', 'payroll', ?, ?, ?, ?, ?)`,
        id,
        instituteId,
        entry.branchId,
        expenseDate,
        runId,
        amount,
        String(run.currency ?? ""),
        `Payroll ${String(run.month)}`,
        actorAccountId ?? null
      );
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const raced = await queryGet(
        `SELECT * FROM expense WHERE source = 'payroll' AND source_id = ? AND COALESCE(branch_id, '') = ?`,
        runId,
        key
      );
      if (!raced) throw err;
      await queryRun(
        "UPDATE expense SET amount = ?, currency = ? WHERE id = ?",
        amount,
        String(run.currency ?? ""),
        String(raced.id)
      );
    }
    await recordAuditEvent({
      instituteId,
      actorAccountId,
      action: "payroll_expense_post",
      entityType: "expense",
      entityId: id,
      summary,
      metadata: { runId, branchId: entry.branchId, amount, updated: false },
    });
  }
}

// ---------------------------------------------------------------------------
// Attendance corrections
// ---------------------------------------------------------------------------

export type CorrectionInput = {
  month: string;
  staffId: string;
  workDate: string;
  kind: CorrectionKind;
  value?: number;
  reason: string;
};

// Rejects when the month's run is not 'draft'; requires a reason. The
// staff's draft line (if any) is recomputed afterwards.
export async function addAttendanceCorrection(
  instituteId: string,
  scope: PayrollScope,
  correction: CorrectionInput,
  actorAccountId: string
): Promise<void> {
  if (!scope.can) throw new Error("payroll-forbidden");
  const month = String(correction.month ?? "");
  const staffId = String(correction.staffId ?? "");
  const workDate = String(correction.workDate ?? "");
  const kind = String(correction.kind ?? "");
  if (!MONTH_RE.test(month)) throw new Error("invalid-month");
  if (!DATE_RE.test(workDate) || !workDate.startsWith(`${month}-`)) throw new Error("invalid-date");
  if (!(CORRECTION_KINDS as readonly string[]).includes(kind)) throw new Error("invalid-kind");
  const reason = String(correction.reason ?? "").trim();
  if (!reason) throw new Error("reason-required");
  const run = await queryGet(
    "SELECT * FROM payroll_run WHERE institute_id = ? AND month = ?",
    instituteId,
    month
  );
  if (run && String(run.status) !== "draft") throw new Error("payroll-run-locked");
  const config = await queryGet("SELECT * FROM payroll_config WHERE staff_id = ?", staffId);
  if (config && String(config.institute_id ?? "") !== instituteId) throw new Error("invalid-staff");
  if (config && !branchInScope(scope, config.branch_id)) throw new Error("out-of-scope");

  const value = round2(numOr(correction.value, 0));
  const id = uid();
  await queryRun(
    `INSERT INTO payroll_attendance_correction
      (id, institute_id, month, staff_id, work_date, kind, value, reason, created_by_account_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT DO NOTHING`,
    id,
    instituteId,
    month,
    staffId,
    workDate,
    kind,
    value,
    reason,
    actorAccountId ?? null
  );
  await queryRun(
    `UPDATE payroll_attendance_correction SET value = ?, reason = ?, created_by_account_id = ?
     WHERE staff_id = ? AND month = ? AND work_date = ? AND kind = ?`,
    value,
    reason,
    actorAccountId ?? null,
    staffId,
    month,
    workDate,
    kind
  );
  await recordAuditEvent({
    instituteId,
    actorAccountId,
    action: "payroll_correction",
    entityType: "payroll_attendance_correction",
    entityId: id,
    summary: `Attendance correction (${kind}) for staff ${staffId} on ${workDate}: ${reason}`,
    metadata: { month, staffId, workDate, kind, value },
  });
  if (run && config) {
    await recomputeStaffLine(run, config);
  }
}

// ---------------------------------------------------------------------------
// Staff self-service payslip guard
// ---------------------------------------------------------------------------

// Line ids of approved/locked runs whose snapshot contains the staff linked to
// this account (account.staff_id). Read-only: callers expose only these ids.
export async function ownPayslipLineIds(accountId: string): Promise<string[]> {
  if (!accountId) return [];
  const account = await queryGet("SELECT staff_id FROM account WHERE id = ?", accountId);
  const staffId = account?.staff_id ? String(account.staff_id) : "";
  if (!staffId) return [];
  const runs = await queryAll("SELECT id, snapshot FROM payroll_run WHERE snapshot IS NOT NULL");
  const runIds: string[] = [];
  for (const run of runs) {
    try {
      const snapshot = JSON.parse(String(run.snapshot ?? "{}")) as {
        lines?: Array<{ staffId?: string; staff_id?: string }>;
      };
      const lines = Array.isArray(snapshot.lines) ? snapshot.lines : [];
      if (lines.some((l) => String(l?.staffId ?? l?.staff_id ?? "") === staffId)) runIds.push(String(run.id));
    } catch {
      continue;
    }
  }
  if (runIds.length === 0) return [];
  const placeholders = runIds.map(() => "?").join(", ");
  const lines = await queryAll(
    `SELECT id FROM payroll_run_line WHERE run_id IN (${placeholders}) AND staff_id = ?`,
    ...runIds,
    staffId
  );
  return lines.map((line) => String(line.id));
}
