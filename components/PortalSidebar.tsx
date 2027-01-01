"use client";

import Link from "next/link";
import { Fragment, useEffect, useMemo, useState } from "react";
import { usePathname } from "next/navigation";
import { tr, type Dict, type Locale } from "@/lib/i18n";
import { isAdminRole } from "@/lib/role";
import { PAGE_CATALOG, type PageKey } from "@/lib/permissions";

export type NavItem = { label: string; href: string; section?: string };
// KID-2568: a group can carry one section caption above its items.
// KID-2569: an item may start a new section; the caption renders whenever the
// section changes.
// KID-2585: the Settings group's "Center" caption is removed — General,
// Opening, Closings and Parents sit directly under the group label.
// KID-2591: the Settings group's "Communication" caption is removed too —
// Newsfeed posts and Messenger sit directly under the group label.
export type NavGroup = { label: string; href: string; items: NavItem[]; sectionLabel?: string };

// Confirmed menu tree (founder, 2026-09-13): five top-level menus. Every
// sub-item maps to a real route — nothing here may be a dead link. Labels come
// from the active locale dictionary (KID-57).
// KID-179: the sidebar Settings (gear) group was gone — account settings
// (/portal/account) live in the top-right user menu (app/portal/layout.tsx).
// KID-2568: center settings return to the sidebar as a sixth, admin-only
// "Settings" group after Tools (General / Opening / Closings). KID-2585:
// the "Center" section caption is gone; KID-2591 removed the Communication
// caption as well, so every Settings item sits directly under the group.
// The old top-right Center settings entry point is removed.
// KID-478 item 8: Supplies and Rooms left the Tools group and sit inside the
// Children group for admin roles (child-linked center operations); the
// admin-only gating is unchanged.
export function portalNav(dict: Dict, role?: string, customPages?: string[] | null): NavGroup[] {
  const t = (key: string) => tr(dict, key);
  const adminNav = isAdminRole(role ?? "");
  let groups: NavGroup[] = [
    {
      label: t("nav.home"),
      href: "/portal/dashboard",
      items: [
        { label: t("nav.dashboard"), href: "/portal/dashboard" },
        { label: t("nav.newsFeed"), href: "/portal/newsfeed" },
        { label: t("nav.calendar"), href: "/portal/calendar" },
        // KID-221: Events was the checkout gap from the KID-191 docs QA —
        // reachable only via a Calendar / Activities link and (wrongly
        // authored twice) under Home in the articles. It now has its stable
        // sidebar location, still inside the Home group it belongs to.
        { label: t("nav.events"), href: "/portal/events" },
        { label: t("nav.parentDrive"), href: "/portal/drive" },
        // KID-2644: the reminder follow-up list is a daily staff surface —
        // every staff member sees who read or answered; settings/analytics
        // inside the page stay admin-only.
        { label: t("nav.reminders"), href: "/portal/reminders" },
      ],
    },
    {
      label: t("nav.children"),
      href: "/portal/children",
      items: [
        { label: t("nav.childProfile"), href: "/portal/children" },
        { label: t("nav.attendance"), href: "/portal/attendance" },
        // KID-221: Consents used to be reachable only through the dashboard
        // card. The Children group is its intended home (child-linked
        // approvals, KID-103 classroom-scoped); the dashboard card link stays.
        { label: t("nav.childrenConsents"), href: "/portal/consents" },
        // KID-478 item 8: Supplies and Rooms join the Children group for
        // admin roles. The Rooms page itself stays scoped to the staff
        // member's assigned classrooms (KID-105 #16, unchanged).
        ...(adminNav
          ? [
              { label: t("nav.supplies"), href: "/portal/supplies" },
              { label: t("nav.rooms"), href: "/portal/rooms" },
            ]
          : []),
      ],
    },
    {
      label: t("nav.learning"),
      href: "/portal/learning",
      items: [
        { label: t("nav.development"), href: "/portal/learning" },
        { label: t("nav.activities"), href: "/portal/learning/activities" },
        { label: t("nav.homework"), href: "/portal/learning/homework" },
      ],
    },
    {
      label: t("nav.staff"),
      href: "/portal/staff",
      items: [
        { label: t("nav.staffProfile"), href: "/portal/staff" },
        // KID-2502: Schedule + Working Hours are admin surfaces; non-admin
        // staff see only their own profile (with their schedule tab).
        // KID-2571: Roles (the dynamic-roles builder) rides the same admin
        // surface set — a custom role is never grantable the role builder
        // itself, so the item disappears under the custom-role filter below.
        ...(adminNav
          ? [
              { label: t("nav.staffSchedule"), href: "/portal/staff/schedule" },
              { label: t("nav.workingHours"), href: "/portal/staff/hours" },
              { label: t("nav.roles"), href: "/portal/staff/roles" },
            ]
          : []),
      ],
    },
  ];

  // KID-105 #14: the Tools menu exposes center-wide admin surfaces (staff
  // accounts, all children, finance, etc.). KID-2586: a custom-role account
  // must also assemble this group so the customPages filter below can keep
  // the Tools pages its role granted — a custom role has adminNav=false, so
  // gating assembly on adminNav alone hid the whole group. Built-in admin /
  // owner output is unchanged (customPages is null for built-in roles).
  // KID-478 item 8: Supplies and Rooms no longer ride Tools — they live in
  // the Children group above, still admin-only.
  if (adminNav || customPages) {
    const tools: NavItem[] = [
      { label: t("nav.reportCenter"), href: "/portal/report-center" },
      // KID-86 #10: Inquiries moved under Smart Forms — no standalone entry.
      { label: t("nav.smartList"), href: "/portal/tags" },
      { label: t("nav.smartForm"), href: "/portal/forms" },
      { label: t("nav.surveys"), href: "/portal/surveys" },
      { label: t("nav.performance"), href: "/portal/performance" },
      { label: t("nav.finance"), href: "/portal/finance" },
    ];
    // KID-246: "Account billing" is the daycare OWNER's own surface — the
    // subscription plan, the read-only rates and the daycare's invoice
    // ledger. A plain admin (staff-level manager) must not see or reach it,
    // which is why this is the exact owner role, not isAdminRole. The page
    // itself (app/portal/account-billing) re-checks the session and refuses
    // every non-owner, so the tab and the URL stay in sync.
    if (role === "owner") {
      tools.push({ label: t("nav.accountBilling"), href: "/portal/account-billing" });
      // KID-258 A1 (KID-264): "Enhancements requests" rides the same EXACT
      // owner gate as Account billing (not isAdminRole — a plain admin must
      // not see it either). The page (app/portal/enhancements) re-checks the
      // session and refuses every non-owner, so the tab and the URL stay in
      // sync. Submissions land in the queue for the Vikunja sync
      // agent; the app itself never calls the sync target.
      tools.push({ label: t("nav.enhancements"), href: "/portal/enhancements" });
      // KID-2642: the owner profit view rides the same EXACT owner gate. The
      // page (app/portal/profit) re-checks the session and refuses every
      // non-owner, so the tab and the URL stay in sync.
      tools.push({ label: t("nav.ownerProfit"), href: "/portal/profit" });
    }
    groups.push({
      label: t("nav.tools"),
      href: "/portal/report-center",
      items: tools,
    });
  }

  // KID-2568: the sixth group — center settings. Built-in owner/admin see the
  // full set. KID-2580: a custom-role account also gets this group, and the
  // custom-role filter below keeps only the Settings pages its role granted,
  // so a granted page is visible and usable. Built-in staff (customPages
  // null) still see no Settings group, exactly as before.
  if (adminNav || customPages) {
    groups.push({
      label: t("nav.settings"),
      href: "/portal/settings",
      items: [
        { label: t("nav.settingsGeneral"), href: "/portal/settings" },
        { label: t("nav.settingsOpening"), href: "/portal/settings/opening" },
        { label: t("nav.settingsClosings"), href: "/portal/settings/closings" },
        { label: t("nav.settingsParents"), href: "/portal/settings/parents" },
        // KID-2569: Newsfeed posts / Messenger. KID-2591: no section caption.
        { label: t("nav.settingsNewsfeed"), href: "/portal/settings/newsfeed" },
        { label: t("nav.settingsMessenger"), href: "/portal/settings/messenger" },
      ],
    });
  }

  // KID-2571: a custom-role account sees exactly the pages its role granted —
  // sidebar and server guard read the same granted set, so a hidden link is
  // also a denied URL and vice versa. Built-in roles (customPages === null)
  // keep the legacy nav byte-for-byte; owner-exclusive surfaces are never in
  // a custom set, and the roles builder itself is not grantable.
  if (customPages) {
    const granted = new Set<PageKey>(customPages);
    const keyByHref = new Map<string, PageKey>(
      PAGE_CATALOG.flatMap((g) => g.pages).map((p) => [p.href, p.key])
    );
    groups = groups
      .map((g) => {
        const items = g.items.filter((item) => {
          const key = keyByHref.get(item.href);
          return !!key && granted.has(key);
        });
        // The group header links to its first page; point it at a page the
        // role can actually open instead of the legacy default.
        const href = items.some((i) => i.href === g.href) ? g.href : items[0]?.href ?? g.href;
        return { ...g, href, items };
      })
      .filter((g) => g.items.length > 0);
  }

  return groups;
}

function matches(pathname: string, href: string): boolean {
  // Prefix match, so child pages stay highlighted under their menu item.
  return pathname === href || pathname.startsWith(href.endsWith("/") ? href : `${href}/`);
}

// Longest-prefix wins inside a menu, so the parent label (e.g. "Child profile")
// doesn't stay highlighted when a deeper page (e.g. children/development) is
// the active route.
function activeIn(items: NavItem[], pathname: string): string {
  const hit = items.filter((i) => matches(pathname, i.href));
  if (hit.length === 0) return "";
  return hit.sort((a, b) => b.href.length - a.href.length)[0].href;
}

function PortalSidebarNav({ groups, dict }: { groups: NavGroup[]; dict: Dict }) {
  const pathname = usePathname();
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const t = (key: string) => tr(dict, key);

  // Keep the menu containing the current page expanded.
  const activeGroup = useMemo(
    () => groups.find((g) => g.items.some((item) => matches(pathname, item.href)))?.label ?? "",
    [groups, pathname]
  );
  useEffect(() => {
    // KID-52 #13: single-open accordion — navigating to another menu's page
    // collapses the previous group instead of stacking them.
    if (!activeGroup) return;
    setOpen((prev) => (prev[activeGroup] && Object.keys(prev).length === 1 ? prev : { [activeGroup]: true }));
  }, [activeGroup]);

  // KID-52 #13: accordion — expanding one group collapses the others.
  const toggle = (label: string) => () =>
    setOpen((prev) => (prev[label] ? {} : { [label]: true }));

  return (
    <>
      <div className="portal-nav">
        {groups.map((group) => {
          const activeHref = activeIn(group.items, pathname);
          const expanded = !!open[group.label] || !!activeHref;
          return (
            <div className="portal-nav-group" key={group.label}>
              <div className={`portal-nav-head${matches(pathname, group.href) ? " active" : ""}`}>
                <Link className="portal-nav-label" href={group.href} onClick={toggle(group.label)}>
                  {group.label}
                </Link>
                <button
                  type="button"
                  className="portal-nav-toggle"
                  aria-label={`${expanded ? t("nav.collapse") : t("nav.expand")} ${group.label}`}
                  aria-expanded={expanded}
                  onClick={toggle(group.label)}
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    {expanded ? <path d="M18 15l-6-6-6 6" /> : <path d="M9 18l6-6-6-6" />}
                  </svg>
                </button>
              </div>
              {expanded && (
                <div className="portal-nav-sub">
                  {group.items.map((item, index) => {
                    // KID-2569: an item can start a new section within the
                    // group. Items without a `section` inherit the group's
                    // caption (KID-2568's Center section).
                    const section = item.section ?? group.sectionLabel;
                    const previous = index === 0 ? undefined : (group.items[index - 1].section ?? group.sectionLabel);
                    const showSection = !!section && section !== previous;
                    return (
                      <Fragment key={`${item.href}-${item.label}`}>
                        {showSection && (
                          <div className="portal-nav-section" style={{ fontSize: 11, fontWeight: 700, letterSpacing: "0.04em", textTransform: "uppercase", color: "var(--color-muted)", padding: "6px 12px 2px" }}>
                            {section}
                          </div>
                        )}
                        <Link
                          href={item.href}
                          className={`portal-nav-sub-link${item.href === activeHref ? " active" : ""}`}
                          aria-current={item.href === activeHref ? "page" : undefined}
                        >
                          {item.label}
                        </Link>
                      </Fragment>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}

export default function PortalSidebar({
  brandName,
  logoUrl,
  locale,
  dict,
  role,
  customPages,
}: {
  brandName: string;
  logoUrl?: string | null;
  locale: Locale;
  dict: Dict;
  role?: string;
  // KID-2571: granted page keys for a custom-role account; null for every
  // built-in role (legacy nav unchanged).
  customPages?: string[] | null;
}) {
  const groups = useMemo(() => portalNav(dict, role, customPages), [dict, role, customPages]);
  return (
    <aside className="shell-side">
      <Link href="/portal/dashboard" className="site-brand" style={{ textDecoration: "none" }}>
        {logoUrl && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={logoUrl} alt="" width={40} height={40} className="site-logo" />
        )}
        {/* KID-493: the full daycare name sits beneath the logo (stacked by
            .site-brand); long names wrap instead of truncating. */}
        <span className="brand">{brandName}</span>
      </Link>
      {/* KID-199.1: sign-out lives only in the top-right account menu. */}
      <div className="mt-4 d-flex-col">
        <PortalSidebarNav groups={groups} dict={dict} />
      </div>
    </aside>
  );
}