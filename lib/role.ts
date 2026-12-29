// Client-safe role helpers. Do not import server-only modules here.
// KID-199.4r: there is no platform/superadmin role in this union any more.
// The /platform surface is gated by an env-based operator allowlist instead
// (lib/platform.ts). `isAdminRole` keeps its exact owner|admin semantics.
// KID-2566: `carer` is no longer an account role. It survives only as a
// STAFF-ROW job title (teacher/carer/caregiver — KID-2531 vocabulary); every
// classroom account is simply `staff`. `createAccount` (lib/auth.ts) refuses
// `carer` and migration 0065 rewrote existing rows.
export const ROLES = ["owner", "admin", "staff", "parent"] as const;

export type Role = (typeof ROLES)[number];

export function isAdminRole(role: string): boolean {
  return role === "owner" || role === "admin";
}

// KID-2531: staff rows and accounts use different role vocabularies. The staff
// row may say teacher/carer/caregiver/owner/admin (and KID-2566's plain
// "staff"), while every access gate reads the ACCOUNT role. Keep the two in
// sync through one mapping so a UI-created admin is an admin account, not a
// staff account.
export function accountRoleForStaffRole(staffRole: string): "owner" | "admin" | "staff" {
  const role = String(staffRole ?? "").trim().toLowerCase();
  if (role === "owner") return "owner";
  if (role === "admin") return "admin";
  return "staff";
}

// KID-246: the "Account billing" surface is the daycare owner's own — the
// plain admin (a staff-level manager) must not see or reach the daycare's
// subscription plan, rates or invoices. Ownership is the ACCOUNT role
// ("owner", lib/auth), not the staff row, so an admin-role staff account is
// excluded even at the same daycare.
export function isOwnerRole(role: string): boolean {
  return role === "owner";
}
