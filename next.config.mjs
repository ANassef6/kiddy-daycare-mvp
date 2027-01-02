/** @type {import('next').NextConfig} */
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// KID-2463: private media is read and written directly against Cloudflare R2
// with short-lived presigned URLs. The account id is stable, so the origin is a
// named constant: the R2 secrets are runtime-only and are not available to the
// build-time CSP. The bucket lives in the path, not in the host.
const R2_MEDIA_ORIGIN =
  "https://85c675833ff17bc65e8b5b5ae43455cd.r2.cloudflarestorage.com";

// ---------------------------------------------------------------------------
// KID-1178/F-03: baseline security headers + a tailored Content Security Policy.
//
// Rollout state is environment-driven so CSP can ship report-only first and be
// switched to enforcement per deployment without a code change:
//   KIDDY_CSP_MODE=report-only (default) -> CSP delivered as
//       Content-Security-Policy-Report-Only; violations report to /api/csp-report.
//   KIDDY_CSP_MODE=enforce              -> CSP delivered as
//       Content-Security-Policy (real enforcement).
//
// The policy is tailored to what this app actually loads:
//   script-src: 'self' and the Chatwoot widget host (Script src), plus
//     'unsafe-inline' — Next.js App Router inline bootstrap scripts are
//     app-controlled, and tightening them to nonces is a follow-up step the
//     report-only phase is meant to unlock safely with real violation data.
//   style-src: 'self' 'unsafe-inline' — the root layout injects the per-tenant
//     theme tokens inline (brand colors/font vary per host, so a static hash
//     cannot cover them), and Next/React inline styles.
//   connect-src: same-origin, the Supabase project (REST + realtime WSS +
//     storage), Chatwoot (HTTP + WSS, the live-chat socket), FCM (VAPID web
//     push service endpoint), and Cloudflare R2 (presigned direct uploads).
//   img-src: same-origin, data:/blob:, Supabase storage (branding assets), the
//     Chatwoot host (avatars), and Cloudflare R2 (presigned media reads).
//   frame-ancestors 'self' + X-Frame-Options SAMEORIGIN — clickjacking.
//   object-src 'none'; base-uri 'self'; form-action 'self'.
//   worker-src 'self' blob: — the push service worker (/sw.js) plus blob
//     registrants.
// The list of third-party origins is derieved from env at build time, same as
// the app code that consumes them (NEXT_PUBLIC_* are build-time inlined too),
// so preview/production builds never ship a policy for a project they don't
// reference. HSTS is intentionally NOT set here: the hosting layer already
// serves it for the apex + tenant hosts, and duplicating it risks conflicting
// max-ages. Keeping it is a deployment invariant, not an app header.
function chatwootOrigin() {
  const raw = process.env.NEXT_PUBLIC_CHATWOOT_BASE_URL;
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.origin;
  } catch {
    return null;
  }
}

// KID-2538: NEXT_PUBLIC_* values are inlined into the client bundle at build
// time; Worker secrets are NOT visible to the browser. A production build that
// carries neither Chatwoot value silently ships the widget off, and one that
// carries only half of the pair ships a permanently disabled widget
// (components/ChatwootWidget.tsx renders nothing when either is empty). Both
// are exactly how production and staging lost the launcher (KID-429,
// KID-2465, KID-2538), so a production build now fails unless the pair is set
// or the deployment explicitly opts out with KIDDY_CHATWOOT_OFF=1.
//
// Staging/production cuts must export both values before `next build`; local
// and preview builds keep the supported off state by setting the opt-out.
export const CHATWOOT_OFF_ENV = "KIDDY_CHATWOOT_OFF";

export function assertChatwootBuildEnv(
  /** @type {Record<string, string | undefined>} */
  env = process.env,
) {
  const baseUrl = (env.NEXT_PUBLIC_CHATWOOT_BASE_URL ?? "").trim();
  const websiteToken = (env.NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN ?? "").trim();
  const optedOut = (env[CHATWOOT_OFF_ENV] ?? "").trim() === "1";
  const isProduction = (env.NODE_ENV ?? "").toLowerCase() === "production";

  const fail = (message) => {
    if (isProduction) throw new Error(message);
    // Development/test shells may intentionally run widget-off while working
    // on other surfaces; keep them running, but say it loudly.
    console.warn(`${message} (not a production build)`);
  };

  if (optedOut) {
    if (baseUrl || websiteToken) {
      fail(
        `KID-2538: ${CHATWOOT_OFF_ENV}=1 is set but Chatwoot build values are ` +
          "also set. Remove the values or remove the opt-out; a build must not " +
          "carry both an explicit off switch and widget configuration.",
      );
    }
    return;
  }

  if (Boolean(baseUrl) !== Boolean(websiteToken)) {
    const missing = baseUrl
      ? "NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN"
      : "NEXT_PUBLIC_CHATWOOT_BASE_URL";
    fail(
      `KID-2538: ${missing} is empty while the other Chatwoot build value is ` +
        "set. NEXT_PUBLIC_* values are inlined at build time, so this build " +
        "would ship a disabled support widget. Set both or unset both.",
    );
    return;
  }

  if (!baseUrl && !websiteToken) {
    // Development/test builds default to widget-off silently; only a
    // production build must say "on" or opt out explicitly.
    if (!isProduction) return;
    fail(
      "KID-2538: the production Chatwoot build is missing both " +
        "NEXT_PUBLIC_CHATWOOT_BASE_URL and NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN, " +
        "so the deployed widget would silently render nothing. Export both " +
        `before the build, or set ${CHATWOOT_OFF_ENV}=1 to intentionally ship ` +
        "the widget off.",
    );
  }
}

function supabaseOrigin() {
  const raw = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.origin;
  } catch {
    return null;
  }
}

export function contentSecurityPolicy() {
  // Built from named directives — no positional bookkeeping.
  const csp = new Map([
    ["default-src", ["'self'"]],
    ["script-src", ["'self'", "'unsafe-inline'"]],
    ["style-src", ["'self'", "'unsafe-inline'"]],
    ["img-src", ["'self'", "data:", "blob:"]],
    // KID-2487: tagged post videos render in the child media section.
    ["media-src", ["'self'", "data:", "blob:"]],
    ["font-src", ["'self'", "data:"]],
    ["connect-src", ["'self'"]],
    ["frame-src", ["'self'"]],
    ["frame-ancestors", ["'self'"]],
    ["object-src", ["'none'"]],
    ["base-uri", ["'self'"]],
    ["form-action", ["'self'"]],
    ["worker-src", ["'self'", "blob:"]],
    // Violation reporting for the report-only phase (and useful afterwards).
    ["report-uri", ["/api/csp-report"]],
  ]);

  // KID-2536: Supabase storage is read by the browser for branding images,
  // child/staff photos, message attachments and newsfeed media. The exact
  // project origin is only known at build time when NEXT_PUBLIC_SUPABASE_URL
  // is inlined, but the Workers deployment carries the Supabase URL as a
  // runtime secret only. The wildcard pair is therefore unconditional so the
  // build-time policy still covers signed storage URLs; the violation scan
  // found these blocked on every production and staging surface.
  const supabase = supabaseOrigin();
  csp.get("img-src").push("https://*.supabase.co", "https://*.supabase.in");
  csp.get("media-src").push("https://*.supabase.co", "https://*.supabase.in");
  csp
    .get("connect-src")
    .push(
      "https://*.supabase.co",
      "wss://*.supabase.co",
      "https://*.supabase.in",
      "wss://*.supabase.in",
    );
  if (supabase) {
    csp.get("img-src").push(supabase);
    csp.get("media-src").push(supabase);
    csp.get("connect-src").push(supabase, `wss://${hostOf(supabase)}`);
  }

  // KID-2536: Cloudflare Web Analytics is injected at the zone edge (observed
  // as script-src-elem violations on every page in the violation scan). The
  // beacon script is served by static.cloudflareinsights.com and posts its RUM
  // payload to cloudflareinsights.com.
  csp.get("script-src").push("https://static.cloudflareinsights.com");
  csp.get("connect-src").push("https://cloudflareinsights.com");

  const chatwoot = chatwootOrigin();
  if (chatwoot) {
    csp.get("script-src").push(chatwoot);
    csp.get("img-src").push(chatwoot);
    csp.get("connect-src").push(chatwoot, `wss://${hostOf(chatwoot)}`); // live-chat socket
    csp.get("frame-src").push(chatwoot); // the widget runs in an iframe on its host
  }

  // Web push: the browser reaches the vendor's push service for VAPID
  // subscriptions; most of that is browser-internal, but FCM fetches from
  // service workers stay covered by connect-src.
  csp.get("connect-src").push("https://fcm.googleapis.com");

  // KID-2463: signed media reads (img) and presigned direct uploads
  // (fetch/XHR) target the R2 S3 endpoint directly, not the app origin.
  csp.get("img-src").push(R2_MEDIA_ORIGIN);
  csp.get("media-src").push(R2_MEDIA_ORIGIN);
  csp.get("connect-src").push(R2_MEDIA_ORIGIN);

  if (process.env.NODE_ENV !== "production") {
    // Dev/HMR: Next dev overlays need eval.
    csp.get("script-src").push("'unsafe-eval'");
  }

  return [...csp.entries()].map(([dir, vals]) => [dir, vals.join(" ")].join(" ")).join("; ");
}

function hostOf(origin) {
  return origin.replace(/^https?:\/\//, "").replace(/\/$/, "");
}

export function securityHeaders(mode) {
  const headers = [
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    {
      key: "Permissions-Policy",
      value:
        "camera=(), microphone=(), geolocation=(self), payment=(), usb=(), interest-cohort=()",
    },
    { key: "X-Frame-Options", value: "SAMEORIGIN" },
  ];
  const csp = contentSecurityPolicy();
  headers.push({
    key: mode === "enforce" ? "Content-Security-Policy" : "Content-Security-Policy-Report-Only",
    value: csp,
  });
  return headers;
}

// Runs on every config load (next build, dev, tests). Clean envs pass; a
// production build without the Chatwoot pair aborts before a bundle can be
// produced unless KIDDY_CHATWOOT_OFF=1 explicitly opts out, while
// development/test only warns.
assertChatwootBuildEnv();

const nextConfig = {
  experimental: {
    // KID-2450: media uploads ride server actions. The framework default is
    // 1 MB; the client caps every file at 4 MB (Vercel's own request-body
    // ceiling is 4.5 MB), so 5 MB gives multipart overhead room without
    // inviting requests the platform would reject.
    serverActions: { bodySizeLimit: "6mb" },
  },
  async rewrites() {
    return [
      {
        // KID-443 (defect 2): Digital Asset Links for the per-tenant TWA apps,
        // served as code through app/api/assetlinks + lib/twa.ts (the same
        // per-origin tenancy rule as the tenant surfaces) instead of a static
        // file each deployment can forget.
        source: "/.well-known/assetlinks.json",
        destination: "/api/assetlinks",
      },
      {
        // KID-2641 (P3): Apple App Site Association for Universal Links of the
        // Sunshine iOS app, served as code through
        // app/api/apple-app-site-association + lib/ios-app.ts. Apple fetches
        // this exact extension-less path.
        source: "/.well-known/apple-app-site-association",
        destination: "/api/apple-app-site-association",
      },
    ];
  },
  async headers() {
    const mode =
      (process.env.KIDDY_CSP_MODE ?? "").trim().toLowerCase() === "enforce"
        ? "enforce"
        : "report-only";
    return [
      {
        source: "/:path*",
        headers: securityHeaders(mode),
      },
    ];
  },
  serverExternalPackages: ["better-sqlite3", "pg", "@supabase/supabase-js"],
  webpack: (config) => {
    // Ensure the `@/` alias resolves in every compilation context (server + client).
    config.resolve.alias = {
      ...config.resolve.alias,
      "@": __dirname,
    };
    return config;
  },
};

export default nextConfig;
