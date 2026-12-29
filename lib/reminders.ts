// KID-2644: in-app fee and attendance reminders (no WhatsApp/SMS).
//
// Ownership of the reminder domain logic lives here; UI pages stay thin and
// lib/actions.ts only adds auth + validation on top. Everything user-visible
// rides the existing KID-474 notification pipeline:
//
//   - a sweep turns due invoices (child_billing) into `fee_reminder`
//     notifications (activity 'billing') and children not yet checked in
//     after the cutoff into `attendance_exception` notifications (activity
//     'attendance'). Refs dedupe: one reminder per (invoice, stage) and one
//     per (child, day) — a repeated sweep never re-notifies.
//   - the parent answers in the notification inbox; the answer lands in
//     `reminder_response` and NEVER changes an invoice status (only staff
//     or the payment flow marks an invoice paid) and NEVER auto-marks a
//     child absent (staff confirm on the roster).
//   - staff/owner read acknowledgements and responses on /portal/reminders;
//     anything unanswered is the follow-up list. No external messaging.
//
// Pure helpers (stages, cutoff math, quiet hours) are exported for unit
// tests; every DB-touching function is async and failure-tolerant the same
// way the KID-474 emissions are (a reminder failure is logged, never fatal
// to the underlying attendance/billing data).

import {
  queryAll,
  queryGet,
  queryRun,
  uid,
  type Row,
} from "./db";
import {
  emitNotifications,
  getCenterSchedule,
  centerDayRange,
  parentAccountIdsForChild,
} from "./store";
import { localDayBoundsUtc, zonedDateKey, zonedMinutesOfDay } from "./timezone";
import { isIsoDate, shiftIsoDate } from "./report-dates";

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

export const DEFAULT_ATTENDANCE_CUTOFF = "09:00";
export const DEFAULT_FEE_BEFORE_DAYS = 3;
export const DEFAULT_FEE_AFTER_DAYS = 5;

export type FeeStage = "before" | "due" | "after";

export type ReminderSetting = {
  feeBeforeDays: number;
  feeOnDue: boolean;
  feeAfterDays: number;
  attendanceCutoff: string;
};

export const DEFAULT_REMINDER_SETTING: ReminderSetting = {
  feeBeforeDays: DEFAULT_FEE_BEFORE_DAYS,
  feeOnDue: true,
  feeAfterDays: DEFAULT_FEE_AFTER_DAYS,
  attendanceCutoff: DEFAULT_ATTENDANCE_CUTOFF,
};

/** Normalize a free-text time to 'HH:MM' (24h). Invalid/blank falls back to
 *  `fallback`, so bad owner input can never disable the sweep. */
export function normalizeCutoffTime(value: unknown, fallback = DEFAULT_ATTENDANCE_CUTOFF): string {
  const raw = String(value ?? "").trim();
  const m = raw.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!m) return fallback;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return fallback;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

/** 'HH:MM' -> minutes since midnight, or null when unparseable. */
export function parseHhMmMinutes(value: unknown): number | null {
  const m = String(value ?? "").trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

/** Whole calendar days from `fromIso` to `toIso` (both YYYY-MM-DD). */
export function diffDays(fromIso: string, toIso: string): number {
  const a = Date.parse(`${fromIso}T00:00:00Z`);
  const b = Date.parse(`${toIso}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.round((b - a) / 86400000);
}

/** The fee stages whose reminder is due on `today` for an invoice with
 *  `dueDate`. `diff = days(dueDate - today)`: positive = upcoming.
 *
 *  Each stage owns one stable ref (`fee-rem-<billingId>-<stage>`), so a
 *  stage fires at most once per invoice no matter how often the sweep runs:
 *    - before: the first day inside the N-days-before window
 *    - due:    the due date itself
 *    - after:  the first `afterDays` days past the due date
 *  An invoice paid/cancelled mid-window is skipped by the caller. */
export function feeStagesDue(
  setting: ReminderSetting,
  dueDate: string,
  today: string
): FeeStage[] {
  if (!dueDate || !today) return [];
  const diff = diffDays(today, dueDate);
  const stages: FeeStage[] = [];
  const beforeDays = Math.max(0, Math.floor(setting.feeBeforeDays) || 0);
  const afterDays = Math.max(0, Math.floor(setting.feeAfterDays) || 0);
  if (beforeDays > 0 && diff > 0 && diff <= beforeDays) stages.push("before");
  if (setting.feeOnDue && diff === 0) stages.push("due");
  if (afterDays > 0 && diff < 0 && -diff <= afterDays) stages.push("after");
  return stages;
}

/** Center-local minutes-of-day inside a quiet window. A window that wraps
 *  midnight (`22:00`–`07:00`) matches either side; `start === end` is a
 *  zero-length window and never matches. */
export function inQuietHours(
  nowMinutes: number | null,
  quietStart: unknown,
  quietEnd: unknown
): boolean {
  if (nowMinutes === null) return false;
  const start = parseHhMmMinutes(quietStart);
  const end = parseHhMmMinutes(quietEnd);
  if (start === null || end === null || start === end) return false;
  if (start < end) return nowMinutes >= start && nowMinutes < end;
  return nowMinutes >= start || nowMinutes < end;
}

/** Urgency: attendance exceptions and due/overdue fee reminders are always
 *  delivered immediately; a "days before due date" nudge is the only kind
 *  quiet hours and the digest may hold back (the inbox row still lands). */
export function isUrgentReminder(kind: string, payload: Record<string, unknown>): boolean {
  if (kind === "attendance_exception") return true;
  if (kind === "fee_reminder") return String(payload.stage ?? "") !== "before";
  return false;
}

/** Whether this account gets the immediate push for this reminder right now.
 *  Urgent reminders always push; non-urgent ones respect quiet hours and the
 *  digest toggle. The in-app inbox row is written regardless — a delayed or
 *  suppressed push never loses the reminder. `pref` accepts either the raw
 *  reminder_pref row (snake_case) or the normalized shape. */
export function pushAllowedForAccount(
  kind: string,
  payload: Record<string, unknown>,
  nowMinutes: number | null,
  pref:
    | { digestEnabled?: unknown; quietStart?: unknown; quietEnd?: unknown }
    | { digest_enabled?: unknown; quiet_start?: unknown; quiet_end?: unknown }
    | undefined
): boolean {
  if (isUrgentReminder(kind, payload)) return true;
  const row = (pref ?? {}) as Record<string, unknown>;
  const digest = Number(row.digestEnabled ?? row.digest_enabled ?? 0);
  const quietStart = row.quietStart ?? row.quiet_start;
  const quietEnd = row.quietEnd ?? row.quiet_end;
  if (digest === 1) return false;
  return !inQuietHours(nowMinutes, quietStart, quietEnd);
}

// ---------------------------------------------------------------------------
// Settings (owner-configured)
// ---------------------------------------------------------------------------

function rowToReminderSetting(row: Row | undefined): ReminderSetting {
  return {
    feeBeforeDays:
      Number.isFinite(Number(row?.fee_before_days))
        ? Math.max(0, Math.min(30, Math.floor(Number(row?.fee_before_days))))
        : DEFAULT_REMINDER_SETTING.feeBeforeDays,
    feeOnDue: Number(row?.fee_on_due ?? 1) !== 0,
    feeAfterDays:
      Number.isFinite(Number(row?.fee_after_days))
        ? Math.max(0, Math.min(60, Math.floor(Number(row?.fee_after_days))))
        : DEFAULT_REMINDER_SETTING.feeAfterDays,
    attendanceCutoff: normalizeCutoffTime(row?.attendance_cutoff),
  };
}

export async function getReminderSetting(instituteId: string): Promise<ReminderSetting> {
  if (!instituteId) return { ...DEFAULT_REMINDER_SETTING };
  const row = await queryGet("SELECT * FROM reminder_setting WHERE institute_id = ?", instituteId);
  return rowToReminderSetting(row);
}

/** Owner-only writer (auth enforced in the server action). Upserts the one
 *  row per institute; blank/invalid cutoffs fall back to the default. */
export async function saveReminderSetting(
  instituteId: string,
  patch: Partial<ReminderSetting>
): Promise<void> {
  if (!instituteId) return;
  const current = await getReminderSetting(instituteId);
  const next: ReminderSetting = {
    feeBeforeDays: clampDays(patch.feeBeforeDays ?? current.feeBeforeDays, 0, 30, current.feeBeforeDays),
    feeOnDue: patch.feeOnDue ?? current.feeOnDue,
    feeAfterDays: clampDays(patch.feeAfterDays ?? current.feeAfterDays, 0, 60, current.feeAfterDays),
    attendanceCutoff: normalizeCutoffTime(patch.attendanceCutoff ?? current.attendanceCutoff),
  };
  const existing = await queryGet("SELECT id FROM reminder_setting WHERE institute_id = ?", instituteId);
  if (existing) {
    await queryRun(
      `UPDATE reminder_setting
       SET fee_before_days = ?, fee_on_due = ?, fee_after_days = ?, attendance_cutoff = ?, updated_at = ?
       WHERE institute_id = ?`,
      next.feeBeforeDays,
      next.feeOnDue ? 1 : 0,
      next.feeAfterDays,
      next.attendanceCutoff,
      new Date().toISOString(),
      instituteId
    );
  } else {
    await queryRun(
      `INSERT INTO reminder_setting (id, institute_id, fee_before_days, fee_on_due, fee_after_days, attendance_cutoff)
       VALUES (?, ?, ?, ?, ?, ?)`,
      uid(),
      instituteId,
      next.feeBeforeDays,
      next.feeOnDue ? 1 : 0,
      next.feeAfterDays,
      next.attendanceCutoff
    );
  }
}

function clampDays(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

// ---------------------------------------------------------------------------
// Parent preferences (digest + quiet hours)
// ---------------------------------------------------------------------------

export type ReminderPref = {
  digestEnabled: boolean;
  quietStart: string | null;
  quietEnd: string | null;
};

export async function getReminderPref(accountId: string): Promise<ReminderPref> {
  if (!accountId) return { digestEnabled: false, quietStart: null, quietEnd: null };
  const row = await queryGet("SELECT * FROM reminder_pref WHERE account_id = ?", accountId);
  return {
    digestEnabled: Number(row?.digest_enabled ?? 0) === 1,
    quietStart: row?.quiet_start ? normalizeCutoffTime(row.quiet_start, "") || null : null,
    quietEnd: row?.quiet_end ? normalizeCutoffTime(row.quiet_end, "") || null : null,
  };
}

export async function setReminderPref(
  accountId: string,
  patch: { digestEnabled?: boolean; quietStart?: string | null; quietEnd?: string | null }
): Promise<void> {
  if (!accountId) return;
  const current = await getReminderPref(accountId);
  // Both ends must be valid for a quiet window to exist; one-sided values
  // would silently mean "always quiet", so they are dropped together.
  const quietStart = patch.quietStart !== undefined ? patch.quietStart : current.quietStart;
  const quietEnd = patch.quietEnd !== undefined ? patch.quietEnd : current.quietEnd;
  const startValid = !!quietStart && parseHhMmMinutes(quietStart) !== null;
  const endValid = !!quietEnd && parseHhMmMinutes(quietEnd) !== null;
  await queryRun(
    `INSERT INTO reminder_pref (account_id, digest_enabled, quiet_start, quiet_end)
     VALUES (?, ?, ?, ?)
     ON CONFLICT (account_id) DO UPDATE
       SET digest_enabled = excluded.digest_enabled,
           quiet_start = excluded.quiet_start,
           quiet_end = excluded.quiet_end,
           updated_at = excluded.updated_at`,
    accountId,
    (patch.digestEnabled ?? current.digestEnabled) ? 1 : 0,
    startValid && quietStart ? normalizeCutoffTime(quietStart) : null,
    endValid && quietEnd ? normalizeCutoffTime(quietEnd) : null
  );
}

// ---------------------------------------------------------------------------
// Sweeps
// ---------------------------------------------------------------------------

/** Format amount cents with the row's currency for the notification payload
 *  (locale-independent; view copy renders it as-is, like KID-684 does). */
export function formatReminderAmount(amountCents: unknown, currency: unknown): string {
  const cents = Number(amountCents) || 0;
  return `${(cents / 100).toFixed(2)} ${String(currency ?? "")}`.trim();
}

/** Emit one reminder to `parents`, splitting the audience so accounts whose
 *  quiet hours / digest suppress the immediate push still get the inbox row
 *  (just without web push). Urgent reminders push to everyone. */
async function emitReminder(
  instituteId: string,
  parents: string[],
  kind: string,
  payload: Record<string, unknown>,
  ref: string,
  nowMinutes: number | null
): Promise<number> {
  let prefs: Map<string, { digest_enabled?: unknown; quiet_start?: unknown; quiet_end?: unknown }> = new Map();
  try {
    const placeholders = parents.map(() => "?").join(", ");
    const rows = await queryAll(
      `SELECT account_id, digest_enabled, quiet_start, quiet_end
       FROM reminder_pref WHERE account_id IN (${placeholders})`,
      ...parents
    );
    prefs = new Map(rows.map((r) => [String(r.account_id), r]));
  } catch (err) {
    console.error(`KID-2644 reminder pref load failed (ref=${ref}):`, err);
  }
  const immediate = parents.filter((accountId) =>
    pushAllowedForAccount(kind, payload, nowMinutes, prefs.get(accountId))
  );
  let emitted = 0;
  if (immediate.length > 0) {
    emitted += await emitNotifications({
      instituteId,
      accountIds: immediate,
      activity: kind === "fee_reminder" ? "billing" : "attendance",
      kind,
      payload,
      ref,
    });
  }
  const deferred = parents.filter((a) => !immediate.includes(a));
  if (deferred.length > 0) {
    // The inbox row still lands; only the immediate web push is held back.
    emitted += await emitNotifications({
      instituteId,
      accountIds: deferred,
      activity: kind === "fee_reminder" ? "billing" : "attendance",
      kind,
      payload,
      ref,
      push: false,
    });
  }
  return emitted;
}

/** Fee reminder sweep for one institute on center-local day `today`.
 *  Emits at most one notification per (invoice, stage); dedupes via ref.
 *  `now` supplies the center-local clock for quiet hours / digest gating of
 *  the non-urgent "before" stage. */
export async function runFeeReminderSweep(
  instituteId: string,
  today: string,
  now: Date = new Date()
): Promise<{ emitted: number; stageRefs: string[] }> {
  if (!instituteId || !today) return { emitted: 0, stageRefs: [] };
  const [{ timeZone }, setting] = await Promise.all([
    getCenterSchedule(instituteId),
    getReminderSetting(instituteId),
  ]);
  const nowMinutes = zonedMinutesOfDay(now, timeZone);
  const horizon = shiftIsoDate(today, Math.max(setting.feeBeforeDays, 0));
  // Only invoices that can still be in the window: not paid/cancelled, with
  // a due date no later than the far end of the "before" window.
  const rows = await queryAll(
    `SELECT cb.id, cb.child_id, cb.description, cb.amount_cents, cb.currency, cb.due_date
     FROM child_billing cb
     WHERE cb.institute_id = ? AND cb.due_date IS NOT NULL AND cb.due_date != ''
       AND cb.status NOT IN ('paid', 'cancelled')
       AND cb.due_date <= ?`,
    instituteId,
    horizon
  );
  const stageRefs: string[] = [];
  let emitted = 0;
  for (const row of rows) {
    const billingId = String(row.id);
    const dueDate = String(row.due_date ?? "").slice(0, 10);
    const stages = feeStagesDue(setting, dueDate, today);
    for (const stage of stages) {
      const ref = `fee-rem-${billingId}-${stage}`;
      stageRefs.push(ref);
      try {
        const child = await queryGet(
          "SELECT id, first_name, last_name FROM child WHERE id = ?",
          String(row.child_id)
        );
        if (!child) continue;
        const parents = await parentAccountIdsForChild(String(row.child_id));
        if (parents.length === 0) continue;
        emitted += await emitReminder(
          instituteId,
          parents,
          "fee_reminder",
          {
            childId: String(row.child_id),
            childName: `${child.first_name ?? ""} ${child.last_name ?? ""}`.trim(),
            description: String(row.description ?? ""),
            amount: formatReminderAmount(row.amount_cents, row.currency),
            dueDate,
            stage,
            billingId,
          },
          ref,
          nowMinutes
        );
      } catch (err) {
        console.error(`KID-2644 fee reminder failed (billing=${billingId}, stage=${stage}):`, err);
      }
    }
  }
  return { emitted, stageRefs };
}

/** Attendance exception sweep for one institute. After the center-local
 *  cutoff, every active child with no check-in today gets one prompt
 *  (ref `att-rem-<childId>-<day>`), answered Running late or Absent today.
 *  The response never writes attendance rows — staff confirm on the roster. */
export async function runAttendanceExceptionSweep(
  instituteId: string,
  now: Date
): Promise<{ emitted: number; reason: string }> {
  if (!instituteId) return { emitted: 0, reason: "no_institute" };
  const [{ timeZone }, setting] = await Promise.all([
    getCenterSchedule(instituteId),
    getReminderSetting(instituteId),
  ]);
  const nowMinutes = zonedMinutesOfDay(now, timeZone);
  const cutoff = parseHhMmMinutes(setting.attendanceCutoff);
  if (cutoff === null || nowMinutes === null || nowMinutes < cutoff) {
    return { emitted: 0, reason: "before_cutoff" };
  }
  const today = zonedDateKey(now, timeZone);
  // One notification per (child, day): the ref dedupes, so this query is a
  // cheap pre-filter that skips children already prompted today.
  const prompted = new Set(
    (
      await queryAll(
        `SELECT ref FROM notification WHERE institute_id = ? AND kind = 'attendance_exception' AND ref LIKE ?`,
        instituteId,
        `att-rem-%-${today}`
      )
    ).map((r) => String(r.ref))
  );
  const children = await queryAll(
    `SELECT id, first_name, last_name FROM child
     WHERE institute_id = ? AND active = 1 AND status != 'withdrawn'`,
    instituteId
  );
  const range = centerDayRange("recorded_at", today, timeZone);
  let emitted = 0;
  for (const child of children) {
    const childId = String(child.id);
    const childRef = `att-rem-${childId}-${today}`;
    if (prompted.has(childRef)) continue;
    try {
      const checkedIn = await queryGet(
        `SELECT id FROM check_in WHERE child_id = ? AND type = 'in' AND ${range.sql}`,
        childId,
        ...range.args
      );
      if (checkedIn) continue;
      const parents = await parentAccountIdsForChild(childId);
      if (parents.length === 0) continue;
      emitted += await emitReminder(
        instituteId,
        parents,
        "attendance_exception",
        {
          childId,
          childName: `${child.first_name ?? ""} ${child.last_name ?? ""}`.trim(),
          cutoff: setting.attendanceCutoff,
          day: today,
        },
        childRef,
        nowMinutes
      );
    } catch (err) {
      console.error(`KID-2644 attendance exception failed (child=${childId}):`, err);
    }
  }
  return { emitted, reason: emitted > 0 ? "emitted" : "none_missing" };
}

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

export const FEE_RESPONSES = ["pay_now", "will_pay", "call_me"] as const;
export const ATTENDANCE_RESPONSES = ["running_late", "absent_today"] as const;

/** Persist a parent's answer to one of their own reminder notifications.
 *  The caller (server action) must have verified the notification belongs
 *  to this account — this writer trusts that check. A repeat answer
 *  replaces the previous one (latest answer wins); an invoice status is
 *  never touched here. */
export async function saveReminderResponse(data: {
  instituteId: string;
  notificationId: string;
  accountId: string;
  childId: string | null;
  billingId: string | null;
  kind: "fee" | "attendance";
  response: string;
  willPayDate?: string | null;
}): Promise<void> {
  const willPayDate =
    data.kind === "fee" && data.response === "will_pay" && isIsoDate(data.willPayDate)
      ? String(data.willPayDate).slice(0, 10)
      : null;
  const now = new Date().toISOString();
  const existing = await queryGet(
    "SELECT id FROM reminder_response WHERE notification_id = ? AND account_id = ?",
    data.notificationId,
    data.accountId
  );
  if (existing) {
    await queryRun(
      `UPDATE reminder_response
       SET kind = ?, response = ?, will_pay_date = ?, updated_at = ?
       WHERE id = ?`,
      data.kind,
      data.response,
      willPayDate,
      now,
      String(existing.id)
    );
    return;
  }
  await queryRun(
    `INSERT INTO reminder_response
       (id, institute_id, notification_id, account_id, child_id, billing_id, kind, response, will_pay_date, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    uid(),
    data.instituteId,
    data.notificationId,
    data.accountId,
    data.childId,
    data.billingId,
    data.kind,
    data.response,
    willPayDate,
    now,
    now
  );
}

/** This account's reminder answers, keyed by notification id at the call
 *  site — the parent inbox uses it to render the answered state instead of
 *  duplicate response buttons. */
export async function reminderResponsesForAccount(accountId: string): Promise<Row[]> {
  if (!accountId) return [];
  return queryAll(
    `SELECT notification_id, kind, response, will_pay_date, updated_at
     FROM reminder_response WHERE account_id = ?`,
    accountId
  );
}

/** The staff/owner view: reminder notifications for this institute joined
 *  with the answering parent's name and the latest response (if any). Rows
 *  with `response IS NULL` are the follow-up list.
 *
 *  KID-105 room scoping: an `accountId` scopes a plain staff member to the
 *  children of their assigned classrooms (owners/admins are never scoped —
 *  scopedRoomIds returns null for them). */
export async function listReminderFollowUps(
  instituteId: string,
  limit = 100,
  opts: { accountId?: string } = {}
): Promise<Row[]> {
  if (!instituteId) return [];
  const rows = await queryAll(
    `SELECT n.id AS notification_id, n.kind, n.payload, n.ref, n.created_at, n.read_at,
            r.response, r.will_pay_date, r.kind AS response_kind, r.updated_at AS responded_at,
            a.full_name AS parent_name,
            r.billing_id
     FROM notification n
     LEFT JOIN reminder_response r ON r.notification_id = n.id
     LEFT JOIN account a ON a.id = r.account_id
     WHERE n.institute_id = ? AND n.kind IN ('fee_reminder', 'attendance_exception')
     ORDER BY n.created_at DESC, n.id DESC
     LIMIT ?`,
    instituteId,
    limit
  );
  const { scopedRoomIds } = await import("./store");
  const allowedRoomIds = opts.accountId
    ? await scopedRoomIds(instituteId, opts.accountId)
    : null;
  if (allowedRoomIds === null) return rows;
  if (allowedRoomIds.length === 0) return [];
  const allowed = new Set(allowedRoomIds.map(String));
  const childIds = [
    ...new Set(
      rows
        .map((row) => {
          try {
            return String(JSON.parse(String(row.payload ?? "{}")).childId ?? "");
          } catch {
            return "";
          }
        })
        .filter(Boolean)
    ),
  ];
  if (childIds.length === 0) return [];
  const placeholders = childIds.map(() => "?").join(", ");
  const roomRows = await queryAll(
    `SELECT id, room_id FROM child WHERE id IN (${placeholders})`,
    ...childIds
  );
  const roomByChild = new Map(roomRows.map((r) => [String(r.id), r.room_id ? String(r.room_id) : ""]));
  return rows.filter((row) => {
    try {
      const childId = String(JSON.parse(String(row.payload ?? "{}")).childId ?? "");
      const roomId = roomByChild.get(childId);
      return roomId !== undefined && roomId !== "" && allowed.has(roomId);
    } catch {
      return false;
    }
  });
}

/** KID-2647: push delivery outcomes for the reminder kinds over a trailing
 *  window, from the push_delivery ledger (migration 0066). The rate is
 *  failed attempts / send attempts — NULL when nothing was attempted, so an
 *  empty period never reads as a perfect delivery rate. Attempts only exist
 *  for accounts that hold a subscription and passed the push opt-out gate;
 *  a parent who never enabled push is not a failure. */
export async function reminderPushDeliveryStats(
  instituteId: string,
  days = 30
): Promise<{ attempts: number; failures: number; failureRate: number | null }> {
  if (!instituteId) return { attempts: 0, failures: 0, failureRate: null };
  const sinceIso = new Date(Date.now() - days * 86400000).toISOString();
  const rows = await queryAll(
    `SELECT outcome, COUNT(*) c FROM push_delivery
     WHERE institute_id = ? AND kind IN ('fee_reminder', 'attendance_exception')
       AND created_at >= ?
     GROUP BY outcome`,
    instituteId,
    sinceIso
  );
  let attempts = 0;
  let failures = 0;
  for (const row of rows) {
    const c = Number(row.c) || 0;
    attempts += c;
    if (String(row.outcome) === "failed") failures += c;
  }
  return {
    attempts,
    failures,
    failureRate: attempts > 0 ? failures / attempts : null,
  };
}

/** Owner analytics for a trailing window: activation, engagement and
 *  reminder outcomes. Every metric is computed from rows that exist — no
 *  invented denominators. */
export async function reminderAnalytics(instituteId: string, days = 30): Promise<{
  invitesTotal: number;
  invitesAccepted: number;
  parentAccountsTotal: number;
  activeParents7d: number;
  remindersSent: number;
  remindersRead: number;
  remindersAnswered: number;
  avgDaysToCollect: number | null;
  pushDeliveryAttempts: number;
  pushDeliveryFailures: number;
}> {
  const sinceIso = new Date(Date.now() - days * 86400000).toISOString();
  const since7 = new Date(Date.now() - 7 * 86400000).toISOString();
  const count = async (sql: string, ...args: unknown[]): Promise<number> => {
    const row = await queryGet(sql, ...args);
    return Number(row?.c ?? 0);
  };

  const [
    invitesTotal,
    invitesAccepted,
    parentAccountsTotal,
    activeParents7d,
    remindersSent,
    remindersRead,
    remindersAnswered,
    pushStats,
  ] = await Promise.all([
    count("SELECT COUNT(*) c FROM invite WHERE institute_id = ?", instituteId),
    count("SELECT COUNT(*) c FROM invite WHERE institute_id = ? AND status = 'accepted'", instituteId),
    count(
      `SELECT COUNT(DISTINCT fm.account_id) c
       FROM family_member fm JOIN account a ON a.id = fm.account_id
       JOIN child c ON c.id = fm.child_id
       WHERE c.institute_id = ? AND a.role = 'parent'`,
      instituteId
    ),
    count(
      `SELECT COUNT(DISTINCT n.account_id) c
       FROM notification n JOIN account a ON a.id = n.account_id
       WHERE n.institute_id = ? AND a.role = 'parent' AND n.read_at IS NOT NULL AND n.read_at >= ?`,
      instituteId,
      since7
    ),
    count(
      `SELECT COUNT(*) c FROM notification
       WHERE institute_id = ? AND kind IN ('fee_reminder', 'attendance_exception') AND created_at >= ?`,
      instituteId,
      sinceIso
    ),
    count(
      `SELECT COUNT(*) c FROM notification
       WHERE institute_id = ? AND kind IN ('fee_reminder', 'attendance_exception')
         AND read_at IS NOT NULL AND created_at >= ?`,
      instituteId,
      sinceIso
    ),
    count(
      `SELECT COUNT(*) c FROM reminder_response
       WHERE institute_id = ? AND created_at >= ?`,
      instituteId,
      sinceIso
    ),
    // KID-2647: push delivery-failure ledger, same window and kinds.
    reminderPushDeliveryStats(instituteId, days),
  ]);

  // Days to collect: average of (paid_at - due_date) over invoices paid
  // inside the window that carry both dates. NULL when nothing qualifies.
  const rows = await queryAll(
    `SELECT due_date, paid_at FROM child_billing
     WHERE institute_id = ? AND status = 'paid' AND paid_at IS NOT NULL AND due_date IS NOT NULL AND due_date != ''
       AND paid_at >= ?`,
    instituteId,
    sinceIso
  );
  let total = 0;
  let n = 0;
  for (const row of rows) {
    const due = Date.parse(`${String(row.due_date).slice(0, 10)}T00:00:00Z`);
    const paid = Date.parse(String(row.paid_at));
    if (!Number.isFinite(due) || !Number.isFinite(paid)) continue;
    total += Math.max(0, (paid - due) / 86400000);
    n += 1;
  }
  return {
    invitesTotal,
    invitesAccepted,
    parentAccountsTotal,
    activeParents7d,
    remindersSent,
    remindersRead,
    remindersAnswered,
    avgDaysToCollect: n > 0 ? total / n : null,
    pushDeliveryAttempts: pushStats.attempts,
    pushDeliveryFailures: pushStats.failures,
  };
}
