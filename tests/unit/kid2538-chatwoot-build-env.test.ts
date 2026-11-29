// KID-2538: the Chatwoot widget is configured only by NEXT_PUBLIC_* build-time
// values. A production build that carries neither value silently ships the
// widget off (KID-2538), and a half-set pair ships a permanently disabled
// widget (KID-2465). Pin the strengthened guard in next.config.mjs: required
// for production/staging cuts, explicitly opt-out-able for previews/local, and
// impossible to satisfy by accident.

import { afterEach, describe, expect, it, vi } from "vitest";
import { assertChatwootBuildEnv, CHATWOOT_OFF_ENV } from "../../next.config.mjs";

const BASE_URL = "https://chatwoot.kiddyapp.net";
const TOKEN = "test-website-token-0000";
const production = { NODE_ENV: "production" };

afterEach(() => {
  vi.restoreAllMocks();
});

describe("KID-2538 Chatwoot build environment guard", () => {
  it("accepts both values set in a production build", () => {
    expect(() =>
      assertChatwootBuildEnv({
        ...production,
        NEXT_PUBLIC_CHATWOOT_BASE_URL: BASE_URL,
        NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN: TOKEN,
      }),
    ).not.toThrow();
  });

  it("fails a production build when both values are missing and there is no opt-out", () => {
    expect(() => assertChatwootBuildEnv({ ...production })).toThrow(/KID-2538/);
    expect(() =>
      assertChatwootBuildEnv({
        ...production,
        NEXT_PUBLIC_CHATWOOT_BASE_URL: "  ",
        NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN: "",
      }),
    ).toThrow(/NEXT_PUBLIC_CHATWOOT_BASE_URL and NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN/);
  });

  it("allows a production build to opt out explicitly with KIDDY_CHATWOOT_OFF=1", () => {
    expect(() =>
      assertChatwootBuildEnv({ ...production, [CHATWOOT_OFF_ENV]: "1" }),
    ).not.toThrow();
  });

  it("rejects any widget value when opted out, even a half-set pair", () => {
    expect(() =>
      assertChatwootBuildEnv({
        ...production,
        NEXT_PUBLIC_CHATWOOT_BASE_URL: BASE_URL,
        [CHATWOOT_OFF_ENV]: "1",
      }),
    ).toThrow(/must not carry both an explicit off switch and widget configuration/);
  });

  it("rejects a base URL without a website token in a production build", () => {
    expect(() =>
      assertChatwootBuildEnv({
        ...production,
        NEXT_PUBLIC_CHATWOOT_BASE_URL: BASE_URL,
      }),
    ).toThrow(/NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN is empty/);
  });

  it("rejects a website token without a base URL in a production build", () => {
    expect(() =>
      assertChatwootBuildEnv({
        ...production,
        NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN: TOKEN,
      }),
    ).toThrow(/NEXT_PUBLIC_CHATWOOT_BASE_URL is empty/);
  });

  it("rejects an explicit opt-out that also carries widget values", () => {
    expect(() =>
      assertChatwootBuildEnv({
        ...production,
        NEXT_PUBLIC_CHATWOOT_BASE_URL: BASE_URL,
        NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN: TOKEN,
        [CHATWOOT_OFF_ENV]: "1",
      }),
    ).toThrow(/must not carry both an explicit off switch and widget configuration/);
  });

  it("keeps local and preview builds running widget-off without noise or an opt-out", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(() => assertChatwootBuildEnv({ NODE_ENV: "development" })).not.toThrow();
    expect(() => assertChatwootBuildEnv({ NODE_ENV: "test" })).not.toThrow();
    expect(warn).not.toHaveBeenCalled();
  });

  it("only warns about a half-set pair outside production builds", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(() =>
      assertChatwootBuildEnv({
        NODE_ENV: "development",
        NEXT_PUBLIC_CHATWOOT_BASE_URL: BASE_URL,
      }),
    ).not.toThrow();
    expect(warn).toHaveBeenCalledOnce();
  });

  it("only warns about a contradictory opt-out outside production builds", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(() =>
      assertChatwootBuildEnv({
        NODE_ENV: "development",
        NEXT_PUBLIC_CHATWOOT_BASE_URL: BASE_URL,
        NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN: TOKEN,
        [CHATWOOT_OFF_ENV]: "1",
      }),
    ).not.toThrow();
    expect(warn).toHaveBeenCalledOnce();
  });

  it("does not echo either configured value or the token in a failure message", () => {
    let message = "";
    try {
      assertChatwootBuildEnv({
        ...production,
        NEXT_PUBLIC_CHATWOOT_BASE_URL: BASE_URL,
      });
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain("KID-2538");
    expect(message).not.toContain(TOKEN);
    expect(message).not.toContain(BASE_URL);
  });
});
