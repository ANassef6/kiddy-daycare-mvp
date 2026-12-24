// KID-2621: the Chatwoot widget follows the app locale.
//
// The root layout resolves the request's locale (account language for the
// app, site locale on public pages) and passes it to ChatwootWidget. The
// widget seeds window.chatwootSettings.locale before chatwootSDK.run so the
// initial iframe config-set opens localized, and switches a live widget via
// $chatwoot.setLocale on session locale changes without a page reload.

import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  applyChatwootLocale,
  runChatwootSdk,
  type ChatwootApi,
} from "@/components/ChatwootWidget";

function readRepo(rel: string): string {
  return fs.readFileSync(path.join(process.cwd(), rel), "utf8");
}

function fakeChatwoot(overrides: Partial<ChatwootApi> = {}): ChatwootApi & {
  setLocale: ReturnType<typeof vi.fn>;
} {
  return {
    setUser: vi.fn(),
    setLocale: vi.fn(),
    hasLoaded: true,
    ...overrides,
  } as ChatwootApi & { setLocale: ReturnType<typeof vi.fn> };
}

describe("KID-2621: Chatwoot widget locale follows the app locale", () => {
  it("root layout passes the resolved locale to the widget", () => {
    const layout = readRepo("app/layout.tsx");
    expect(layout).toContain("<ChatwootWidget locale={locale} />");
  });

  it("runChatwootSdk seeds chatwootSettings.locale before chatwootSDK.run", () => {
    let settingsAtRun: unknown;
    const win = {
      chatwootSettings: { position: "right" },
      chatwootSDK: {
        run: () => {
          settingsAtRun = (win as unknown as Window).chatwootSettings;
        },
      },
    } as unknown as Window;
    runChatwootSdk(win, { websiteToken: "tok", baseUrl: "https://chat.example" }, "ar");
    expect((win as unknown as { chatwootSettings: unknown }).chatwootSettings).toEqual({
      position: "right",
      locale: "ar",
    });
    expect(settingsAtRun).toEqual({ position: "right", locale: "ar" });
  });

  it("switches a loaded widget once per locale change through setLocale", () => {
    const win = { __kiddyChatwootLocale: undefined } as unknown as Window;
    const chatwoot = fakeChatwoot();

    expect(applyChatwootLocale(chatwoot, "ar", win)).toBe(true);
    expect(chatwoot.setLocale).toHaveBeenCalledTimes(1);
    expect(chatwoot.setLocale).toHaveBeenLastCalledWith("ar");
    expect(chatwoot.locale).toBe("ar");
    expect(win.__kiddyChatwootLocale).toBe("ar");

    // Same locale again: no duplicate set-locale message.
    expect(applyChatwootLocale(chatwoot, "ar", win)).toBe(true);
    expect(chatwoot.setLocale).toHaveBeenCalledTimes(1);

    expect(applyChatwootLocale(chatwoot, "en", win)).toBe(true);
    expect(chatwoot.setLocale).toHaveBeenCalledTimes(2);
    expect(chatwoot.setLocale).toHaveBeenLastCalledWith("en");
    expect(chatwoot.locale).toBe("en");
  });

  it("defers until load while the iframe is still booting, then applies the current locale", () => {
    const win = { __kiddyChatwootLocale: undefined } as unknown as Window;
    const chatwoot = fakeChatwoot({ hasLoaded: false });

    expect(applyChatwootLocale(chatwoot, "ar", win)).toBe(true);
    expect(chatwoot.setLocale).not.toHaveBeenCalled();
    // The SDK's config-set on load reads this cached value.
    expect(chatwoot.locale).toBe("ar");

    chatwoot.hasLoaded = true;
    expect(applyChatwootLocale(chatwoot, "ar", win)).toBe(true);
    expect(chatwoot.setLocale).toHaveBeenCalledTimes(1);
    expect(chatwoot.setLocale).toHaveBeenLastCalledWith("ar");
  });

  it("degrades before the SDK exists and reports setLocale failures", () => {
    expect(applyChatwootLocale(undefined, "ar")).toBe(false);

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const noApi = fakeChatwoot();
    (noApi as { setLocale?: unknown }).setLocale = undefined;
    expect(applyChatwootLocale(noApi, "ar", {} as Window)).toBe(false);

    const failing = fakeChatwoot({
      setLocale: vi.fn(() => {
        throw new Error("iframe gone");
      }),
    });
    expect(applyChatwootLocale(failing, "ar", {} as Window)).toBe(false);
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("the widget seeds settings before the SDK and switches the live widget on locale", () => {
    const src = readRepo("components/ChatwootWidget.tsx");
    expect(src).toContain("chatwootSettings");
    expect(src).toContain("applyChatwootLocale(window.$chatwoot, locale, window)");
    expect(src).toContain("runChatwootSdk(window, { websiteToken: WEBSITE_TOKEN, baseUrl: BASE_URL }, locale)");
  });
});
