// KID-2599: on /platform daycare rows the primary action is the audited
// "Enter as admin" flow (KID-236). The KID-230 public URL stays as a clearly
// labeled secondary "Public site" link, so the two meanings stay distinct.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const mockState = vi.hoisted(() => ({
  cookie: "" as string,
  cookies: {} as Record<string, string>,
}));
vi.mock("next/headers", () => ({
  headers: () => {
    const entries: Record<string, string> = {};
    if (mockState.cookie) entries.cookie = mockState.cookie;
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
    const err = new Error(`NEXT_REDIRECT: ${url}`) as Error & { digest?: string };
    err.digest = `NEXT_REDIRECT;replace;${url};`;
    throw err;
  },
}));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

import { createSessionToken } from "@/lib/auth";
import { queryGet, queryRun } from "@/lib/db";
import { dictionaries, keysOf } from "@/lib/i18n";
import { seedFixture } from "../helpers";

const APEX = "daycare.test";
const originalApex = process.env.PUBLIC_APEX_DOMAIN;
let sunshineIid: string;
let superadminId: string;
let superadminEmail: string;

function signInAsOperator(): void {
  const token = createSessionToken({
    accountId: superadminId,
    role: "platform",
    email: superadminEmail,
    emailConfirmed: true,
  });
  mockState.cookies = { kiddy_sess: token };
  mockState.cookie = `kiddy_sess=${token}`;
}

async function renderPlatformPage(): Promise<string> {
  const { default: Page } = await import("@/app/platform/page");
  return renderToStaticMarkup(
    (await Page({ searchParams: Promise.resolve({}) })) as never
  );
}

function rowFor(html: string, name: string): string {
  const start = html.indexOf(name);
  expect(start).toBeGreaterThan(-1);
  const trStart = html.lastIndexOf("<tr", start);
  const trEnd = html.indexOf("</tr>", start);
  expect(trStart).toBeGreaterThan(-1);
  expect(trEnd).toBeGreaterThan(start);
  return html.slice(trStart, trEnd + 5);
}

beforeEach(async () => {
  process.env.PUBLIC_APEX_DOMAIN = APEX;
  mockState.cookie = "";
  mockState.cookies = {};
  await seedFixture();
  sunshineIid = String((await queryGet("SELECT id FROM institute LIMIT 1"))!.id);
  await queryRun("UPDATE institute SET subdomain = 'sunshine', active = 1 WHERE id = ?", sunshineIid);
  const op = (await queryGet("SELECT id, email FROM account WHERE email = 'superadmin@kiddy.test'"))!;
  superadminId = String(op.id);
  superadminEmail = String(op.email);
});

afterEach(() => {
  if (originalApex === undefined) delete process.env.PUBLIC_APEX_DOMAIN;
  else process.env.PUBLIC_APEX_DOMAIN = originalApex;
});

describe("KID-2599: primary Enter as admin, secondary Public site", () => {
  it("makes the audited Enter as admin form the row's primary button", async () => {
    signInAsOperator();
    const row = rowFor(await renderPlatformPage(), "Sunshine Daycare");
    expect(row).toContain(
      `<input type="hidden" name="instituteId" value="${sunshineIid}"/><button class="btn btn-primary" type="submit">Enter as admin</button>`
    );
  });

  it("keeps the public URL as a labeled secondary link after the primary action", async () => {
    signInAsOperator();
    const row = rowFor(await renderPlatformPage(), "Sunshine Daycare");
    const enterPos = row.indexOf("Enter as admin");
    const publicPos = row.indexOf("Public site");
    expect(enterPos).toBeGreaterThan(-1);
    expect(publicPos).toBeGreaterThan(enterPos);
    expect(row).toContain(
      `<a href="https://sunshine.${APEX}" target="_blank" rel="noreferrer" class="small" style="display:inline-block;margin-top:6px">Public site ↗</a>`
    );
    expect(row).not.toContain("Open daycare");
    expect(row).not.toMatch(/class="[^"]*btn-primary[^"]*"[^>]*>Public site/);
  });

  it("keeps the no-address hint instead of dead links for unlinkable daycares", async () => {
    signInAsOperator();
    await queryRun("UPDATE institute SET subdomain = '' WHERE id = ?", sunshineIid);
    const row = rowFor(await renderPlatformPage(), "Sunshine Daycare");
    expect(row).not.toContain("Enter as admin");
    expect(row).not.toContain("Public site");
    expect(row).toContain("No web prefix yet");
  });

  it("ships Public site in EN and AR with aligned dictionaries", () => {
    expect(dictionaries.en.platform.publicSite).toBe("Public site");
    expect(dictionaries.ar.platform.publicSite).toBeTruthy();
    expect(dictionaries.ar.platform.publicSite).not.toBe(dictionaries.en.platform.publicSite);
    const enKeys = new Set(keysOf(dictionaries.en));
    const arKeys = new Set(keysOf(dictionaries.ar));
    expect(enKeys.has("platform.publicSite")).toBe(true);
    expect(arKeys.has("platform.publicSite")).toBe(true);
    expect(enKeys.has("platform.enterAsAdmin")).toBe(true);
    expect(arKeys.has("platform.enterAsAdmin")).toBe(true);
    expect([...arKeys].sort()).toEqual([...enKeys].sort());
  });
});
