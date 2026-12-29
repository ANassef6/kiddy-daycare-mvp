// KID-2589: no-reload interactions.
//   - Survey responses and Smart-form submissions expand inline (client state,
//     no navigation) directly under the clicked card/row; deep links still
//     expand that item and keep the #responses-panel anchor.
//   - Check-in/out called from the client controls returns an inline result
//     instead of redirecting, and the controls publish an in-place update
//     event instead of refreshing the whole route.

process.env.TZ = "UTC";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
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
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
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

vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

vi.mock("@/lib/store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/store")>();
  return {
    ...actual,
    listForms: vi.fn((...args: unknown[]) => actual.listForms(...(args as [string, string?]))),
    formResponses: vi.fn((...args: unknown[]) => actual.formResponses(...(args as [string]))),
    formResponseStatusCounts: vi.fn((...args: unknown[]) =>
      actual.formResponseStatusCounts(...(args as [string]))
    ),
    formResponsesForInstitute: vi.fn((...args: unknown[]) =>
      actual.formResponsesForInstitute(...(args as [string]))
    ),
  };
});

import { createSessionToken } from "@/lib/auth";
import { queryAll, queryGet } from "@/lib/db";
import * as store from "@/lib/store";
import { en } from "@/lib/i18n";
import PortalSurveysPage from "@/app/portal/surveys/page";
import PortalFormsPage from "@/app/portal/forms/page";
import { CheckInStatusBadge, RosterStatusCell } from "@/components/CheckInLiveParts";
import { seedFixture } from "../helpers";

let ownerId: string;
let childId: string;

function signInOwner(): void {
  mockState.cookies.kiddy_sess = createSessionToken({
    accountId: ownerId,
    role: "owner",
    email: "trois4ever+admin@gmail.com",
    emailConfirmed: true,
  } as never);
}

const responseRow = {
  id: "resp-kid2589",
  form_id: 2589124,
  answers_json: JSON.stringify({ q1: "Size M" }),
  respondent_name: "Parent One",
  first_name: "Mariam",
  last_name: "Youssef",
  created_at: "2026-12-17T00:00:00Z",
  status: "new",
};

beforeEach(async () => {
  mockState.cookies = {};
  await seedFixture();
  ownerId = String((await queryGet("SELECT id FROM account WHERE role = 'owner' LIMIT 1"))!.id);
  childId = String((await queryGet("SELECT id FROM child ORDER BY id LIMIT 1"))!.id);
  signInOwner();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("KID-2589 inline survey responses under the clicked card", () => {
  it("keeps no response links, expands the deep-linked survey inline, and places the panel directly under that card", async () => {
    vi.mocked(store.listForms).mockResolvedValueOnce([
      { id: 2589123, title: "First survey", description: "", kind: "survey", fields_json: "[]", response_count: 0 },
      { id: 2589124, title: "Second survey", description: "", kind: "survey", fields_json: "[]", response_count: 1 },
      { id: 2589125, title: "Third survey", description: "", kind: "survey", fields_json: "[]", response_count: 0 },
    ]);
    vi.mocked(store.formResponses).mockResolvedValueOnce([responseRow]);
    const html = renderToStaticMarkup(
      await PortalSurveysPage({ searchParams: Promise.resolve({ view: "2589124" }) })
    );
    expect(html).not.toContain('href="/portal/surveys?view=');
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain("Responses to “Second survey”");
    expect(html).toContain("q1: Size M");
    const first = html.indexOf("First survey");
    const second = html.indexOf("Second survey");
    const panel = html.indexOf('id="responses-panel"');
    const third = html.indexOf("Third survey");
    expect(first).toBeGreaterThan(-1);
    expect(second).toBeGreaterThan(first);
    expect(panel).toBeGreaterThan(second);
    expect(third).toBeGreaterThan(panel);
  });

  it("renders View responses as a client toggle button, not a navigation link", async () => {
    vi.mocked(store.listForms).mockResolvedValueOnce([
      { id: 2589123, title: "Many surveys", description: "", kind: "survey", fields_json: "[]", response_count: 0 },
    ]);
    const html = renderToStaticMarkup(
      await PortalSurveysPage({ searchParams: Promise.resolve({}) })
    );
    expect(html).toMatch(/<button[^>]*aria-expanded="false"[^>]*>View responses<\/button>/);
    expect(html).not.toContain('href="/portal/surveys?view=');
  });
});

describe("KID-2589 inline Smart-form submissions under the clicked row", () => {
  it("expands the deep-linked form's funnel inline directly under its table row", async () => {
    vi.mocked(store.listForms).mockResolvedValueOnce([
      { id: 2589123, title: "First form", description: "", kind: "form", fields_json: "[]", response_count: 0, share_token: "tok-first" },
      { id: 2589124, title: "Second form", description: "", kind: "form", fields_json: "[]", response_count: 1, share_token: "tok-second" },
    ]);
    vi.mocked(store.formResponses).mockResolvedValueOnce([responseRow]);
    vi.mocked(store.formResponseStatusCounts).mockResolvedValueOnce({ new: 1, total: 1 });
    const html = renderToStaticMarkup(
      await PortalFormsPage({ searchParams: Promise.resolve({ view: "2589124" }) })
    );
    expect(html).not.toContain('href="/portal/forms?view=258912');
    expect(html).toContain("Form funnel — Second form");
    expect(html).toContain('id="responses-panel"');
    expect(html).toContain("q1: Size M");
    expect(html).toMatch(/<button[^>]*aria-expanded="true"[^>]*>View submissions<\/button>/);
    const first = html.indexOf("First form");
    const second = html.indexOf("Second form");
    const panel = html.indexOf('id="responses-panel"');
    const endTable = html.indexOf("</tbody>");
    expect(first).toBeGreaterThan(-1);
    expect(second).toBeGreaterThan(first);
    expect(panel).toBeGreaterThan(second);
    expect(endTable).toBeGreaterThan(panel);
  });

  it("renders Inquiries form titles as inline expansion buttons, not funnel links", async () => {
    vi.mocked(store.listForms).mockResolvedValueOnce([
      { id: 2589124, title: "Uniform form", description: "", kind: "form", fields_json: "[]", response_count: 1, share_token: "tok-u" },
    ]);
    vi.mocked(store.formResponsesForInstitute).mockResolvedValueOnce([
      { ...responseRow, form_title: "Uniform form", form_kind: "form" },
    ]);
    const html = renderToStaticMarkup(
      await PortalFormsPage({ searchParams: Promise.resolve({ view: "inquiries" }) })
    );
    expect(html).not.toContain('href="/portal/forms?view=2589124');
    expect(html).toContain("Uniform form");
    expect(html).toMatch(/<button[^>]*aria-expanded="false"[^>]*>Uniform form<\/button>/);
  });

  it("loadFormResponsesAction returns inline serializable submissions and refuses a foreign form id", async () => {
    vi.mocked(store.listForms).mockResolvedValueOnce([
      { id: 2589124, title: "Uniform form", description: "", kind: "form", fields_json: "[]", response_count: 1, share_token: "tok-u" },
    ]);
    vi.mocked(store.formResponses).mockResolvedValueOnce([responseRow]);
    vi.mocked(store.formResponseStatusCounts).mockResolvedValueOnce({ new: 1, total: 1 });
    const { loadFormResponsesAction } = await import("@/lib/actions");
    const loaded = await loadFormResponsesAction("2589124");
    expect("responses" in loaded && loaded.responses).toHaveLength(1);
    if ("responses" in loaded && loaded.responses) {
      expect(loaded.responses[0].id).toBe("resp-kid2589");
      expect(loaded.responses[0].created_at_label).toContain("2026");
    }
    vi.mocked(store.listForms).mockResolvedValueOnce([]);
    expect(await loadFormResponsesAction("999999")).toEqual({ error: "not_found" });
  });
});

describe("KID-2589 in-place check-in/out", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-11T10:00:00.000Z"));
  });

  it("inline check-in returns the updated state without redirecting and writes the row", async () => {
    const { checkInOutAction } = await import("@/lib/actions");
    const fd = new FormData();
    fd.set("childId", childId);
    fd.set("type", "in");
    fd.set("inline", "1");
    const res = (await checkInOutAction(fd)) as {
      ok?: boolean;
      type?: string;
      recordedAt?: string;
      wasUpdate?: boolean;
    };
    expect(res).toMatchObject({
      ok: true,
      type: "in",
      recordedAt: "2026-11-11T10:00:00.000Z",
      wasUpdate: false,
    });
    const row = await queryGet(
      "SELECT type, recorded_at FROM check_in WHERE child_id = ? ORDER BY recorded_at DESC LIMIT 1",
      childId
    );
    expect(String(row!.type)).toBe("in");
    expect(String(row!.recorded_at)).toBe("2026-11-11T10:00:00.000Z");
  });

  it("inline check-out also returns inline state and appends the out event", async () => {
    const { checkInOutAction } = await import("@/lib/actions");
    const checkIn = new FormData();
    checkIn.set("childId", childId);
    checkIn.set("type", "in");
    checkIn.set("inline", "1");
    await checkInOutAction(checkIn);
    vi.setSystemTime(new Date("2026-11-11T15:30:00.000Z"));
    const fd = new FormData();
    fd.set("childId", childId);
    fd.set("type", "out");
    fd.set("inline", "1");
    const res = (await checkInOutAction(fd)) as {
      ok?: boolean;
      type?: string;
      recordedAt?: string;
    };
    expect(res).toMatchObject({ ok: true, type: "out", recordedAt: "2026-11-11T15:30:00.000Z" });
    const rows = await queryAll(
      "SELECT type FROM check_in WHERE child_id = ? ORDER BY recorded_at",
      childId
    );
    expect(rows.map((r) => String(r.type))).toEqual(["in", "out"]);
  });

  it("a refusal keeps the inline error result and writes nothing", async () => {
    vi.setSystemTime(new Date("2026-11-08T10:00:00.000Z")); // Sunday: closed day
    const { checkInOutAction } = await import("@/lib/actions");
    const fd = new FormData();
    fd.set("childId", childId);
    fd.set("type", "in");
    fd.set("inline", "1");
    const res = (await checkInOutAction(fd)) as { error?: string; ok?: boolean };
    expect(res.ok).toBeUndefined();
    expect(res.error).toContain("closed day");
    expect(await queryAll("SELECT id FROM check_in WHERE child_id = ?", childId)).toEqual([]);
  });

  it("client check-in controls request inline mode, emit live updates, and never refresh the route", () => {
    for (const file of ["components/CheckInButton.tsx", "components/AttendanceCheckIn.tsx"]) {
      const src = readFileSync(file, "utf8");
      expect(src).toContain('fd.set("inline", "1")');
      expect(src).toContain("emitCheckInLive");
      expect(src).not.toContain("router.refresh");
      expect(src).not.toContain("revalidatePath");
      expect(src).not.toContain("window.location");
    }
    const live = readFileSync("components/CheckInLiveParts.tsx", "utf8");
    expect(live).toContain("subscribeCheckInLive");
    expect(live).not.toContain("router.refresh");
    const status = renderToStaticMarkup(
      <RosterStatusCell childId="child-1" lastEvent="in" overrideBy={null} dict={en} />
    );
    expect(status).toContain("Checked in");
    const badge = renderToStaticMarkup(
      <CheckInStatusBadge
        childId="child-1"
        checkedIn={false}
        labels={{ checkedIn: "Checked in", notCheckedIn: "Not checked in yet" }}
      />
    );
    expect(badge).toContain("Not checked in yet");
  });
});
