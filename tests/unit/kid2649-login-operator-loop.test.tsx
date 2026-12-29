// KID-2649: staging /platform <-> /login redirect loop (founder blocked).
//
// Root cause: the resume path on /login (KID-2444) sent ANY valid session to
// homeForRole(role) — for the internal `platform` role that is /platform —
// without re-checking the PLATFORM_ADMIN_EMAIL allowlist that
// app/platform/layout.tsx enforces. A platform session whose email is not on
// the allowlist (staging: PLATFORM_ADMIN_EMAIL missing from the Worker env)
// ping-ponged forever: /platform -> /login -> /platform -> …
//
// Pinned here:
//   - platform session + email NOT on the allowlist -> /login renders the
//     sign-in form with the operator notice, no redirect (loop broken);
//   - platform session + email on the allowlist -> redirect to /platform;
//   - the loop cannot restart from a fresh loginAction either (the operator
//     allowlist is enforced before the session is minted);
//   - the allowlist helper itself falls back to superadmin@kiddy.test when
//     the env is missing.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({
  headers: {} as Record<string, string>,
  redirects: [] as string[],
}));

vi.mock("next/headers", () => ({
  headers: () => ({
    get: (key: string) => h.headers[key.toLowerCase()] ?? null,
  }),
  cookies: () => ({
    get: (name: string) => (h.headers[name] ? { name, value: h.headers[name] } : undefined),
    set: () => undefined,
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    h.redirects.push(url);
    // Same shape Next's real redirect error carries, so the loginAction
    // redirect target can be parsed out of the thrown error.
    const err = new Error(`NEXT_REDIRECT;replace;${url};`) as Error & { digest?: string };
    err.digest = `NEXT_REDIRECT;replace;${url};`;
    throw err;
  },
  useSearchParams: () => ({ get: () => null }),
}));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));

import LoginPage from "@/app/login/page";
import { createAccount, sessionCookieHeader, type Session } from "@/lib/auth";
import { platformAdminEmails } from "@/lib/platform";
import { _resetRateLimitForTests } from "@/lib/rate-limit";
import { seedFixture } from "../helpers";

const OPERATOR_EMAIL = "trois4ever+stagingsuperadmin@gmail.com";

async function signInAsPlatform(email: string): Promise<void> {
  const session: Session = {
    accountId: "platform-account-id",
    role: "platform",
    email,
    emailConfirmed: true,
  };
  const cookie = sessionCookieHeader(session)["Set-Cookie"].split(";")[0];
  h.headers = { cookie };
}

beforeEach(async () => {
  h.headers = { "x-forwarded-for": "203.0.113.77" };
  h.redirects = [];
  delete process.env.PLATFORM_ADMIN_EMAIL;
  delete process.env.SUPERADMIN_EMAIL;
  _resetRateLimitForTests();
  await seedFixture();
});

afterEach(() => {
  delete process.env.PLATFORM_ADMIN_EMAIL;
  delete process.env.SUPERADMIN_EMAIL;
});

describe("KID-2649: /login resume must not bounce a non-allowlisted platform session", () => {
  it("platform session with an email that fails the allowlist renders the login form (no redirect, no loop)", async () => {
    await signInAsPlatform(OPERATOR_EMAIL);
    const html = renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve({}) }));
    expect(h.redirects).toEqual([]);
    expect(html).toContain("Sign in");
    expect(html).toContain("cannot open the platform operator console");
  });

  it("platform session with an allowlisted email still resumes to /platform", async () => {
    process.env.PLATFORM_ADMIN_EMAIL = OPERATOR_EMAIL;
    await signInAsPlatform(OPERATOR_EMAIL);
    await expect(LoginPage({ searchParams: Promise.resolve({}) })).rejects.toThrow("NEXT_REDIRECT");
    expect(h.redirects).toEqual(["/platform"]);
  });

  it("the fallback allowlist is superadmin@kiddy.test when the env never resolves", () => {
    expect(platformAdminEmails()).toEqual(["superadmin@kiddy.test"]);
  });

  it("the real staging operator email is rejected while PLATFORM_ADMIN_EMAIL is missing", () => {
    expect(platformAdminEmails()).not.toContain(OPERATOR_EMAIL);
  });
});

describe("KID-2649: loginAction must not send a non-allowlisted platform account to /platform", () => {
  function form(...pairs: [string, string][]): FormData {
    const fd = new FormData();
    for (const [k, v] of pairs) fd.set(k, v);
    return fd;
  }

  async function redirectTarget(run: () => Promise<unknown>): Promise<string> {
    try {
      await run();
      return "";
    } catch (err) {
      const digest = String((err as { digest?: unknown })?.digest ?? "");
      const message = err instanceof Error ? err.message : "";
      const marker = digest.startsWith("NEXT_REDIRECT") ? digest : message;
      if (marker.startsWith("NEXT_REDIRECT")) return marker.split(";")[2] ?? "";
      throw err;
    }
  }

  it("a fresh sign-in with correct credentials but a non-allowlisted email gets the notice, no redirect", async () => {
    await createAccount({
      email: OPERATOR_EMAIL,
      password: "op-pass-1",
      fullName: "Staging Operator",
      role: "platform",
      emailConfirmed: true,
    });
    const { loginAction } = await import("@/lib/actions");
    const result = (await loginAction(form(["email", OPERATOR_EMAIL], ["password", "op-pass-1"]))) as {
      error?: string;
    };
    expect(result?.error).toContain("cannot open the platform operator console");
  });

  it("a fresh sign-in with an allowlisted email lands on /platform", async () => {
    process.env.PLATFORM_ADMIN_EMAIL = OPERATOR_EMAIL;
    await createAccount({
      email: OPERATOR_EMAIL,
      password: "op-pass-1",
      fullName: "Staging Operator",
      role: "platform",
      emailConfirmed: true,
    });
    const { loginAction } = await import("@/lib/actions");
    expect(await redirectTarget(() => loginAction(form(["email", OPERATOR_EMAIL], ["password", "op-pass-1"])))).toBe(
      "/platform"
    );
  });
});
