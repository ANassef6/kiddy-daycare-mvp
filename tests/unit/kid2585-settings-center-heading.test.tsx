// KID-2585 + KID-2591: the Settings sidebar group shows no section captions.
// KID-2585 removed the "Center" heading; KID-2591 removed the "Communication"
// heading. General / Opening / Closings / Parents / Newsfeed posts / Messenger
// sit directly under Settings with every item, order and href unchanged.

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

function expectNoSettingsCaptions(html: string, dict: { nav: Record<string, string> }) {
  for (const item of SETTINGS_ITEMS) {
    expect(html).toContain(`href="${item.href}"`);
    expect(html).toContain(dict.nav[item.key]);
  }
  expect(html).not.toContain("portal-nav-section");
  expect(html).not.toMatch(/>\s*Communication\s*</);
  expect(html).not.toMatch(/>\s*التواصل\s*</);
  let last = -1;
  for (const item of SETTINGS_ITEMS) {
    const at = html.indexOf(dict.nav[item.key]);
    expect(at).toBeGreaterThan(last);
    last = at;
  }
}

describe("KID-2585 + KID-2591: Settings group has no section captions", () => {
  it("keeps every Settings item and href, with no sectionLabel or item section", () => {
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
      expect(group!.items.every((i) => i.section === undefined)).toBe(true);
    }
  });

  it("keeps the Settings caption keys out of the EN and AR dictionaries", () => {
    for (const dict of [dictionaries.en, dictionaries.ar]) {
      const nav = dict.nav as unknown as Record<string, string | undefined>;
      expect(nav.settingsCommunication).toBeUndefined();
    }
  });

  it("leaves custom-role filtering untouched for the six Settings items", () => {
    const group = portalNav(dictionaries.en as never, "staff", [
      "settings-parents",
      "settings-messenger",
    ]).find((g) => g.label === dictionaries.en.nav.settings);
    expect(group).toBeTruthy();
    expect(group!.items.map((i) => i.href)).toEqual([
      "/portal/settings/parents",
      "/portal/settings/messenger",
    ]);
    expect(group!.sectionLabel).toBeUndefined();
    expect(group!.items.every((i) => i.section === undefined)).toBe(true);
  });

  it("renders no section captions in EN and keeps the Settings items in order", () => {
    const html = renderToStaticMarkup(
      <PortalSidebar
        brandName="Sunshine Daycare"
        locale="en"
        dict={dictionaries.en as never}
        role="owner"
      />
    );
    const sidebar = html.slice(html.indexOf('<aside class="shell-side"'));
    expectNoSettingsCaptions(sidebar, dictionaries.en as unknown as { nav: Record<string, string> });
  });

  it("renders no section captions in AR and keeps the Settings items in order", () => {
    const html = renderToStaticMarkup(
      <PortalSidebar
        brandName="Sunshine Daycare"
        locale="ar"
        dict={dictionaries.ar as never}
        role="owner"
      />
    );
    const sidebar = html.slice(html.indexOf('<aside class="shell-side"'));
    expectNoSettingsCaptions(sidebar, dictionaries.ar as unknown as { nav: Record<string, string> });
  });
});
