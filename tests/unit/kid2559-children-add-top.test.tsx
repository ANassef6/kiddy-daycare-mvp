// KID-2559: the children list no longer carries the redundant standalone
// "Create a parent login" form (admins create logins inside Add a child), and
// the Add-child card is the first block under the page title. The retired
// KID-2557 ?prefillEmail tests are replaced here, and the child-profile
// parent-login outcome banner is pinned as unchanged.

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
let childId: string;

function armSession(): void {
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
}

async function renderChildren(searchParams: Record<string, string> = {}): Promise<string> {
  armSession();
  const page = await import("@/app/portal/children/page");
  return renderToStaticMarkup(
    await page.default({ searchParams: Promise.resolve(searchParams) })
  );
}

async function renderChildProfile(searchParams: Record<string, string> = {}): Promise<string> {
  armSession();
  const page = await import("@/app/portal/children/[id]/page");
  return renderToStaticMarkup(
    await page.default({
      params: Promise.resolve({ id: childId }),
      searchParams: Promise.resolve(searchParams),
    })
  );
}

beforeEach(async () => {
  mockState.cookie = "";
  mockState.host = "";
  mockState.cookies = {};
  await seedFixture();
  ownerId = String((await queryGet("SELECT id FROM account WHERE role = 'owner' LIMIT 1"))!.id);
  childId = String((await queryGet("SELECT id FROM child LIMIT 1"))!.id);
});

describe("KID-2559 children list content", () => {
  it("does not render the standalone Create-a-parent-login form", async () => {
    const html = await renderChildren();
    expect(html).not.toContain('id="create-parent-login"');
    expect(html).not.toContain("Create a parent login</h2>");
    expect(html).not.toContain('name="childId"');
    // The duplicate manual invite form stays gone (KID-2557).
    expect(html).not.toContain('id="invite-parent"');
    expect(html).not.toContain('name="code"');
  });

  it("ignores a retired ?prefillEmail parameter", async () => {
    const html = await renderChildren({ prefillEmail: "a.valid.parent@example.test" });
    expect(html).not.toContain("a.valid.parent@example.test");
  });
});

describe("KID-2559 Add-child card placement", () => {
  it("renders the Add-child card above the search bar, status chips, and grid", async () => {
    const html = await renderChildren();
    const addChild = html.indexOf('name="firstName"');
    const search = html.indexOf('id="child-search"');
    const grid = html.indexOf('class="grid mt-4"');
    expect(addChild).toBeGreaterThan(-1);
    expect(search).toBeGreaterThan(-1);
    expect(grid).toBeGreaterThan(-1);
    expect(addChild).toBeLessThan(search);
    expect(addChild).toBeLessThan(grid);
  });

  it("keeps the embedded parent-login fields on the Add-child card", async () => {
    const html = await renderChildren();
    expect(html).toContain('name="guardianEmail"');
    expect(html).toContain('name="guardianName"');
  });
});

describe("KID-2559 child-profile parent-login banner", () => {
  it("still reports a parent login created by the Add-child flow", async () => {
    const html = await renderChildProfile({
      parent: "created",
      email: "guardian@example.test",
    });
    expect(html).toContain("Parent login created.");
    expect(html).toContain("guardian@example.test");
  });
});
