// KID-2586: custom roles never saw the Tools group because PortalSidebar
// assembled it only inside `if (adminNav)`. The six grantable Tools pages were
// offered by the role builder and accepted by the server guard, but the
// sidebar had no group for the customPages filter to keep. These tests pin the
// assembled group (EN + AR), the group-header fallback, the unchanged
// owner/admin/no-role nav, and the direct-URL server guard for every Tools
// page (granted -> pass, ungranted -> 307 redirect).

import crypto from "crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ar, dictionaries, en } from "@/lib/i18n";
import PortalSidebar, { portalNav } from "@/components/PortalSidebar";
import { createAccount, createSessionToken } from "@/lib/auth";
import { queryGet, queryRun } from "@/lib/db";
import { createRole, setStaffAccountRole } from "@/lib/roles-store";
import { requirePortalPage } from "@/lib/require";
import * as store from "@/lib/store";
import { seedFixture } from "../helpers";

const state = vi.hoisted(() => ({ cookie: "", pathname: "/portal/report-center" }));

vi.mock("next/headers", () => ({
  headers: () => new Headers(state.cookie ? { cookie: state.cookie } : {}),
  cookies: () => ({
    get: (name: string) =>
      name === "kiddy_sess" && state.cookie
        ? { value: state.cookie.replace(/^kiddy_sess=/, "") }
        : undefined,
  }),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => state.pathname,
  redirect: (url: string) => {
    const err = new Error("NEXT_REDIRECT") as Error & { digest: string };
    err.digest = `NEXT_REDIRECT;replace;${url};307;`;
    throw err;
  },
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

const TOOLS = [
  { key: "report-center", href: "/portal/report-center", en: "Report center", ar: "مركز التقارير" },
  { key: "tags", href: "/portal/tags", en: "Smart list", ar: "القائمة الذكية" },
  { key: "forms", href: "/portal/forms", en: "Smart form", ar: "النموذج الذكي" },
  { key: "surveys", href: "/portal/surveys", en: "Surveys", ar: "الاستبيانات" },
  { key: "performance", href: "/portal/performance", en: "Performance", ar: "الأداء" },
  { key: "finance", href: "/portal/finance", en: "Finance", ar: "المالية" },
] as const;

const ALL_TOOL_KEYS = ["dashboard", ...TOOLS.map((t) => t.key)];

function groupByLabel(groups: ReturnType<typeof portalNav>, label: string) {
  return groups.find((g) => g.label === label);
}

describe("KID-2586 sidebar Tools group for custom roles", () => {
  it("gives a custom role granted all Tools pages the Tools group with exactly the six items (EN + AR)", () => {
    for (const [dict, labels] of [
      [en, TOOLS.map((t) => t.en)],
      [ar, TOOLS.map((t) => t.ar)],
    ] as const) {
      const groups = portalNav(dict, "staff", ALL_TOOL_KEYS);
      const tools = groupByLabel(groups, dict.nav.tools);
      expect(tools).toBeTruthy();
      expect(tools!.href).toBe("/portal/report-center");
      expect(tools!.items.map((i) => i.href)).toEqual(TOOLS.map((t) => t.href));
      expect(tools!.items.map((i) => i.label)).toEqual(labels);
      // Owner-exclusive surfaces are never offered/appear for a custom role.
      expect(tools!.items.map((i) => i.href)).not.toContain("/portal/account-billing");
      expect(tools!.items.map((i) => i.href)).not.toContain("/portal/enhancements");
      // Unowned groups/items are gone for this narrow role.
      expect(groups.map((g) => g.label)).toEqual([dict.nav.home, dict.nav.tools]);
    }
  });

  it("renders the Tools group and labels in the sidebar for EN and AR custom roles", () => {
    for (const [dict, toolLabel, labels] of [
      [en, "Tools", TOOLS.map((t) => t.en)],
      [ar, "الأدوات", TOOLS.map((t) => t.ar)],
    ] as const) {
      const html = renderToStaticMarkup(
        <PortalSidebar
          brandName="Test Daycare"
          locale={dict === en ? "en" : "ar"}
          dict={dict}
          role="staff"
          customPages={ALL_TOOL_KEYS}
        />
      );
      expect(html).toContain(toolLabel);
      for (const label of labels) expect(html).toContain(label);
      expect(html).not.toContain(dict.nav.accountBilling);
      expect(html).not.toContain(dict.nav.enhancements);
    }
  });

  it("re-points the Tools group header at a granted page when Report center is not granted", () => {
    const onlyFinance = portalNav(en, "staff", ["dashboard", "finance"]);
    const tools = groupByLabel(onlyFinance, en.nav.tools);
    expect(tools!.items.map((i) => i.href)).toEqual(["/portal/finance"]);
    expect(tools!.href).toBe("/portal/finance");

    const tagsAndSurveys = portalNav(en, "staff", ["dashboard", "surveys", "tags"]);
    const tools2 = groupByLabel(tagsAndSurveys, en.nav.tools);
    expect(tools2!.items.map((i) => i.href)).toEqual(["/portal/tags", "/portal/surveys"]);
    expect(tools2!.href).toBe("/portal/tags");

    // No granted Tools page means no Tools group at all.
    const dashboardOnly = portalNav(en, "staff", ["dashboard"]);
    expect(dashboardOnly.map((g) => g.label)).toEqual([en.nav.home]);
    expect(groupByLabel(dashboardOnly, en.nav.tools)).toBeUndefined();
  });

  it("keeps the built-in owner, admin, and no-role staff navigation identical to today", () => {
    const hrefs = (groups: ReturnType<typeof portalNav>, label: string) =>
      groupByLabel(groups, label)!.items.map((i) => i.href);

    const owner = portalNav(en, "owner", null);
    expect(owner.map((g) => g.label)).toEqual([
      en.nav.home, en.nav.children, en.nav.learning, en.nav.staff, en.nav.tools, en.nav.settings,
    ]);
    // KID-2642: the owner profit view joins the exact-owner tools entries.
    expect(hrefs(owner, en.nav.tools)).toEqual([
      "/portal/report-center", "/portal/tags", "/portal/forms", "/portal/surveys",
      "/portal/performance", "/portal/finance", "/portal/account-billing", "/portal/enhancements",
      "/portal/profit",
    ]);
    expect(hrefs(owner, en.nav.children)).toContain("/portal/supplies");
    expect(hrefs(owner, en.nav.children)).toContain("/portal/rooms");
    expect(hrefs(owner, en.nav.staff)).toEqual([
      "/portal/staff", "/portal/staff/schedule", "/portal/staff/hours", "/portal/staff/roles",
    ]);
    expect(hrefs(owner, en.nav.settings)).toEqual([
      "/portal/settings", "/portal/settings/opening", "/portal/settings/closings",
      "/portal/settings/parents", "/portal/settings/newsfeed", "/portal/settings/messenger",
    ]);

    const admin = portalNav(en, "admin", null);
    expect(admin.map((g) => g.label)).toEqual(owner.map((g) => g.label));
    expect(hrefs(admin, en.nav.tools)).toEqual([
      "/portal/report-center", "/portal/tags", "/portal/forms", "/portal/surveys",
      "/portal/performance", "/portal/finance",
    ]);

    const staff = portalNav(en, "staff", null);
    expect(staff.map((g) => g.label)).toEqual([
      en.nav.home, en.nav.children, en.nav.learning, en.nav.staff,
    ]);
    expect(hrefs(staff, en.nav.children)).toEqual([
      "/portal/children", "/portal/attendance", "/portal/consents",
    ]);
    expect(hrefs(staff, en.nav.staff)).toEqual(["/portal/staff"]);
  });
});

describe("KID-2586 server guard for the six Tools pages", () => {
  let iid: string;

  beforeEach(async () => {
    await seedFixture();
    iid = String((await queryGet("SELECT id FROM institute LIMIT 1"))!.id);
    state.cookie = "";
  });

  async function accountWithRole(name: string, granted?: string[]): Promise<{ accountId: string; email: string }> {
    const staff = await store.createStaff({ instituteId: iid, fullName: name, role: "staff" });
    const email = `kid2586-${crypto.randomUUID()}@example.test`;
    const account = await createAccount({ email, password: "pw-123456", fullName: name, role: "staff" });
    await queryRun("UPDATE account SET staff_id = ? WHERE id = ?", String(staff.id), String(account.id));
    if (granted) {
      const role = await createRole(iid, `Role ${name}`, granted);
      expect(await setStaffAccountRole(iid, String(staff.id), role.id)).toBe("assigned");
    }
    state.cookie = `kiddy_sess=${encodeURIComponent(
      createSessionToken({ accountId: String(account.id), role: "staff", email, emailConfirmed: true })
    )}`;
    return { accountId: String(account.id), email };
  }

  async function redirectOf(run: () => Promise<unknown>): Promise<string> {
    try {
      await run();
    } catch (err) {
      const digest = String((err as { digest?: unknown })?.digest ?? "");
      if (digest.startsWith("NEXT_REDIRECT")) return digest.split(";")[2] ?? "";
      throw err;
    }
    throw new Error("expected a redirect");
  }

  it("opens all six Tools pages for a custom role granted them, and denies owner-exclusive URLs", async () => {
    await accountWithRole("bluestaff", ALL_TOOL_KEYS);
    for (const tool of TOOLS) {
      await expect(requirePortalPage(tool.href)).resolves.toBeTruthy();
    }
    // Detail sub-routes ride their parent Tools page grant.
    await expect(requirePortalPage("/portal/report-center/detail")).resolves.toBeTruthy();
    // Owner-exclusive pages are never grantable and stay denied.
    expect(await redirectOf(() => requirePortalPage("/portal/account-billing"))).toBe("/portal/dashboard");
    expect(await redirectOf(() => requirePortalPage("/portal/enhancements"))).toBe("/portal/dashboard");
  });

  it("redirects every ungranted Tools page to the dashboard (307)", async () => {
    await accountWithRole("dashboard-only", ["dashboard"]);
    for (const tool of TOOLS) {
      expect(await redirectOf(() => requirePortalPage(tool.href))).toBe("/portal/dashboard");
    }
  });

  it("redirects a staff account with no custom role to the no-access screen (307)", async () => {
    await accountWithRole("no-role");
    for (const tool of TOOLS) {
      expect(await redirectOf(() => requirePortalPage(tool.href))).toBe("/portal/no-access");
    }
  });

  it("keeps owner and built-in admin on the existing Tools access", async () => {
    const owner = await accountWithRole("owner-ish");
    await queryRun("UPDATE account SET role = 'owner' WHERE id = ?", owner.accountId);
    state.cookie = `kiddy_sess=${encodeURIComponent(
      createSessionToken({ accountId: owner.accountId, role: "owner", email: owner.email, emailConfirmed: true })
    )}`;
    for (const tool of TOOLS) {
      await expect(requirePortalPage(tool.href)).resolves.toBeTruthy();
    }

    const admin = await accountWithRole("admin-ish");
    await queryRun("UPDATE account SET role = 'admin' WHERE id = ?", admin.accountId);
    state.cookie = `kiddy_sess=${encodeURIComponent(
      createSessionToken({ accountId: admin.accountId, role: "admin", email: admin.email, emailConfirmed: true })
    )}`;
    for (const tool of TOOLS) {
      await expect(requirePortalPage(tool.href)).resolves.toBeTruthy();
    }
  });
});
