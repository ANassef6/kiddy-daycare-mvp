// KID-2585: the Settings sidebar group no longer shows a "Center" section
// heading. General / Opening / Closings / Parents sit directly under Settings;
// every item and href stays unchanged and the Communication grouping for
// Newsfeed posts / Messenger stays intact in both EN and AR.

import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    className,
  }: {
    href: string;
    children: React.ReactNode;
    className?: string;
  }) => (
    <a href={href} className={className}>
      {children}
    </a>
  ),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/portal/settings",
  useRouter: () => ({ replace: () => undefined, push: () => undefined, refresh: () => undefined }),
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
}));

import PortalSidebar, { portalNav } from "@/components/PortalSidebar";
import { dictionaries } from "@/lib/i18n";

const SETTINGS_ITEMS = [
  { key: "settingsGeneral", href: "/portal/settings" },
  { key: "settingsOpening", href: "/portal/settings/opening" },
  { key: "settingsClosings", href: "/portal/settings/closings" },
  { key: "settingsParents", href: "/portal/settings/parents" },
  { key: "settingsNewsfeed", href: "/portal/settings/newsfeed" },
  { key: "settingsMessenger", href: "/portal/settings/messenger" },
] as const;

describe("KID-2585: Settings group has no Center heading", () => {
  it("keeps every Settings item and href, with no sectionLabel on the group", () => {
    for (const dict of [dictionaries.en, dictionaries.ar]) {
      const group = portalNav(dict as never, "owner").find(
        (g) => g.href === "/portal/settings"
      );
      expect(group).toBeTruthy();
      expect(group!.sectionLabel).toBeUndefined();
      const t = dict as unknown as { nav: Record<string, string> };
      expect(group!.items.map((i) => ({ label: i.label, href: i.href }))).toEqual(
        SETTINGS_ITEMS.map((item) => ({ label: t.nav[item.key], href: item.href }))
      );
    }
  });

  it("keeps the Communication section on Newsfeed posts and Messenger only", () => {
    const group = portalNav(dictionaries.en as never, "admin").find(
      (g) => g.href === "/portal/settings"
    )!;
    expect(group.items.map((i) => i.section)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      dictionaries.en.nav.settingsCommunication,
      dictionaries.en.nav.settingsCommunication,
    ]);
  });

  it("renders no Center heading in EN and keeps Communication before the last two items", () => {
    const html = renderToStaticMarkup(
      <PortalSidebar
        brandName="Sunshine Daycare"
        locale="en"
        dict={dictionaries.en as never}
        role="owner"
      />
    );
    const sidebar = html.slice(html.indexOf('<aside class="shell-side"'));
    expect(sidebar).not.toMatch(/>\s*Center\s*</);
    const sections = sidebar.match(/<div class="portal-nav-section"[^>]*>[^<]*<\/div>/g) ?? [];
    expect(sections).toHaveLength(1);
    expect(sections[0]).toContain(dictionaries.en.nav.settingsCommunication);
    for (const item of SETTINGS_ITEMS) {
      expect(sidebar).toContain(`href="${item.href}"`);
      expect(sidebar).toContain(dictionaries.en.nav[item.key]);
    }
    const communicationAt = sidebar.indexOf(dictionaries.en.nav.settingsCommunication);
    const newsfeedAt = sidebar.indexOf(dictionaries.en.nav.settingsNewsfeed);
    const messengerAt = sidebar.indexOf(dictionaries.en.nav.settingsMessenger);
    expect(communicationAt).toBeGreaterThan(sidebar.indexOf(dictionaries.en.nav.settingsParents));
    expect(newsfeedAt).toBeGreaterThan(communicationAt);
    expect(messengerAt).toBeGreaterThan(newsfeedAt);
    expect(sidebar.split(dictionaries.en.nav.settingsCommunication).length - 1).toBe(1);
  });

  it("renders no Center heading in AR and keeps the Arabic Communication heading", () => {
    const html = renderToStaticMarkup(
      <PortalSidebar
        brandName="Sunshine Daycare"
        locale="ar"
        dict={dictionaries.ar as never}
        role="owner"
      />
    );
    const sidebar = html.slice(html.indexOf('<aside class="shell-side"'));
    expect(sidebar).not.toMatch(/>\s*المركز\s*</);
    for (const item of SETTINGS_ITEMS) {
      expect(sidebar).toContain(`href="${item.href}"`);
      expect(sidebar).toContain(dictionaries.ar.nav[item.key]);
    }
    expect(sidebar).toContain(dictionaries.ar.nav.settingsCommunication);
    expect(sidebar.split(dictionaries.ar.nav.settingsCommunication).length - 1).toBe(1);
  });
});
