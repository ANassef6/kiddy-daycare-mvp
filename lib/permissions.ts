// KID-2571: the dynamic-roles permission matrix.
//
// Client-safe by design (no server imports) — the sidebar and the role-builder
// checklist render straight off this catalog, while the server pages/actions
// resolve the same keys through lib/roles-store.ts.
//
// Shape of the system:
// - The catalog below mirrors the main sidebar, grouped by the sidebar's main
//   label (founder decision, KID-215 #2). Every entry is one grantable page.
// - `owner` is implicitly all-access and can never be edited down.
// - Built-in `admin` / `staff` keep their pre-KID-2571 behavior byte-for-byte:
//   an account with no custom role (account.role_id NULL) resolves to the
//   built-in defaults below, and every pre-existing role gate stays in place.
//   Nothing gains access it didn't have (migration rule).
// - Custom roles are additive: a staff account with account.role_id set sees
//   exactly the granted pages — in the sidebar and on direct URL — and is
//   denied everywhere else.

export type PageKey = string;

// KID-2576: the landing screen for a staff account with NO assigned custom
// role. Strict access (founder decision) means no sidebar page is reachable;
// this one path is the exception so the user can read "contact your admin"
// instead of a redirect loop.
export const NO_ACCESS_PATH = "/portal/no-access";

export type CatalogPage = {
  key: PageKey;
  href: string;
  labelKey: string;
  // Owner-exclusive surfaces (Account billing, Enhancement requests) are never
  // grantable to a role — only the exact owner role reaches them (KID-246).
  ownerOnly?: boolean;
  // KID-2580: grantable to custom roles, but not part of the built-in admin
  // default set. Built-in admins still reach these pages through the admin
  // role bypass; excluding them here keeps the KID-2576 Administrator role
  // backfill byte-for-byte stable (no data migration for an additive grant).
  customGrantOnly?: boolean;
};

export type CatalogGroup = {
  key: string;
  labelKey: string;
  href: string;
  pages: CatalogPage[];
};

// The order is the sidebar order (founder-confirmed menu tree). `href` of a
// page is the canonical sidebar route; sub-routes (child detail, room detail,
// learning/curriculum, …) ride their parent page's grant by prefix.
export const PAGE_CATALOG: CatalogGroup[] = [
  {
    key: "home",
    labelKey: "nav.home",
    href: "/portal/dashboard",
    pages: [
      { key: "dashboard", href: "/portal/dashboard", labelKey: "nav.dashboard" },
      { key: "newsfeed", href: "/portal/newsfeed", labelKey: "nav.newsFeed" },
      { key: "calendar", href: "/portal/calendar", labelKey: "nav.calendar" },
      { key: "events", href: "/portal/events", labelKey: "nav.events" },
      { key: "drive", href: "/portal/drive", labelKey: "nav.parentDrive" },
    ],
  },
  {
    key: "children",
    labelKey: "nav.children",
    href: "/portal/children",
    pages: [
      { key: "children", href: "/portal/children", labelKey: "nav.childProfile" },
      { key: "attendance", href: "/portal/attendance", labelKey: "nav.attendance" },
      { key: "consents", href: "/portal/consents", labelKey: "nav.childrenConsents" },
      { key: "supplies", href: "/portal/supplies", labelKey: "nav.supplies" },
      { key: "rooms", href: "/portal/rooms", labelKey: "nav.rooms" },
    ],
  },
  {
    key: "learning",
    labelKey: "nav.learning",
    href: "/portal/learning",
    pages: [
      { key: "learning", href: "/portal/learning", labelKey: "nav.development" },
      { key: "learning-activities", href: "/portal/learning/activities", labelKey: "nav.activities" },
      { key: "learning-homework", href: "/portal/learning/homework", labelKey: "nav.homework" },
    ],
  },
  {
    key: "staff",
    labelKey: "nav.staff",
    href: "/portal/staff",
    pages: [
      { key: "staff", href: "/portal/staff", labelKey: "nav.staffProfile" },
      { key: "staff-schedule", href: "/portal/staff/schedule", labelKey: "nav.staffSchedule" },
      { key: "staff-hours", href: "/portal/staff/hours", labelKey: "nav.workingHours" },
    ],
  },
  {
    key: "tools",
    labelKey: "nav.tools",
    href: "/portal/report-center",
    pages: [
      { key: "report-center", href: "/portal/report-center", labelKey: "nav.reportCenter" },
      { key: "tags", href: "/portal/tags", labelKey: "nav.smartList" },
      { key: "forms", href: "/portal/forms", labelKey: "nav.smartForm" },
      { key: "surveys", href: "/portal/surveys", labelKey: "nav.surveys" },
      { key: "performance", href: "/portal/performance", labelKey: "nav.performance" },
      { key: "finance", href: "/portal/finance", labelKey: "nav.finance" },
      // Owner-exclusive surfaces (KID-246 / KID-258): never grantable, never
      // visible in the role builder — only the exact owner role can reach them.
      { key: "account-billing", href: "/portal/account-billing", labelKey: "nav.accountBilling", ownerOnly: true },
      { key: "enhancements", href: "/portal/enhancements", labelKey: "nav.enhancements", ownerOnly: true },
      // KID-2642: the owner profit view — the expense ledger and monthly net
      // result. Owner-only by plan (never role-configurable, never grantable).
      { key: "profit", href: "/portal/profit", labelKey: "nav.ownerProfit", ownerOnly: true },
    ],
  },
  {
    key: "settings",
    labelKey: "nav.settings",
    href: "/portal/settings/closings",
    pages: [
      // KID-2580: Settings pages whose save actions are page-authorized. The
      // General and Opening pages stay built-in-admin-only surfaces: their
      // actions (center profile, branding/logo, working hours) keep
      // requireAdmin() with no page key, so they are deliberately NOT in the
      // grantable matrix.
      { key: "settings-closings", href: "/portal/settings/closings", labelKey: "nav.settingsClosings", customGrantOnly: true },
      { key: "settings-parents", href: "/portal/settings/parents", labelKey: "nav.settingsParents", customGrantOnly: true },
      { key: "settings-newsfeed", href: "/portal/settings/newsfeed", labelKey: "nav.settingsNewsfeed", customGrantOnly: true },
      { key: "settings-messenger", href: "/portal/settings/messenger", labelKey: "nav.settingsMessenger", customGrantOnly: true },
    ],
  },
];

// KID-2642: "profit" joins the owner-exclusive set — never grantable, never
// in the built-in admin default, and a forged role POST cannot smuggle it in
// (sanitizePermissionKeys refuses unknown/owner-exclusive keys).
export const OWNER_EXCLUSIVE_PAGES: ReadonlySet<PageKey> = new Set(["account-billing", "enhancements", "profit"]);

// KID-2580: the F-5 authorization table. A settings save action may pass the
// page key of the page that owns it, so a custom role granted that page can
// save it. `null` means built-in admin/owner only (privilege management).
// This table is the single source of truth for the server actions and the
// unit test that pins the boundary.
export const SETTINGS_SAVE_ACTION_KEYS = {
  saveClosingDayAction: "settings-closings",
  cancelClosingDayAction: "settings-closings",
  saveParentSettingsAction: "settings-parents",
  saveMessengerSettingsAction: "settings-messenger",
  saveNewsfeedSettingsAction: "settings-newsfeed",
  createRoleAction: null,
  updateRoleAction: null,
  deleteRoleAction: null,
  assignStaffRoleAction: null,
} as const satisfies Record<string, PageKey | null>;

export type SettingsSaveAction = keyof typeof SETTINGS_SAVE_ACTION_KEYS;

export function settingsSavePageKey(action: SettingsSaveAction): PageKey | undefined {
  return SETTINGS_SAVE_ACTION_KEYS[action] ?? undefined;
}

// Pages that are not part of the grantable matrix but exist under /portal.
// They are utility surfaces every staff-side session could always reach
// (messages, notifications, account settings, support, incidents, reports,
// inquiries, audit …). Their pre-existing gates (e.g. audit's admin-only
// redirect) stay authoritative — the dynamic-roles layer never widens them.
export const NON_CATALOG_UTILITY_PREFIXES: readonly string[] = [
  "/portal/messages",
  "/portal/notifications",
  "/portal/account",
  "/portal/support",
  "/portal/incidents",
  "/portal/reports",
  "/portal/inquiries",
];

export function catalogPages(): CatalogPage[] {
  return PAGE_CATALOG.flatMap((g) => g.pages);
}

export function catalogPageKeys(): PageKey[] {
  return catalogPages().map((p) => p.key);
}

// --- built-in defaults -------------------------------------------------------
// `admin`: every page except the owner-exclusive surfaces — this is exactly
// what the pre-KID-2571 admin sidebar + server gates allowed (the owner-only
// pages re-check the session for the exact owner role).
// `staff`: the current staff set — Home, Children (minus the admin-only
// Supplies/Rooms entries), Learning, own staff profile — plus the Tools pages
// staff could already reach by URL with scoped data (they were sidebar-hidden
// but never server-denied; that behavior is preserved unchanged).
export function builtInDefaultPages(role: string): Set<PageKey> {
  if (role === "owner") return new Set(catalogPageKeys());
  if (role === "admin") {
    const customGrantOnly = new Set(
      catalogPages().filter((p) => p.customGrantOnly).map((p) => p.key)
    );
    return new Set(
      catalogPageKeys().filter((k) => !OWNER_EXCLUSIVE_PAGES.has(k) && !customGrantOnly.has(k))
    );
  }
  if (role === "staff") {
    return new Set([
      "dashboard",
      "newsfeed",
      "calendar",
      "events",
      "drive",
      "children",
      "attendance",
      "consents",
      "learning",
      "learning-activities",
      "learning-homework",
      "staff",
      "supplies",
      "report-center",
      "tags",
      "forms",
      "surveys",
      "performance",
      "finance",
    ]);
  }
  return new Set();
}

export function isGrantablePageKey(key: string): boolean {
  const page = catalogPages().find((p) => p.key === key);
  return !!page && !page.ownerOnly;
}

// --- pure checks (shared by server guard and sidebar) ------------------------

function matchesHref(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(href.endsWith("/") ? href : `${href}/`);
}

// Resolve a portal pathname to its catalog page key. Longest href wins so
// /portal/staff/schedule resolves to `staff-schedule`, not `staff`. Utility
// pages return null (no catalog page owns them).
export function pageKeyForPathname(pathname: string): PageKey | null {
  const pages = catalogPages().sort((a, b) => b.href.length - a.href.length);
  for (const page of pages) {
    if (matchesHref(pathname, page.href)) return page.key;
  }
  return null;
}

export function isUtilityPortalPath(pathname: string): boolean {
  return NON_CATALOG_UTILITY_PREFIXES.some((prefix) => matchesHref(pathname, prefix));
}

// A custom-role account may open the pathname only when a granted page owns
// it. Utility pages stay open for every staff-side session, exactly as before.
export function customRoleAllowsPathname(granted: ReadonlySet<PageKey>, pathname: string): boolean {
  if (isUtilityPortalPath(pathname)) return true;
  const key = pageKeyForPathname(pathname);
  if (!key) return false;
  return granted.has(key);
}

// Normalize + validate a permission list coming from a role-builder form.
// Duplicates are dropped, unknown and owner-exclusive keys are refused — a
// forged POST can never smuggle account-billing/enhancements into a role.
export function sanitizePermissionKeys(input: unknown): PageKey[] {
  if (!Array.isArray(input)) return [];
  const grantable = new Set(catalogPageKeys().filter((k) => !OWNER_EXCLUSIVE_PAGES.has(k)));
  const out: PageKey[] = [];
  for (const raw of input) {
    const key = String(raw ?? "").trim();
    if (!grantable.has(key)) continue;
    if (!out.includes(key)) out.push(key);
  }
  return out;
}

export function parseStoredPermissions(raw: unknown): PageKey[] {
  if (Array.isArray(raw)) return sanitizePermissionKeys(raw);
  if (typeof raw !== "string" || raw.trim() === "") return [];
  try {
    return sanitizePermissionKeys(JSON.parse(raw));
  } catch {
    return [];
  }
}
