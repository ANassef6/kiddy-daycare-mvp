// KID-2569: pure messaging policy for the Communication settings.
//
// The center stores four flags on `institute` and this module is the one place
// that turns the raw rows into booleans and classifies a conversation/thread,
// so the server actions, the parent page and the composer all read the same
// rule and cannot drift.
//
// Roles are the fixed account roles (owner|admin|staff|parent, post-KID-2566).
// "staff side" is owner + admin + staff.
//
// Client-safe: no server imports.

import type { Row } from "@/lib/db";

export type MessagingFlags = {
  /** Center default for NEW newsfeed posts (a poster can still override). */
  newsfeedComments: boolean;
  /** Staff <-> parent messaging allowed. */
  staffParent: boolean;
  /** Staff <-> staff messaging allowed. */
  staffStaff: boolean;
  /** Owner/admin view-only monitoring of staff <-> parent threads. */
  monitoring: boolean;
};

/** Normalize the institute row's communication columns to booleans. Missing
 *  columns fall back to the pre-KID-2569 behavior (comments + messaging ON,
 *  monitoring OFF). */
export function messagingFlagsFromInstitute(row?: Row | null): MessagingFlags {
  const on = (value: unknown, fallback: boolean): boolean => {
    if (value === undefined || value === null || value === "") return fallback;
    return Number(value) !== 0;
  };
  return {
    newsfeedComments: on(row?.newsfeed_comments_enabled, true),
    staffParent: on(row?.messaging_staff_parent_enabled, true),
    staffStaff: on(row?.messaging_staff_staff_enabled, true),
    monitoring: on(row?.messaging_monitoring_enabled, false),
  };
}

export type MessagingSide = "staff" | "parent" | "other";

export function sideForRole(role: unknown): MessagingSide {
  const value = String(role ?? "").trim().toLowerCase();
  if (value === "owner" || value === "admin" || value === "staff") return "staff";
  if (value === "parent") return "parent";
  return "other";
}

export type MessagingKind =
  | "staff-parent"
  | "staff-staff"
  | "parent-parent"
  | "other";

/** Classify a 1:1 send by the two account roles. */
export function pairMessagingKind(senderRole: unknown, recipientRole: unknown): MessagingKind {
  const sender = sideForRole(senderRole);
  const recipient = sideForRole(recipientRole);
  if (
    (sender === "staff" && recipient === "parent") ||
    (sender === "parent" && recipient === "staff")
  ) {
    return "staff-parent";
  }
  if (sender === "staff" && recipient === "staff") return "staff-staff";
  if (sender === "parent" && recipient === "parent") return "parent-parent";
  return "other";
}

/** Classify a thread by every participant's role. A thread that mixes staff and
 *  parents is a staff <-> parent thread; a staff-only thread is staff <-> staff. */
export function threadMessagingKind(participantRoles: readonly unknown[]): MessagingKind {
  const sides = new Set(participantRoles.map(sideForRole));
  const hasStaff = sides.has("staff");
  const hasParent = sides.has("parent");
  if (hasStaff && hasParent) return "staff-parent";
  if (hasStaff) return "staff-staff";
  if (hasParent) return "parent-parent";
  return "other";
}

/** Whether the center's toggles allow this kind of conversation. */
export function messagingKindAllowed(
  kind: MessagingKind,
  flags: Pick<MessagingFlags, "staffParent" | "staffStaff">
): boolean {
  if (kind === "staff-parent") return flags.staffParent;
  if (kind === "staff-staff") return flags.staffStaff;
  return true;
}
