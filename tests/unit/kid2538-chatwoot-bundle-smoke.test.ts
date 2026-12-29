// KID-2538: pin the post-deploy bundle smoke check. The build guard cannot
// catch a deploy of the wrong artifact (stale bundle, wrong branch,
// wrangler-only config), so this fetches the deployed page + layout chunk and
// proves the Chatwoot base URL (and optionally the token) reached the client.

import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_CHATWOOT_BASE_URL,
  extractLayoutChunkPaths,
  extractScriptChunkPaths,
  verifyChatwootBundle,
} from "../../scripts/verify-chatwoot-bundle.mjs";

const PAGE_URL = "https://staging.kiddyapp.net/login";
const BASE_URL = "https://chatwoot.kiddyapp.net";
const TOKEN = "website-token-abc123";

function mockFetch(bodies: Record<string, string>, status = 200) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const body = bodies[url];
    if (body === undefined) {
      return new Response("not found", { status: 404, statusText: "Not Found" });
    }
    return new Response(body, { status });
  });
}

const PAGE_HTML = `<!doctype html><html><head>
<script src="/_next/static/chunks/1255-5c52f9904c02958a.js" async></script>
<script src="/_next/static/chunks/app/layout-ad1ed2d0fe7e8854.js" async></script>
<link rel="stylesheet" href="/_next/static/css/app.css" />
<script src="/_next/static/chunks/app/layout-ad1ed2d0fe7e8854.js"></script>
</head><body></body></html>`;

describe("KID-2538 Chatwoot bundle smoke helpers", () => {
  it("finds only the layout chunk paths and de-duplicates them", () => {
    expect(extractLayoutChunkPaths(PAGE_HTML)).toEqual([
      "/_next/static/chunks/app/layout-ad1ed2d0fe7e8854.js",
    ]);
  });

  it("collects every Next JS chunk referenced by the page", () => {
    expect(extractScriptChunkPaths(PAGE_HTML)).toEqual([
      "/_next/static/chunks/1255-5c52f9904c02958a.js",
      "/_next/static/chunks/app/layout-ad1ed2d0fe7e8854.js",
    ]);
  });
});

describe("KID-2538 Chatwoot bundle smoke verification", () => {
  it("passes when the layout chunk inlines both build values", async () => {
    const fetchImpl = mockFetch({
      [PAGE_URL]: PAGE_HTML,
      "https://staging.kiddyapp.net/_next/static/chunks/app/layout-ad1ed2d0fe7e8854.js": `var s="${BASE_URL}",d="${TOKEN}";`,
    });
    const result = await verifyChatwootBundle({
      url: PAGE_URL,
      baseUrl: BASE_URL,
      token: TOKEN,
      fetchImpl,
    });
    expect(result.foundIn).toEqual(["/_next/static/chunks/app/layout-ad1ed2d0fe7e8854.js"]);
    expect(result.tokenChecked).toBe(true);
  });

  it("fails when the deployed bundle does not contain the base URL", async () => {
    const fetchImpl = mockFetch({
      [PAGE_URL]: PAGE_HTML,
      "https://staging.kiddyapp.net/_next/static/chunks/app/layout-ad1ed2d0fe7e8854.js":
        'var s="",d="";',
      "https://staging.kiddyapp.net/_next/static/chunks/1255-5c52f9904c02958a.js": "var x=1;",
    });
    await expect(
      verifyChatwootBundle({ url: PAGE_URL, baseUrl: BASE_URL, token: TOKEN, fetchImpl }),
    ).rejects.toThrow(/KID-2538 smoke: .*does not contain the Chatwoot base URL/);
  });

  it("falls back to a sibling chunk when the widget is code-split", async () => {
    const fetchImpl = mockFetch({
      [PAGE_URL]: PAGE_HTML,
      "https://staging.kiddyapp.net/_next/static/chunks/app/layout-ad1ed2d0fe7e8854.js": "var x=1;",
      "https://staging.kiddyapp.net/_next/static/chunks/1255-5c52f9904c02958a.js": `var s="${BASE_URL}",d="${TOKEN}";`,
    });
    const log = vi.fn();
    const result = await verifyChatwootBundle({
      url: PAGE_URL,
      baseUrl: BASE_URL,
      token: TOKEN,
      fetchImpl,
      log,
    });
    expect(result.foundIn).toEqual(["/_next/static/chunks/1255-5c52f9904c02958a.js"]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("non-layout chunk"));
  });

  it("fails when the base URL ships without the website token", async () => {
    const fetchImpl = mockFetch({
      [PAGE_URL]: PAGE_HTML,
      "https://staging.kiddyapp.net/_next/static/chunks/app/layout-ad1ed2d0fe7e8854.js":
        `var s="${BASE_URL}",d="";`,
    });
    await expect(
      verifyChatwootBundle({ url: PAGE_URL, baseUrl: BASE_URL, token: TOKEN, fetchImpl }),
    ).rejects.toThrow(/contains the Chatwoot base URL but not the website token/);
  });

  it("never includes the website token in the failure message", async () => {
    const fetchImpl = mockFetch({
      [PAGE_URL]: PAGE_HTML,
      "https://staging.kiddyapp.net/_next/static/chunks/app/layout-ad1ed2d0fe7e8854.js":
        `var s="${BASE_URL}",d="";`,
    });
    let message = "";
    try {
      await verifyChatwootBundle({ url: PAGE_URL, baseUrl: BASE_URL, token: TOKEN, fetchImpl });
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).not.toContain(TOKEN);
  });

  it("fails fast when the deployed page is not healthy", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response("unavailable", { status: 503, statusText: "Service Unavailable" }),
    );
    await expect(
      verifyChatwootBundle({ url: PAGE_URL, baseUrl: BASE_URL, fetchImpl }),
    ).rejects.toThrow(/answered HTTP 503/);
  });

  it("defaults the expected base URL to the shared Chatwoot origin", () => {
    expect(DEFAULT_CHATWOOT_BASE_URL).toBe(BASE_URL);
  });
});
