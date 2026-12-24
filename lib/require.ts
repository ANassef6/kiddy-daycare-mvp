import { sessionFromHeaders } from "@/lib/auth";
import { headers } from "next/headers";
import { requestMemoActive } from "@/lib/request-memo";
import { notFound, redirect } from "next/navigation";
import { isAccountAccessWithdrawn, runWithdrawalSweep } from "@/lib/store";
import { isPlatformOperatorRole } from "@/lib/platform";
import {
  FAMILY_DENIED_PATHS,
  isPathAllowedForPickup,
} from "@/lib/contact-relationship";
import { NO_ACCESS_PATH, customRoleAllowsPathname, type PageKey } from "@/lib/permissions";
import { customPageGranted, effectivePermissionsForAccount } from "@/lib/roles-store";

// Next 15: headers() is async, so the session guard is async too — every
// caller awaits it.
export async function requireSession() {
  const h = await headers();
  const session = sessionFromHeaders(h);
  if (!session) redirect("/login");
  return session;
}

// KID-112: call at the top of every /child page with its own pathname.
// - no_access family links (or a withdrawn account) can never view parent pages.
// - pickup links may only see the children list, child detail (pickup
//   registration), and account settings. Everything else responds with a
//   real 404 (KID-1329: a late redirect can stream as HTTP 200 once the
//   loading shell has flushed, so denied slugs use next/navigation's
//   notFound() — an actual 404 status — instead).
// - parent links pass through. KID-1329: family links pass too, except the
//   messages page, which the spec hides from family accounts entirely
//   (server deny — the nav removal alone is cosmetic).
// - write actions enforce the rest.
export async function requireFamilyPage(pathname: string) {
  const session = await requireSessionWithWithdrawalCheck();
  if (session.role !== "parent") return session;
  const { familyAccessForAccount } = await import("@/lib/store");
  const access = (await familyAccessForAccount(session.accountId)) ?? "parent";
  if (access === "no_access") redirect("/login?error=disabled");
  if (access === "pickup" && !isPathAllowedForPickup(pathname)) notFound();
  if (access === "family" && FAMILY_DENIED_PATHS.has(pathname)) redirect("/child");
  return session;
}

// KID-2617: the sweep is two UPDATE statements and used to run on every
// authenticated request (each portal/child navigation). On Workers Free that
// is pure CPU/write overhead for a date-boundary job. Run it at most once per
// minute per isolate in a Worker request; the per-account check below still
// runs on every request, so withdrawn access remains blocked immediately.
const WITHDRAWAL_SWEEP_INTERVAL_MS = 60_000;
let withdrawalSweepAt = 0;
let withdrawalSweepInFlight: Promise<{ children: number; staff: number }> | null = null;

async function runWithdrawalSweepIfDue(): Promise<void> {
  if (!requestMemoActive()) {
    await runWithdrawalSweep();
    return;
  }
  if (withdrawalSweepInFlight) {
    await withdrawalSweepInFlight;
    return;
  }
  if (Date.now() - withdrawalSweepAt < WITHDRAWAL_SWEEP_INTERVAL_MS) return;
  const task = runWithdrawalSweep();
  withdrawalSweepInFlight = task;
  try {
    await task;
    withdrawalSweepAt = Date.now();
  } catch (error) {
    withdrawalSweepAt = 0;
    throw error;
  } finally {
    if (withdrawalSweepInFlight === task) withdrawalSweepInFlight = null;
  }
}

// KID-86 item 9: runs the last-date withdrawal sweep and blocks accounts whose
// access has been withdrawn. Called from the authenticated layout(s) so every
// protected page is guarded without making individual pages async.
export async function requireSessionWithWithdrawalCheck() {
  const session = await requireSession();
  // Sweep first so any newly-reached last_date is applied before the check.
  try {
    await runWithdrawalSweepIfDue();
  } catch (err) {
    console.error("Withdrawal sweep failed:", err);
  }
  const withdrawn = await isAccountAccessWithdrawn(session.accountId);
  if (withdrawn) redirect("/login?error=withdrawn");
  // KID-199.3: a disabled daycare blocks its people at entry, in the same
  // style as the family no_access gate below. The platform operator (whose
  // internal sentinel session is not a daycare role, KID-199.4r) is exempt:
  // they are the ones who re-enable daycares.
  if (!isPlatformOperatorRole(session.role)) {
    const { isTenancyDisabled, isTenancyBillingBlocked } = await import("@/lib/store");
    if (await isTenancyDisabled(session.accountId)) {
      // KID-245: name WHY the daycare is blocked so /login can show the
      // billing message ("temporarily blocked ... contact us") instead of the
      // generic manual-disable one.
      const reason = (await isTenancyBillingBlocked(session.accountId)) ? "billing" : "manual";
      redirect(`/login?error=disabled-institute&reason=${reason}`);
    }
  }
  return session;
}

// KID-2576: the central page-level permission check for /portal surfaces.
//
// Strict access — the founder decision on KID-215:
// - The OWNER is always all-access and is never asked for a role.
// - A built-in admin keeps the pre-KID-2576 bypass (the migration maps every
//   existing admin to the center's Administrator role; a newly-created admin
//   keeps working before that row exists). This is the ONLY built-in bypass,
//   together with the owner.
// - Any other account (staff tier, anything else) MUST have an assigned
//   custom role. With no role it gets the no-access screen, not the built-in
//   staff defaults.
// - With a custom role it may open exactly the granted catalog pages —
//   sidebar and direct URL stay in sync — plus the always-open utility pages
//   (messages, notifications, account, support, incidents, reports,
//   inquiries).
//
// Every portal page calls this once with its own pathname, and the portal
// layout calls it for every request, so the denial is server-side even for
// routes that never call it themselves.
export async function requirePortalPage(pathname: string) {
  const session = await requireSession();
  // The internal platform-operator session is not a daycare role; it keeps its
  // pre-existing operator-view pass-through.
  if (session.role === "owner" || session.role === "admin" || isPlatformOperatorRole(session.role)) return session;
  const effective = await effectivePermissionsForAccount(session.accountId);
  if (effective.custom) {
    // The no-access screen is only for accounts without a role; a granted
    // account never needs it.
    if (pathname === NO_ACCESS_PATH) redirect("/portal/dashboard");
    if (!customRoleAllowsPathname(effective.custom, pathname)) {
      // The denial landing page is the dashboard (every role keeps it — the
      // store forces the key onto every role row). If a legacy or forged row
      // lost it anyway, fall back to the login screen instead of looping.
      if (pathname === "/portal/dashboard") redirect("/login?error=role-denied");
      redirect("/portal/dashboard");
    }
    return session;
  }
  // No assigned role and not an owner/admin: deny every page, including the
  // dashboard, with the dedicated screen.
  if (pathname !== NO_ACCESS_PATH) redirect(NO_ACCESS_PATH);
  return session;
}

// KID-2571: the action-level twin of requirePortalPage. A built-in admin (or
// owner) passes; a custom-role account passes only when its role granted the
// given page; built-in staff and everyone else is refused. Used by the
// admin-surface writes the matrix covers (rooms, staff, schedules, working
// hours) so a granted page is actually usable, not just visible.
export async function requirePageCapability(pageKey: PageKey): Promise<void> {
  const session = await requireSession();
  if (session.role === "owner" || session.role === "admin") return;
  const granted = await customPageGranted(session.accountId, pageKey);
  if (!granted) redirect("/portal/dashboard");
}
