// KID-2587: "View responses" / "View submissions" must match a string
// searchParams id against a possibly numeric Postgres row id. The pages used
// strict `f.id === viewId`, so the responses panel/funnel never rendered.
// These tests render the real pages with numeric ids from a mocked store to
// pin the string-vs-numeric comparison.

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

const responseRow = {
  id: "resp-row-1",
  form_id: 2587123,
  answers_json: JSON.stringify({ q1: "Size M" }),
  respondent_name: "Parent One",
  first_name: "Mariam",
  last_name: "Youssef",
  created_at: "2026-12-17T00:00:00Z",
  status: "new",
};

describe("KID-2587 Bug 2: view responses renders with string-vs-numeric id", () => {
  it("renders the responses panel on /portal/surveys when the survey id is numeric", async () => {
    vi.mocked(store.listForms).mockResolvedValueOnce([
      {
        id: 2587123,
        title: "Uniform survey",
        description: "",
        kind: "survey",
        fields_json: "[]",
        response_count: 1,
      },
    ]);
    vi.mocked(store.formResponses).mockResolvedValueOnce([responseRow]);

    const html = renderToStaticMarkup(
      await PortalSurveysPage({ searchParams: Promise.resolve({ view: "2587123" }) })
    );
    expect(html).toContain("Uniform survey");
    expect(html).toContain('href="/portal/surveys?view=2587123#responses-panel"');
    expect(html).toContain('id="responses-panel"');
    expect(html).toContain("Responses to");
    expect(html).toContain("q1: Size M");
    expect(html).toContain("Parent One");
  });

  it("renders the submissions funnel on /portal/forms when the form id is numeric", async () => {
    vi.mocked(store.listForms).mockResolvedValueOnce([
      {
        id: 2587999,
        title: "Uniform form",
        description: "",
        kind: "form",
        fields_json: "[]",
        response_count: 1,
        share_token: "share-token-1",
      },
    ]);
    vi.mocked(store.formResponses).mockResolvedValueOnce([{ ...responseRow, id: "resp-row-2" }]);
    vi.mocked(store.formResponseStatusCounts).mockResolvedValueOnce({ new: 1 });

    const html = renderToStaticMarkup(
      await PortalFormsPage({ searchParams: Promise.resolve({ view: "2587999" }) })
    );
    expect(html).toContain("Form funnel");
    expect(html).toContain('id="responses-panel"');
    expect(html).toContain("Uniform form");
    expect(html).toContain("q1: Size M");
    expect(html).toContain("Parent One");
  });
});
