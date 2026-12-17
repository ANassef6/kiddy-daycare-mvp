// KID-2590: no-reload interactions, round 2.
//   - Newsfeed like returns an inline result (heart, count, likers) instead of
//     redirecting; refusals stay inline.
//   - Newsfeed comment appends the new comment in place; comments-off and
//     visibility refusals stay inline while the server gates are unchanged.
//   - Child status save/delete return inline results for the staff daily page
//     so the log updates without a route reload.
//   - Legacy non-inline form posts keep their redirect for old clients.

process.env.TZ = "UTC";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";

const mockState = vi.hoisted(() => ({
  cookies: {} as Record<string, string>,
  referer: "",
}));

vi.mock("next/headers", () => ({
  headers: () => {
    const entries: Record<string, string> = { host: "localhost" };
    if (mockState.referer) entries.referer = mockState.referer;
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

import { createAccount, createSessionToken } from "@/lib/auth";
import { queryAll, queryGet, queryRun } from "@/lib/db";
import * as store from "@/lib/store";
import { dictionaries, tr } from "@/lib/i18n";
import PortalNewsfeedPage from "@/app/portal/newsfeed/page";
import ChildPage from "@/app/portal/children/[id]/page";
import ParentChildPage from "@/app/child/[id]/page";
import { seedFixture } from "../helpers";

let iid: string;
let roomId: string;
let ownerId: string;
let ownerEmail: string;
let parentId: string;
let parentEmail: string;
let ellaId: string;

function signIn(accountId: string, role: string, email: string): void {
  const token = createSessionToken({
    accountId,
    role,
    email,
    emailConfirmed: true,
  } as never);
  mockState.cookies = { kiddy_sess: token };
}

async function count(table: string, where = "1=1", ...args: unknown[]): Promise<number> {
  const row = await queryGet(`SELECT COUNT(*) c FROM ${table} WHERE ${where}`, ...args);
  return Number(row?.c ?? 0);
}

async function makeStaffAccount(roomIds: string[]): Promise<string> {
  const staff = await store.createStaff({
    instituteId: iid,
    fullName: "KID2590 Teacher",
    role: "teacher",
    roomIds,
  });
  const account = await createAccount({
    email: `kid2590-staff-${Math.random().toString(36).slice(2, 8)}@example.test`,
    password: "kiddy-staff",
    fullName: "KID2590 Teacher",
    role: "staff",
  });
  await queryRun("UPDATE account SET staff_id = ? WHERE id = ?", String(staff.id), String(account.id));
  return String(account.id);
}

beforeEach(async () => {
  mockState.cookies = {};
  mockState.referer = "";
  await seedFixture();
  iid = String((await queryGet("SELECT id FROM institute LIMIT 1"))!.id);
  roomId = String((await queryGet("SELECT id FROM room WHERE name = 'Toddlers'"))!.id);
  const owner = await queryGet("SELECT id, email FROM account WHERE role = 'owner' LIMIT 1");
  const parent = await queryGet("SELECT id, email FROM account WHERE role = 'parent' LIMIT 1");
  ownerId = String(owner!.id);
  ownerEmail = String(owner!.email);
  parentId = String(parent!.id);
  parentEmail = String(parent!.email);
  ellaId = String((await queryGet("SELECT id FROM child WHERE first_name = 'Ella'"))!.id);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("KID-2590 inline newsfeed likes", () => {
  it("returns liked state, count and likers inline and writes the like row", async () => {
    const post = await store.createNewsfeedPost({
      instituteId: iid,
      accountId: ownerId,
      body: "Ella photo",
      tagChildIds: [ellaId],
    });
    signIn(parentId, "parent", parentEmail);
    const { toggleLikeAction } = await import("@/lib/actions");

    const fd = new FormData();
    fd.set("postId", String(post.id));
    fd.set("inline", "1");
    const res = (await toggleLikeAction(fd)) as {
      ok: boolean;
      postId: string;
      liked: boolean;
      like_count: number;
      likers: Array<{ id: string; full_name: string; role: string }>;
    };
    expect(res).toMatchObject({ ok: true, postId: String(post.id), liked: true, like_count: 1 });
    expect(res.likers).toEqual([
      { id: parentId, full_name: expect.any(String), role: "parent" },
    ]);
    expect(await count("newsfeed_like", "post_id = ? AND account_id = ?", String(post.id), parentId)).toBe(1);
    expect(await count("audit_event", "entity_type = 'newsfeed_post' AND entity_id = ? AND action = 'like'", String(post.id))).toBe(1);

    const second = new FormData();
    second.set("postId", String(post.id));
    second.set("inline", "1");
    const undone = (await toggleLikeAction(second)) as {
      ok: boolean;
      liked: boolean;
      like_count: number;
      likers: unknown[];
    };
    expect(undone).toMatchObject({ ok: true, liked: false, like_count: 0, likers: [] });
    expect(await count("newsfeed_like", "post_id = ? AND account_id = ?", String(post.id), parentId)).toBe(0);
  });

  it("returns an inline refusal and writes nothing for an invisible post", async () => {
    const post = await store.createNewsfeedPost({
      instituteId: iid,
      accountId: ownerId,
      body: "Center note",
    });
    signIn(parentId, "parent", parentEmail);
    const { toggleLikeAction } = await import("@/lib/actions");
    const fd = new FormData();
    fd.set("postId", String(post.id));
    fd.set("inline", "1");
    expect(await toggleLikeAction(fd)).toEqual({ ok: false, error: "forbidden" });
    expect(await count("newsfeed_like", "post_id = ?", String(post.id))).toBe(0);
  });
});

describe("KID-2590 inline newsfeed comments", () => {
  it("returns the new comment inline and writes the row", async () => {
    const post = await store.createNewsfeedPost({
      instituteId: iid,
      accountId: ownerId,
      body: "For Ella",
      tagChildIds: [ellaId],
    });
    signIn(parentId, "parent", parentEmail);
    const { commentAction } = await import("@/lib/actions");
    const fd = new FormData();
    fd.set("postId", String(post.id));
    fd.set("body", "Lovely update");
    fd.set("inline", "1");
    const res = (await commentAction(fd)) as {
      ok: boolean;
      postId: string;
      comment: { id: string; full_name: string; body: string };
    };
    expect(res).toMatchObject({
      ok: true,
      postId: String(post.id),
      comment: { body: "Lovely update", full_name: expect.any(String) },
    });
    expect(res.comment.id).toBeTruthy();
    expect(await count("newsfeed_comment", "post_id = ? AND account_id = ?", String(post.id), parentId)).toBe(1);
    expect(await count("audit_event", "entity_type = 'newsfeed_comment' AND entity_id = ?", res.comment.id)).toBe(1);
  });

  it("keeps the comments-off gate server-side and returns it inline", async () => {
    const post = await store.createNewsfeedPost({
      instituteId: iid,
      accountId: ownerId,
      body: "Closed comments",
      tagChildIds: [ellaId],
      allowComments: false,
    });
    signIn(parentId, "parent", parentEmail);
    const { commentAction } = await import("@/lib/actions");
    const fd = new FormData();
    fd.set("postId", String(post.id));
    fd.set("body", "Should not save");
    fd.set("inline", "1");
    expect(await commentAction(fd)).toEqual({ ok: false, error: "closed" });
    expect(await count("newsfeed_comment", "post_id = ?", String(post.id))).toBe(0);
  });

  it("returns a visibility refusal inline without writing or auditing", async () => {
    const post = await store.createNewsfeedPost({
      instituteId: iid,
      accountId: ownerId,
      body: "Center note",
    });
    signIn(parentId, "parent", parentEmail);
    const { commentAction } = await import("@/lib/actions");
    const fd = new FormData();
    fd.set("postId", String(post.id));
    fd.set("body", "Sneaky");
    fd.set("inline", "1");
    expect(await commentAction(fd)).toEqual({ ok: false, error: "forbidden" });
    expect(await count("newsfeed_comment", "post_id = ?", String(post.id))).toBe(0);
    expect(await count("audit_event", "entity_type = 'newsfeed_comment' AND entity_id = ?", String(post.id))).toBe(0);
  });
});

describe("KID-2590 inline child status save/delete", () => {
  let childId: string;

  beforeEach(async () => {
    const child = await store.createChild({
      instituteId: iid,
      firstName: "Nora",
      lastName: "Kid2590",
      roomId,
    });
    childId = String(child.id);
    signIn(ownerId, "owner", ownerEmail);
    await store.registerCheckInOut({ childId, accountId: ownerId, type: "in" });
  });

  function statusForm(fields: Record<string, string>): FormData {
    const fd = new FormData();
    fd.set("childId", childId);
    fd.set("statusDate", new Date().toISOString().slice(0, 10));
    for (const [key, value] of Object.entries(fields)) fd.set(key, value);
    fd.set("inline", "1");
    return fd;
  }

  it("saves a status entry and returns it inline for the daily list", async () => {
    const { saveChildStatusAction } = await import("@/lib/actions");
    const res = (await saveChildStatusAction(statusForm({ kind: "mood", value: "happy" }))) as {
      ok: boolean;
      entry: {
        id: string;
        kind: string;
        value: string;
        recorded_by_name: string | null;
        recorded_at: string;
        canDelete: boolean;
      };
    };
    expect(res).toMatchObject({
      ok: true,
      entry: {
        kind: "mood",
        value: "happy",
        recorded_by_name: expect.any(String),
        canDelete: true,
      },
    });
    expect(res.entry.id).toBeTruthy();
    expect(res.entry.recorded_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(await count("child_status", "id = ? AND child_id = ?", res.entry.id, childId)).toBe(1);
  });

  it("returns guard refusals inline with the same error codes and writes nothing", async () => {
    const { saveChildStatusAction } = await import("@/lib/actions");
    await saveChildStatusAction(statusForm({ kind: "sleep", value: "Fell asleep" }));
    const twice = (await saveChildStatusAction(
      statusForm({ kind: "sleep", value: "Fell asleep" })
    )) as { ok: boolean; error: string };
    expect(twice).toEqual({ ok: false, error: "sleep_state" });
    expect(await count("child_status", "child_id = ?", childId)).toBe(1);

    const duplicate = (await saveChildStatusAction(
      statusForm({ kind: "mood", value: "happy" })
    )) as { ok: boolean; error: string };
    expect(duplicate.ok).toBe(true);
    const repeat = (await saveChildStatusAction(
      statusForm({ kind: "mood", value: "happy" })
    )) as { ok: boolean; error: string };
    expect(repeat).toEqual({ ok: false, error: "duplicate" });
    expect(await count("child_status", "child_id = ?", childId)).toBe(2);
  });

  it("deletes a status entry inline and writes the audit row", async () => {
    const { saveChildStatusAction, deleteChildStatusAction } = await import("@/lib/actions");
    const saved = (await saveChildStatusAction(
      statusForm({ kind: "diaper", value: "wet" })
    )) as { ok: boolean; entry: { id: string } };
    expect(saved.ok).toBe(true);

    const fd = statusForm({ statusId: saved.entry.id });
    const res = await deleteChildStatusAction(fd);
    expect(res).toEqual({ ok: true, deletedId: saved.entry.id });
    expect(await count("child_status", "id = ?", saved.entry.id)).toBe(0);
    expect(await count("audit_event", "entity_type = 'child_status' AND entity_id = ? AND action = 'delete'", saved.entry.id)).toBe(1);
  });

  it("returns delete_forbidden inline when a teacher deletes another actor's entry", async () => {
    const { saveChildStatusAction, deleteChildStatusAction } = await import("@/lib/actions");
    const saved = (await saveChildStatusAction(
      statusForm({ kind: "mood", value: "okay" })
    )) as { ok: boolean; entry: { id: string } };
    const teacherId = await makeStaffAccount([roomId]);
    signIn(teacherId, "staff", `kid2590-${teacherId}@example.test`);
    const fd = new FormData();
    fd.set("childId", childId);
    fd.set("statusId", saved.entry.id);
    fd.set("statusDate", new Date().toISOString().slice(0, 10));
    fd.set("inline", "1");
    expect(await deleteChildStatusAction(fd)).toEqual({ ok: false, error: "delete_forbidden" });
    expect(await count("child_status", "id = ?", saved.entry.id)).toBe(1);
  });
});

describe("KID-2590 fix: inline bus transitions", () => {
  it("returns the next phase, count and side effect without redirecting", async () => {
    const child = await store.createChild({
      instituteId: iid,
      firstName: "Bus",
      lastName: "Kid2590",
      roomId,
    });
    signIn(ownerId, "owner", ownerEmail);
    const { busStatusAction } = await import("@/lib/actions");
    const on = new FormData();
    on.set("childId", String(child.id));
    on.set("type", "on");
    on.set("inline", "1");
    const onRes = (await busStatusAction(on)) as {
      ok: boolean;
      phase: string;
      dayCount: number;
      sideEffect: string | null;
      recordedAt: string;
    };
    expect(onRes).toMatchObject({ ok: true, phase: "morning_on", dayCount: 1, sideEffect: null });
    expect(onRes.recordedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const off = new FormData();
    off.set("childId", String(child.id));
    off.set("type", "off");
    off.set("inline", "1");
    const offRes = (await busStatusAction(off)) as {
      ok: boolean;
      phase: string;
      dayCount: number;
      sideEffect: string | null;
    };
    expect(offRes).toMatchObject({ ok: true, phase: "morning_off", dayCount: 2, sideEffect: "check_in" });
    expect(await count("bus_event", "child_id = ?", String(child.id))).toBe(2);
    expect(await count("check_in", "child_id = ? AND type = 'in' AND source = 'bus'", String(child.id))).toBe(1);
  });

  it("returns a cycle refusal inline and writes nothing", async () => {
    const child = await store.createChild({
      instituteId: iid,
      firstName: "Cycle",
      lastName: "Kid2590",
      roomId,
    });
    signIn(ownerId, "owner", ownerEmail);
    const { busStatusAction } = await import("@/lib/actions");
    const off = new FormData();
    off.set("childId", String(child.id));
    off.set("type", "off");
    off.set("inline", "1");
    expect(await busStatusAction(off)).toEqual({ ok: false, code: "off_without_on", phase: null });
    expect(await count("bus_event", "child_id = ?", String(child.id))).toBe(0);
  });
});

describe("KID-2590 fix: collapsible comments on every feed", () => {
  it("renders existing comments with a collapse toggle and composer on the parent newsfeed", async () => {
    const post = await store.createNewsfeedPost({
      instituteId: iid,
      accountId: ownerId,
      body: "Feed comment post",
      tagChildIds: [ellaId],
    });
    await store.addComment(String(post.id), parentId, "Visible parent comment", iid);
    signIn(parentId, "parent", parentEmail);
    const page = await import("@/app/child/newsfeed/page");
    const html = renderToStaticMarkup(await page.default());
    expect(html).toContain("Visible parent comment");
    expect(html).toContain(tr(dictionaries.en, "newsfeed.hideComments"));
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('placeholder="Add a comment…"');
  });

  it("renders comments and the inline composer beneath the child profile feed post", async () => {
    const post = await store.createNewsfeedPost({
      instituteId: iid,
      accountId: ownerId,
      body: "Child profile comment post",
      tagChildIds: [ellaId],
    });
    await store.addComment(String(post.id), parentId, "Visible profile comment", iid);
    signIn(parentId, "parent", parentEmail);
    const html = renderToStaticMarkup(
      await ParentChildPage({ params: Promise.resolve({ id: ellaId }), searchParams: Promise.resolve({}) })
    );
    expect(html).toContain("Child profile comment post");
    expect(html).toContain("Visible profile comment");
    expect(html).toContain(tr(dictionaries.en, "newsfeed.hideComments"));
    expect(html).toContain(tr(dictionaries.en, "newsfeed.addCommentPlaceholder"));
  });

  it("keeps the comments-off gate on the child profile feed read", async () => {
    const post = await store.createNewsfeedPost({
      instituteId: iid,
      accountId: ownerId,
      body: "Child profile closed post",
      tagChildIds: [ellaId],
      allowComments: false,
    });
    await store.addComment(String(post.id), parentId, "Hidden profile comment", iid);
    const feed = await store.newsfeedForChild(ellaId, parentId);
    const row = feed.find((p: any) => String(p.id) === String(post.id));
    expect(row).toBeTruthy();
    expect(Number(row?.comment_count ?? 0)).toBe(0);
    expect((row?.comments as unknown[]) ?? []).toEqual([]);
  });
});

describe("KID-2590 fix: other screen activities update in place", () => {
  it("marks notifications read inline and returns the remaining unread count", async () => {
    await store.sendMessage({
      instituteId: iid,
      senderAccountId: ownerId,
      recipientAccountId: parentId,
      body: "Inline notification test",
    });
    signIn(parentId, "parent", parentEmail);
    const { markNotificationReadAction } = await import("@/lib/actions");
    const fd = new FormData();
    fd.set("id", "all");
    fd.set("inline", "1");
    const res = (await markNotificationReadAction(fd)) as { ok: boolean; unread: number };
    expect(res).toEqual({ ok: true, unread: 0 });
    expect(await store.unreadNotificationCount(parentId)).toBe(0);
  });

  it("acknowledges an incident inline and writes the audit row", async () => {
    const incident = await store.createIncident({
      instituteId: iid,
      childId: ellaId,
      accountId: ownerId,
      type: "incident",
      description: "Inline acknowledgement incident",
    });
    signIn(parentId, "parent", parentEmail);
    const { acknowledgeIncidentAction } = await import("@/lib/actions");
    const fd = new FormData();
    fd.set("id", String(incident.id));
    fd.set("inline", "1");
    expect(await acknowledgeIncidentAction(fd)).toEqual({ ok: true, id: String(incident.id) });
    const row = await queryGet("SELECT acknowledged FROM incident_report WHERE id = ?", String(incident.id));
    expect(Number(row?.acknowledged ?? 0)).toBe(1);
    expect(await count("audit_event", "entity_type = 'incident_report' AND entity_id = ? AND action = 'acknowledge'", String(incident.id))).toBe(1);
  });

  it("responds to a consent inline and updates the status", async () => {
    const consent = await store.createConsent({
      instituteId: iid,
      title: "Inline consent",
      body: "Consent body",
      childId: ellaId,
    });
    signIn(parentId, "parent", parentEmail);
    const { respondConsentAction } = await import("@/lib/actions");
    const fd = new FormData();
    fd.set("id", String(consent.id));
    fd.set("status", "approved");
    fd.set("inline", "1");
    expect(await respondConsentAction(fd)).toEqual({ ok: true, status: "approved" });
    const row = await queryGet("SELECT status FROM consent_request WHERE id = ?", String(consent.id));
    expect(String(row?.status)).toBe("approved");
  });

  it("submits a parent form inline and refuses a duplicate inline", async () => {
    const form = await store.createForm({
      instituteId: iid,
      kind: "form",
      title: "Inline form",
      fieldsJson: JSON.stringify([{ id: "q1", label: "Comment", type: "text", required: false }]),
    });
    signIn(parentId, "parent", parentEmail);
    const { submitFormAction } = await import("@/lib/actions");
    const fd = new FormData();
    fd.set("formId", String(form.id));
    fd.set("field_0_key", "q1");
    fd.set("field_0_label", "Comment");
    fd.set("field_0", "Inline answer");
    fd.set("inline", "1");
    expect(await submitFormAction(fd)).toEqual({ ok: true, formId: String(form.id) });
    expect(await count("form_response", "form_id = ? AND account_id = ?", String(form.id), parentId)).toBe(1);
    const retry = new FormData();
    retry.set("formId", String(form.id));
    retry.set("inline", "1");
    expect(await submitFormAction(retry)).toEqual({ ok: false, error: "already" });
  });

  it("saves the daily report inline without redirecting", async () => {
    signIn(ownerId, "owner", ownerEmail);
    const { saveDailyReportAction } = await import("@/lib/actions");
    const fd = new FormData();
    fd.set("childId", ellaId);
    const day = new Date().toISOString().slice(0, 10);
    fd.set("reportDate", day);
    fd.set("summary", "Inline daily report");
    fd.set("inline", "1");
    const res = (await saveDailyReportAction(fd)) as { ok: boolean; reportId: string | null };
    expect(res.ok).toBe(true);
    expect(res.reportId).toBeTruthy();
    const row = await queryGet("SELECT summary FROM daily_report WHERE child_id = ? AND report_date = ?", ellaId, day);
    expect(String(row?.summary)).toBe("Inline daily report");
  });

  it("deletes an attendance record inline and removes the row", async () => {
    const child = await store.createChild({
      instituteId: iid,
      firstName: "Att",
      lastName: "Kid2590",
      roomId,
    });
    signIn(ownerId, "owner", ownerEmail);
    await store.registerCheckInOut({ childId: String(child.id), accountId: ownerId, type: "in" });
    const entry = await queryGet("SELECT id FROM check_in WHERE child_id = ? AND type = 'in' ORDER BY recorded_at DESC LIMIT 1", String(child.id));
    const { deleteCheckInRecordAction } = await import("@/lib/actions");
    const fd = new FormData();
    fd.set("childId", String(child.id));
    fd.set("attendanceId", String(entry!.id));
    fd.set("day", new Date().toISOString().slice(0, 10));
    fd.set("inline", "1");
    expect(await deleteCheckInRecordAction(fd)).toEqual({ ok: true, deletedId: String(entry!.id) });
    expect(await count("check_in", "id = ?", String(entry!.id))).toBe(0);
  });

  it("generates a form share link inline", async () => {
    const form = await store.createForm({ instituteId: iid, kind: "form", title: "Share inline" });
    signIn(ownerId, "owner", ownerEmail);
    const { generateFormShareLinkAction } = await import("@/lib/actions");
    const fd = new FormData();
    fd.set("formId", String(form.id));
    fd.set("inline", "1");
    const res = (await generateFormShareLinkAction(fd)) as { ok: boolean; token: string };
    expect(res.ok).toBe(true);
    expect(res.token).toBeTruthy();
    expect(await store.getFormByShareToken(res.token)).toBeTruthy();
  });

  it("updates a supply status inline and returns the saved status", async () => {
    signIn(ownerId, "owner", ownerEmail);
    const supply = await store.createSupply({
      instituteId: iid,
      title: "Wipes",
      quantity: 2,
      unit: "pcs",
      accountId: ownerId,
    });
    const supplyId = String(supply.id);
    const { updateSupplyStatusAction } = await import("@/lib/actions");
    const fd = new FormData();
    fd.set("id", supplyId);
    fd.set("status", "fulfilled");
    fd.set("inline", "1");
    expect(await updateSupplyStatusAction(fd)).toEqual({ ok: true, status: "fulfilled" });
    const row = await queryGet("SELECT status FROM supply_request WHERE id = ?", supplyId);
    expect(String(row?.status)).toBe("fulfilled");
  });
});

describe("KID-2590 client wiring and markup", () => {
  it("renders the newsfeed like button, live likers and inline comment composer", async () => {
    await store.createNewsfeedPost({
      instituteId: iid,
      accountId: ownerId,
      body: "KID-2590 newsfeed post",
      tagChildIds: [ellaId],
    });
    signIn(ownerId, "owner", ownerEmail);
    const html = renderToStaticMarkup(
      await PortalNewsfeedPage({ searchParams: Promise.resolve({}) })
    );
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain("KID-2590 newsfeed post");
    expect(html).toContain("0 likes");
    expect(html).toContain("0 comments");
    expect(html).toContain('placeholder="Add a comment…"');
  });

  it("renders the status log panel with chips, composer and delete affordance", async () => {
    const child = await store.createChild({
      instituteId: iid,
      firstName: "Mila",
      lastName: "Kid2590",
      roomId,
    });
    signIn(ownerId, "owner", ownerEmail);
    await store.registerCheckInOut({ childId: String(child.id), accountId: ownerId, type: "in" });
    const saved = await store.logChildStatus({
      childId: String(child.id),
      kind: "mood",
      value: "happy",
      accountId: ownerId,
    });
    const html = renderToStaticMarkup(
      await ChildPage({
        params: Promise.resolve({ id: String(child.id) }),
        searchParams: Promise.resolve({ tab: "daily" }),
      })
    );
    expect(html).toContain(tr(dictionaries.en, "profile.statusLogForDate", {
      date: new Date().toISOString().slice(0, 10),
    }).slice(0, 10));
    expect(html).toContain("status-chip-mood");
    expect(html).toContain(tr(dictionaries.en, "profile.logStatus"));
    expect(html).toContain(`aria-label="${tr(dictionaries.en, "profile.deleteStatusEntry")}"`);
    expect(html).toContain(tr(dictionaries.en, "profile.mood"));
    expect(String(saved.kind)).toBe("mood");
  });

  it("client components use inline actions with optimistic/append state and no route reload", () => {
    const like = readFileSync("components/NewsfeedLikeButton.tsx", "utf8");
    expect(like).toContain('fd.set("inline", "1")');
    expect(like).toContain("emitNewsfeedLike");
    expect(like).toContain("setLiked(nextLiked)");
    expect(like).not.toContain("router.refresh");
    expect(like).not.toContain("window.location");
    expect(like).not.toContain("revalidatePath");

    const engagement = readFileSync("components/NewsfeedEngagement.tsx", "utf8");
    expect(engagement).toContain('fd.set("inline", "1")');
    expect(engagement).toContain("subscribeNewsfeedLike");
    expect(engagement).toContain('setBody("")');
    expect(engagement).toContain("setComments((prev) => [...prev, res.comment])");
    expect(engagement).not.toContain("router.refresh");
    expect(engagement).not.toContain("window.location");
    expect(engagement).not.toContain("revalidatePath");

    const status = readFileSync("components/ChildStatusLog.tsx", "utf8");
    expect(status).toContain('fd.set("inline", "1")');
    expect(status).toContain("saveChildStatusAction");
    expect(status).toContain("deleteChildStatusAction");
    expect(status).not.toContain("router.refresh");
    expect(status).not.toContain("window.location");
    expect(status).not.toContain("revalidatePath");

    for (const file of [
      "app/child/newsfeed/page.tsx",
      "app/portal/newsfeed/page.tsx",
      "app/child/[id]/page.tsx",
    ]) {
      const src = readFileSync(file, "utf8");
      expect(src).not.toContain("action={toggleLikeAction}");
      expect(src).not.toContain("action={commentAction}");
      expect(src).toContain("NewsfeedLikeButton");
    }
    const daily = readFileSync("app/portal/children/[id]/page.tsx", "utf8");
    expect(daily).not.toContain("action={saveChildStatusAction}");
    expect(daily).not.toContain("action={deleteChildStatusAction}");
    expect(daily).toContain("ChildStatusLog");

    const bus = readFileSync("components/BusStatusButtons.tsx", "utf8");
    expect(bus).toContain('fd.set("inline", "1")');
    expect(bus).toContain("emitBusLive");
    expect(bus).toContain('source: "bus"');
    expect(bus).not.toContain("router.refresh");
    expect(bus).not.toContain("window.location");
    expect(bus).not.toContain("revalidatePath");
    expect(readFileSync("app/portal/attendance/page.tsx", "utf8")).toContain("phase={phase}");
  });

  it("ships localized inline refusal messages in both locales", () => {
    for (const key of [
      "newsfeed.likeErrorForbidden",
      "newsfeed.commentErrorForbidden",
      "profile.statusInvalidError",
      "profile.statusSleepStateError",
      "profile.statusNoSleepError",
      "profile.statusDuplicateError",
      "profile.statusNotCheckedInError",
      "profile.statusCheckedOutError",
      "profile.statusDeleteForbiddenError",
    ]) {
      expect(tr(dictionaries.en, key)).not.toBe("");
      expect(tr(dictionaries.ar, key)).not.toBe("");
    }
    expect(tr(dictionaries.ar, "newsfeed.likeErrorForbidden")).not.toBe(
      tr(dictionaries.en, "newsfeed.likeErrorForbidden")
    );
    expect(tr(dictionaries.ar, "profile.statusInvalidError")).not.toBe(
      tr(dictionaries.en, "profile.statusInvalidError")
    );
  });
});
