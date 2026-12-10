// KID-2568: the closing-day registry's pure gate + payload helpers.
//
// A `closing_day` row (supabase/migrations/0067) closes the whole daycare
// (`scope = 'daycare'`, room_id NULL) or one classroom (`scope =
// 'classroom'`, room_id set) for an inclusive date range (`start_date` ..
// `end_date`; a single day is start == end). Dates are center-local
// calendar keys (YYYY-MM-DD), so plain string comparison is the range test.
//
// lib/store.ts turns stored rows + the center's timezone into the gate used
// by every check-in path (web child action, staff status action, mobile
// route, bus morning off-bus side effect); lib/policy-messages.ts renders
// the refusal in the account's language.

export type ClosingDayScope = "daycare" | "classroom";

export type ClosingDayLike = {
  scope: string;
  roomId?: string | null;
  startDate: string;
  endDate: string;
  title?: string | null;
};

export type ClosingGate = {
  closed: boolean;
  scope?: ClosingDayScope;
  roomId?: string | null;
  roomName?: string | null;
  daycareName?: string | null;
  dates?: string;
  title?: string | null;
};

export function normalizeClosingScope(raw: unknown): ClosingDayScope | undefined {
  const value = String(raw ?? "").trim();
  return value === "daycare" || value === "classroom" ? value : undefined;
}

export function closingCoversDate(closing: ClosingDayLike, dateKey: string): boolean {
  return String(closing.startDate) <= dateKey && dateKey <= String(closing.endDate);
}

// Single gate helper: the first closing that covers `dateKey` for the given
// scope. daycare-scope closings affect every child; classroom-scope ones only
// the children assigned to that room. A missing child room (unassigned) is
// never affected by a classroom closing.
export function closingGateFor(
  closings: ClosingDayLike[],
  childRoomId: string | null | undefined,
  dateKey: string
): ClosingGate {
  const hit = closings.find((closing) => {
    if (!closingCoversDate(closing, dateKey)) return false;
    if (closing.scope === "classroom") {
      return !!childRoomId && String(closing.roomId ?? "") === String(childRoomId);
    }
    return closing.scope === "daycare";
  });
  if (!hit) return { closed: false };
  return {
    closed: true,
    scope: hit.scope === "classroom" ? "classroom" : "daycare",
    roomId: hit.roomId ?? null,
    dates: closingDatesLabel(hit.startDate, hit.endDate),
    title: hit.title ?? null,
  };
}

// "2026-12-24" or "2026-12-24 – 2026-12-26" (ISO keys stay locale-neutral;
// the refusal/banner copy carries them as-is).
export function closingDatesLabel(startDate: string, endDate: string): string {
  const start = String(startDate);
  const end = String(endDate);
  return !end || end === start ? start : `${start} – ${end}`;
}
