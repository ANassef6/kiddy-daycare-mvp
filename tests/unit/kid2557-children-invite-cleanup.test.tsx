// KID-2557: the duplicate "Invite a parent" form is gone from the children
// list; the Family-tab invite remains the only email invite surface. The
// ?prefillEmail flow now lands on the Create-a-parent-login form.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createSessionToken, type Session } from "@/lib/auth";
import { queryGet } from "@/lib/db";
import { seedFixture } from "../helpers";

const mockState = vi.hoisted(() => ({
  cookie: "",
  host: "",
  cookies: {} as Record<string, string>,
}));

vi.mock("next/headers", () => ({
  headers: () => {
    const entries: Record<string, string> = {};
    if (mockState.cookie) entries.cookie = mockState.cookie;
    if (mockState.host) entries.host = mockState.host;
    return new Headers(entries);
  },
  cookies: () => ({
    get: (name: string) =>
      mockState.cookies[name] ? { name, value: mockState.cookies[name] } : undefined,
    set: () => undefined,
  }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  redirect: (url: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), {
      digest: `NEXT_REDIRECT;replace;${url};307;`,
    });
  },
  notFound: () => {
    throw Object.assign(new Error("NEXT_NOT_FOUND"), { digest: "NEXT_NOT_FOUND" });
  },
}));

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

let ownerId: string;

async function renderChildren(searchParams: Record<string, string> = {}): Promise<string> {
  mockState.host = "daycare.test";
  const session: Session = {
    accountId: ownerId,
    role: "owner",
    email: "owner@example.test",
    emailConfirmed: true,
  };
  const token = createSessionToken(session);
  mockState.cookies = { kiddy_sess: token };
  mockState.cookie = `kiddy_sess=${token}`;
  const page = await import("@/app/portal/children/page");
  return renderToStaticMarkup(
    await page.default({ searchParams: Promise.resolve(searchParams) })
  );
}

beforeEach(async () => {
  mockState.cookie = "";
  mockState.host = "";
  mockState.cookies = {};
  await seedFixture();
  ownerId = String((await queryGet("SELECT id FROM account WHERE role = 'owner' LIMIT 1"))!.id);
});

describe("KID-2557 children list invite cleanup", () => {
  it("no longer renders the manual invite-code form", async () => {
    const html = await renderChildren();
    expect(html).not.toContain('id="invite-parent"');
    expect(html).not.toContain('name="code"');
    expect(html).toContain('id="create-parent-login"');
  });

  it("prefills ?prefillEmail on the Create-a-parent-login form", async () => {
    const html = await renderChildren({ prefillEmail: "a.valid.parent@example.test" });
    expect(html).toContain('name="email"');
    expect(html).toContain('value="a.valid.parent@example.test"');
  });

  it("ignores an invalid ?prefillEmail", async () => {
    const html = await renderChildren({ prefillEmail: "not-an-email" });
    expect(html).not.toContain("not-an-email");
  });
});
