#!/usr/bin/env node
// KID-2538: post-deploy smoke check for the Chatwoot support widget.
//
// NEXT_PUBLIC_* values are inlined into the client bundle at build time. The
// build guard in next.config.mjs catches a missing build env, but it cannot
// catch a deploy that ships the wrong artifact (stale bundle, wrong branch,
// wrangler-only config). This script fetches the deployed layout chunk and
// fails unless the Chatwoot base URL was actually inlined.
//
// Usage:
//   node scripts/verify-chatwoot-bundle.mjs https://staging.kiddyapp.net
//   node scripts/verify-chatwoot-bundle.mjs https://staging.kiddyapp.net \
//     --base-url https://chatwoot.kiddyapp.net
//
// The website token is checked too when NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN is
// present in the shell, but the value is never printed, logged, or written.

export const DEFAULT_CHATWOOT_BASE_URL = "https://chatwoot.kiddyapp.net";
export const DEFAULT_TOKEN_ENV = "NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN";

const LAYOUT_CHUNK_RE = /\/_next\/static\/chunks\/app\/layout-[A-Za-z0-9_-]+\.js/g;
const SCRIPT_CHUNK_RE = /\/_next\/static\/chunks\/[^"'\\\s)]+\.js/g;

/** Every layout client chunk referenced by the HTML, stable order, no dupes. */
export function extractLayoutChunkPaths(html) {
  return [...new Set(html.match(LAYOUT_CHUNK_RE) ?? [])];
}

/** Every Next static chunk referenced by the HTML, stable order, no dupes. */
export function extractScriptChunkPaths(html) {
  return [...new Set(html.match(SCRIPT_CHUNK_RE) ?? [])];
}

export function toAbsoluteUrl(pageUrl, chunkPath) {
  return new URL(chunkPath, pageUrl).toString();
}

/**
 * Fetch a deployed page and prove the Chatwoot build values reached the client
 * bundle. Throws with an actionable message on any failure.
 *
 * @param {{
 *   url: string,
 *   baseUrl?: string,
 *   token?: string,
 *   fetchImpl?: typeof fetch,
 *   log?: (line: string) => void,
 * }} options
 */
export async function verifyChatwootBundle({
  url,
  baseUrl = DEFAULT_CHATWOOT_BASE_URL,
  token = "",
  fetchImpl = fetch,
  log = () => {},
}) {
  if (!url) throw new Error("KID-2538 smoke: a deployed URL is required.");
  if (!baseUrl) throw new Error("KID-2538 smoke: an expected Chatwoot base URL is required.");

  const pageResponse = await fetchImpl(url, { redirect: "follow" });
  if (!pageResponse.ok) {
    throw new Error(
      `KID-2538 smoke: ${url} answered HTTP ${pageResponse.status} ${pageResponse.statusText}. ` +
        "Deploy health must be green before the widget can be verified.",
    );
  }
  const html = await pageResponse.text();

  const layoutPaths = extractLayoutChunkPaths(html);
  const scriptPaths = extractScriptChunkPaths(html);
  if (layoutPaths.length === 0) {
    throw new Error(
      `KID-2538 smoke: no /_next/static/chunks/app/layout-*.js reference was found on ${url}. ` +
        "The page may not be the Next.js app build; check the deployment before signing off.",
    );
  }

  const layoutChunks = await Promise.all(
    layoutPaths.map(async (chunkPath) => {
      const chunkUrl = toAbsoluteUrl(url, chunkPath);
      const response = await fetchImpl(chunkUrl, { redirect: "follow" });
      if (!response.ok) {
        throw new Error(
          `KID-2538 smoke: layout chunk ${chunkPath} answered HTTP ${response.status}.`,
        );
      }
      return { chunkPath, body: await response.text() };
    }),
  );

  let allChunks = layoutChunks;

  if (!layoutChunks.some((chunk) => chunk.body.includes(baseUrl))) {
    // Fallback: newer Next builds may place the client component in a sibling
    // chunk loaded from the same page. Scan every referenced chunk before
    // failing, so the check catches a missing value without false alarms.
    const otherPaths = scriptPaths.filter((p) => !layoutPaths.includes(p));
    const otherChunks = await Promise.all(
      otherPaths.map(async (chunkPath) => {
        const chunkUrl = toAbsoluteUrl(url, chunkPath);
        const response = await fetchImpl(chunkUrl, { redirect: "follow" });
        if (!response.ok) return { chunkPath, body: "" };
        return { chunkPath, body: await response.text() };
      }),
    );
    allChunks = [...layoutChunks, ...otherChunks];
    const foundOutsideLayout = otherChunks.filter((chunk) => chunk.body.includes(baseUrl));
    if (foundOutsideLayout.length > 0) {
      log(
        `KID-2538 smoke: base URL found in a non-layout chunk ` +
          `(${foundOutsideLayout.map((chunk) => chunk.chunkPath).join(", ")}); ` +
          "the widget still ships, but review the chunking change.",
      );
    }
  }

  const checkedPaths = allChunks.map((chunk) => chunk.chunkPath);
  const foundIn = allChunks
    .filter((chunk) => chunk.body.includes(baseUrl))
    .map((chunk) => chunk.chunkPath);

  if (foundIn.length === 0) {
    throw new Error(
      `KID-2538 smoke: the deployed bundle at ${url} does not contain the Chatwoot ` +
        `base URL ${baseUrl}. Checked ${checkedPaths.length} chunk(s): ` +
        `${checkedPaths.join(", ")}. The build was cut without ` +
        "NEXT_PUBLIC_CHATWOOT_BASE_URL + NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN, so the " +
        "support widget is silently off. Rebuild and redeploy with both values exported.",
    );
  }

  if (token && !allChunks.some((chunk) => chunk.body.includes(token))) {
    throw new Error(
      `KID-2538 smoke: the deployed bundle at ${url} contains the Chatwoot base URL ` +
        "but not the website token. The widget would render nothing. Rebuild with " +
        "NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN exported from the secret binding.",
    );
  }

  return { url, baseUrl, checkedPaths, foundIn, tokenChecked: Boolean(token) };
}

function parseArgs(argv) {
  const options = {
    url: "",
    baseUrl: process.env.NEXT_PUBLIC_CHATWOOT_BASE_URL?.trim() || DEFAULT_CHATWOOT_BASE_URL,
    token: (process.env[DEFAULT_TOKEN_ENV] ?? "").trim(),
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--base-url") {
      options.baseUrl = (argv[i + 1] ?? "").trim();
      i += 1;
    } else if (arg === "--no-token") {
      options.token = "";
    } else if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (!options.url) {
      options.url = arg;
    } else {
      throw new Error(`KID-2538 smoke: unknown argument ${arg}.`);
    }
  }
  return options;
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
  if (options.help) {
    console.log(
      "Usage: node scripts/verify-chatwoot-bundle.mjs <deployed-url> " +
        "[--base-url <origin>] [--no-token]\n" +
        "Fails unless the deployed layout chunk inlines the Chatwoot base URL.\n" +
        "The website token is checked when NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN is set.",
    );
    return;
  }
  if (!options.url) {
    console.error(
      "KID-2538 smoke: pass the deployed URL, e.g. " +
        "node scripts/verify-chatwoot-bundle.mjs https://staging.kiddyapp.net",
    );
    process.exit(1);
  }

  try {
    const result = await verifyChatwootBundle({
      ...options,
      log: (line) => console.log(line),
    });
    console.log(
      `KID-2538 smoke: OK — ${result.baseUrl} is inlined in the deployed bundle ` +
        `(${result.foundIn.join(", ")}; token ${result.tokenChecked ? "checked" : "not checked"}).`,
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
