// KID-2553: the single permission rule for removing a check-in/out record.
//
// Owner/admin may remove any record; a teacher ("staff") may remove only their
// own MANUAL record from the current center-local day; a caregiver ("carer")
// and every other role are refused. The server action and the rendered trash
// affordance both call this helper so the visible button can never drift from
// what the server accepts.

import { isAdminRole } from "@/lib/role";
import { zonedDateKey } from "@/lib/timezone";

/** A row is manual when no non-manual writer marker is present. Bus and
 *  auto-end-of-day rows carry explicit sources and are never teacher-deletable. */
export function isManualAttendanceSource(source: unknown): boolean {
  const value = String(source ?? "").trim();
  return value === "" || value === "manual";
}

export function canDeleteAttendanceRecord(input: {
  role: string;
  accountId: string;
  record: { account_id?: unknown; source?: unknown; recorded_at?: unknown };
  centerToday: string;
  timeZone?: string;
}): boolean {
  const { role, accountId, record, centerToday, timeZone } = input;
  if (isAdminRole(role)) return true;
  if (role !== "staff") return false;
  if (!isManualAttendanceSource(record.source)) return false;
  if (String(record.account_id ?? "") !== accountId) return false;
  const recordedAt = new Date(String(record.recorded_at ?? ""));
  if (Number.isNaN(recordedAt.getTime())) return false;
  const day = timeZone
    ? zonedDateKey(recordedAt, timeZone)
    : String(record.recorded_at ?? "").slice(0, 10);
  return day === centerToday;
}
