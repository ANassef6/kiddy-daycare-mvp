import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import PortalSidebar from "@/components/PortalSidebar";
import PortalAccountMenu from "@/components/PortalAccountMenu";
import LocaleGuard from "@/components/LocaleGuard";
import OperatorViewBanner from "@/components/OperatorViewBanner";
import NotificationBell from "@/components/NotificationBell";
import NotificationSoundWatcher from "@/components/NotificationSoundWatcher";
import { requireSessionWithWithdrawalCheck, requirePortalPage } from "@/lib/require";
import { requireTenantForPage, resolveTenantInstituteId } from "@/lib/tenant";
import { isInstituteReadOnly } from "@/lib/billing";
import { ensureSchema } from "@/lib/db";
import { ensureSeededSafe } from "@/lib/bootstrap";
import { getBranding } from "@/lib/theme";
import { i18nForAccount } from "@/lib/i18n-session";
import { tr } from "@/lib/i18n";
import { accountProfile, getAccount, mustChangePasswordFor } from "@/lib/auth";
import { unreadNotificationCount } from "@/lib/store";
import { instituteNameForOperatorView } from "@/lib/operator-view";
import { storageSrcFor } from "@/lib/storage";
import { effectivePermissionsForAccount } from "@/lib/roles-store";
import { isAdminRole } from "@/lib/role";
import { isPlatformOperatorRole } from "@/lib/platform";
import { PORTAL_PATH_HEADER } from "@/middleware";

export const dynamic = "force-dynamic";

export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  // KID-2406: KID-216's one-time bootstrap now runs here instead of on the
  // public root layout (which every anonymous marketing render paid for).
  await ensureSeededSafe();
  const session = await requireSessionWithWithdrawalCheck();
  // KID-199.3r: on a daycare subdomain the portal serves ONLY the host tenant.
  // Unknown subdomains land on the neutral error page; a session of another
  // daycare is fail-closed refused with the "belongs to <other>" message.
  await requireTenantForPage();
  // KID-147: same reason as app/child/layout.tsx. Only a handful of portal
  // pages and the server actions called ensureSchema(), so a pending migration
  // sat unapplied until an organic write. Both authenticated roots now apply
  // them, which makes a deploy sufficient instead of merely necessary.
  try {
    await ensureSchema();
  } catch (err) {
    console.error("ensureSchema failed on the portal layout:", err);
  }
  // KID-2571: the ONE central dynamic-roles page guard. Middleware (PORTAL_PATH_HEADER)
  // forwards every /portal pathname here, so a custom-role account is denied
  // server-side on any route its role did not grant — sidebar page, detail
  // sub-page or direct URL — with no per-page plumbing. Built-in owner/admin/
  // staff pass through untouched (their existing gates stay authoritative), a
  // failed read degrades to pass-through exactly like the other post-session
  // reads above, and utility pages (messages, notifications, account,
  // support…) stay open for everyone, as before.
  try {
    const portalPath = (await headers()).get(PORTAL_PATH_HEADER);
    if (portalPath) await requirePortalPage(portalPath);
  } catch (err) {
    if (err && typeof err === "object" && "digest" in err && String((err as { digest: string }).digest).startsWith("NEXT_REDIRECT")) throw err;
    console.error("KID-2571 portal page-guard read failed:", err);
  }
  // KID-236: the persistent "viewing as platform operator" banner rides every
  // portal page during an operator-view session. requireTenantForPage above
  // has already refused any host other than the session's bound institute.
  // KID-472: these post-session reads are pairwise independent, so they run as
  // one parallel batch instead of four sequential awaits.
  // KID-474: the bell's unread badge counts the durable notification rows
  // (message recipients get a row from the send path; reads bridge back via
  // markRead/markThreadRead).
  const [{ locale, dict }, profile, branding, operatorViewName, staffUnread, tempPasswordFlagged, pagePerms] = await Promise.all([
    i18nForAccount(session.accountId),
    accountProfile(session.accountId),
    getBranding().catch(() => ({ logoUrl: null as string | null, name: "Kiddy" })),
    session.operatorViewInstituteId
      ? instituteNameForOperatorView(session.operatorViewInstituteId).catch((err) => {
          console.error("KID-236 operator-view banner name lookup failed:", err);
          return "";
        })
      : Promise.resolve(""),
    unreadNotificationCount(session.accountId).catch((err) => {
      console.error("KID-474 staff bell unread count failed:", err);
      return 0;
    }),
    // KID-495/KID-2439: the temp-password flag gates the app (redirect below).
    // A failed read must never break the portal shell, so it degrades to
    // "not flagged".
    getAccount(session.accountId)
      .then((row) => !!row && mustChangePasswordFor(row))
      .catch((err) => {
        console.error("KID-495 portal must_change_password read failed:", err);
        return false;
      }),
    // KID-2571: the granted page set drives the sidebar for a custom-role
    // account. The cache() resolver already ran in the page guard above, so
    // this is a same-request re-read, not a second query.
    effectivePermissionsForAccount(session.accountId).catch((err) => {
      console.error("KID-2571 sidebar permission read failed:", err);
      return { builtInRole: session.role, custom: null, customRoleName: null };
    }),
  ]);
  // KID-2439: a temporary password is a hard gate — no app page renders until
  // the account replaces it (the flag clears in updateAccountPassword).
  if (tempPasswordFlagged) redirect("/change-password");
  // KID-2435 v3: a failed payment past its grace window, or a cancellation
  // whose paid month ended, makes the account read-only. The banner tells the
  // user why writes are refused; billing never disables the login.
  const tenantId = await resolveTenantInstituteId();
  const readOnly = tenantId
    ? await isInstituteReadOnly(String(tenantId)).catch((err) => {
        console.error("KID-2435 read-only state lookup failed:", err);
        return false;
      })
    : false;
  const displayName = profile.fullName || session.email;
  const logoUrl: string | null = branding.logoUrl;
  const brandName: string = branding.name;

  // KID-2576: strict access. A staff account with NO assigned custom role has
  // no portal access at all (founder decision) — no sidebar, no page content,
  // just the "contact your admin" screen. The owner is always all-access and
  // the built-in admin keeps its mapped Administrator access; the internal
  // platform operator is exempt (it is not a daycare role).
  const noAccess =
    !isAdminRole(session.role) &&
    !isPlatformOperatorRole(session.role) &&
    !pagePerms.custom;
  if (noAccess) {
    return (
      <div className="shell">
        <main className="shell-main">
          <div className="card" style={{ maxWidth: 520, margin: "10vh auto" }}>
            <h1 className="title" style={{ marginTop: 0 }}>{tr(dict, "noAccess.title")}</h1>
            <p className="muted">{tr(dict, "noAccess.message")}</p>
            <a className="btn btn-ghost small" href="/api/logout">{tr(dict, "topbar.logout")}</a>
          </div>
        </main>
      </div>
    );
  }
  return (
    <div className="shell">
      <PortalSidebar
        brandName={brandName}
        logoUrl={logoUrl}
        locale={locale}
        dict={dict}
        role={session.role}
        customPages={pagePerms.custom ? Array.from(pagePerms.custom) : null}
      />
      <LocaleGuard locale={locale} />
      <main className="shell-main">
        {/* KID-52 #12: messages, notifications and account settings live in the
            top-right corner on every portal page. */}
        <div className="portal-topbar">
          <Link href="/portal/messages" className="portal-topbar-icon" aria-label={tr(dict, "topbar.messages")} title={tr(dict, "topbar.messages")}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
            </svg>
          </Link>
          <NotificationBell
            href="/portal/notifications"
            label={tr(dict, "topbar.notifications")}
            badgeAriaLabel={tr(dict, "parent.notificationsBadgeAria", {
              count: staffUnread,
            })}
            unread={staffUnread}
          />
          <PortalAccountMenu
            email={session.email}
            role={session.role}
            displayName={displayName}
            // KID-1177: private photo refs mint their signed URL here, in the
            // server layout — the client menu stays a dumb renderer.
            photoUrl={profile.photoUrl ? await storageSrcFor(profile.photoUrl) : null}
            dict={dict}
          />
        </div>
        {readOnly && (
          <div
            className="small"
            role="status"
            style={{
              background: "#fef3c7",
              border: "1px solid #f59e0b",
              borderRadius: 8,
              padding: "8px 12px",
              marginBottom: 12,
            }}
          >
            {tr(dict, "topbar.readOnly")}
          </div>
        )}
        {!session.emailConfirmed && (
          <div
            className="small"
            style={{
              background: "#fef3c7",
              border: "1px solid #f59e0b",
              borderRadius: 8,
              padding: "8px 12px",
              marginBottom: 12,
            }}
          >
            {tr(dict, "topbar.emailNotConfirmed")}
            <Link href="/welcome" className="small" style={{ marginLeft: 8, fontWeight: 600 }}>
              {tr(dict, "topbar.confirmEmail")}
            </Link>
          </div>
        )}
        {/* KID-495: temp-password accounts are prompted (never locked out) to
            change their password in account settings; a successful change
            clears the flag and this banner disappears. */}
        {tempPasswordFlagged && (
          <div
            className="small"
            role="alert"
            style={{
              background: "#fffbeb",
              border: "1px solid #f59e0b",
              borderRadius: 8,
              padding: "8px 12px",
              marginBottom: 12,
            }}
          >
            {tr(dict, "account.tempPasswordBanner")}
            <Link href="/portal/account" className="small" style={{ marginLeft: 8, fontWeight: 600 }}>
              {tr(dict, "account.tempPasswordBannerAction")}
            </Link>
          </div>
        )}
        {session.operatorViewInstituteId && (
          <OperatorViewBanner instituteName={operatorViewName} dict={dict} />
        )}
        {children}
        {/* KID-685: the KID-480 in-app sound watcher now rides the portal
            shell too — a new unread row for the signed-in staff account plays
            the bundled beep when the browser allows it (audio needs a prior
            user interaction on the page and is not guaranteed in a hidden
            tab; the watcher degrades silently and honors the KID-480
            "kiddy:notificationSound" off switch). */}
        <NotificationSoundWatcher />
      </main>
    </div>
  );
}