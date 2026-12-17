// KID-2589: "View responses" / "View submissions" now expand inline (pure
// client state) instead of navigating. Deep links (?view=<id>) still start
// with the panel expanded, and KID-2588's #responses-panel anchor with a
// scroll margin stays on the panel as the deep-link fallback.

process.env.TZ = "UTC";

import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const mockState = vi.hoisted(() => ({ cookies: {} as Record<string, string> }));

vi.mock("next/headers", () => ({
  headers: () => {
    const entries: Record<string, string> = { host: "localhost" };
    const cookie = Object.entries(mockState.cookies)
      .map(([name, value]) => `${name}=${value}`)
      .join("; ");
    if (cookie) entries.cookie = cookie;
    return new Headers(entries);
  },
  cookies: () => ({
    get: (name: string) =>
      mockState.cookies[name] !== undefined ? { name, value: mockState.cookies[name] } : undefined,
    set: () => undefined,
  }),
}));

vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    const err = new Error(`NEXT_REDIRECT: ${url}`) as Error & { digest?: string };
    err.digest = `NEXT_REDIRECT;replace;${url};`;
    throw err;
  },
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));

vi.mock("@/lib/store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/store")>();
  return {
    ...actual,
    listForms: vi.fn((...args: unknown[]) =>
      actual.listForms(...(args as [string, string?]))
    ),
    formResponses: vi.fn((...args: unknown[]) =>
      actual.formResponses(...(args as [string]))
    ),
    formResponseStatusCounts: vi.fn((...args: unknown[]) =>
      actual.formResponseStatusCounts(...(args as [string]))
    ),
  };
});

import { createSessionToken } from "@/lib/auth";
import { queryGet } from "@/lib/db";
import * as store from "@/lib/store";
import PortalSurveysPage from "@/app/portal/surveys/page";
import PortalFormsPage from "@/app/portal/forms/page";
import { seedFixture } from "../helpers";

let ownerId: string;

function signInOwner(): void {
  mockState.cookies.kiddy_sess = createSessionToken({
    accountId: ownerId,
    role: "owner",
    email: "trois4ever+admin@gmail.com",
    emailConfirmed: true,
  } as never);
}

beforeEach(async () => {
  mockState.cookies = {};
  await seedFixture();
  ownerId = String((await queryGet("SELECT id FROM account WHERE role = 'owner' LIMIT 1"))!.id);
  signInOwner();
});

const surveyRow = {
  id: 2588123,
  title: "Uniform survey",
  description: "",
  kind: "survey",
  fields_json: "[]",
  response_count: 0,
  share_token: "share-token-c",
};

describe("KID-2588/KID-2589: inline responses panel anchor and view links", () => {
  it("renders View responses as an inline toggle button (no navigation) on /portal/surveys", async () => {
    vi.mocked(store.listForms).mockResolvedValueOnce([surveyRow]);
    const html = renderToStaticMarkup(
      await PortalSurveysPage({ searchParams: Promise.resolve({}) })
    );
    expect(html).toContain("View responses");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('href="/portal/surveys?view=2588123');
    expect(html).not.toContain('id="responses-panel"');
  });

  it("renders the anchored responses panel with scroll margin and a Clear button", async () => {
    vi.mocked(store.listForms).mockResolvedValueOnce([surveyRow]);
    vi.mocked(store.formResponses).mockResolvedValueOnce([]);
    const html = renderToStaticMarkup(
      await PortalSurveysPage({ searchParams: Promise.resolve({ view: "2588123" }) })
    );
    expect(html).toContain('id="responses-panel"');
    expect(html).toContain("scroll-margin-top:16px");
    expect(html).toContain("Responses to “Uniform survey”");
    expect(html).toContain(">Clear</button>");
    expect(html).toContain("No responses yet.");
  });

  it("renders View submissions as an inline toggle button (no navigation) on /portal/forms", async () => {
    vi.mocked(store.listForms).mockResolvedValueOnce([
      { ...surveyRow, id: 2588999, kind: "form", title: "Uniform form", share_token: "share-token-f" },
    ]);
    const html = renderToStaticMarkup(
      await PortalFormsPage({ searchParams: Promise.resolve({}) })
    );
    expect(html).toContain("View submissions");
    expect(html).not.toContain('href="/portal/forms?view=2588999');
  });

  it("renders the anchored submissions funnel inline with scroll margin", async () => {
    vi.mocked(store.listForms).mockResolvedValueOnce([
      { ...surveyRow, id: 2588999, kind: "form", title: "Uniform form", share_token: "share-token-f" },
    ]);
    vi.mocked(store.formResponses).mockResolvedValueOnce([]);
    vi.mocked(store.formResponseStatusCounts).mockResolvedValueOnce({});
    const html = renderToStaticMarkup(
      await PortalFormsPage({ searchParams: Promise.resolve({ view: "2588999" }) })
    );
    expect(html).toContain('id="responses-panel"');
    expect(html).toContain("scroll-margin-top:16px");
    expect(html).toContain("Form funnel — Uniform form");
    expect(html).toContain("No submissions yet.");
    expect(html).not.toContain('href="/portal/forms?view=2588999');
  });
});
