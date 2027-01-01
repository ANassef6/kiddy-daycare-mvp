// KID-2619: activities stay off the newsfeed and the posting staff account can
// edit its own activity afterwards (owner/admin can too), while parent activity
// notifications keep working.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const mockState = vi.hoisted(() => ({
  cookie: "" as string,
  host: "" as string,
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
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;replace;${url};307;` });
  },
  notFound: () => {
    throw Object.assign(new Error("NEXT_NOT_FOUND"), { digest: "NEXT_NOT_FOUND" });
  },
}));

import { createAccount, createSessionToken } from "@/lib/auth";
import { queryAll, queryGet, queryRun } from "@/lib/db";
import * as store from "@/lib/store";
import { seedFixture } from "../helpers";

let iid: string;
let toddlers: string;
let preschool: string;
let ownerId: string;

function setCookie(accountId: string, role: string, email = "viewer@example.test"): void {
  const token = createSessionToken({ accountId, role, email, emailConfirmed: true });
  mockState.cookie = `kiddy_sess=${encodeURIComponent(token)}`;
  mockState.cookies = { kiddy_sess: token };
  mockState.host = "daycare.test";
}

async function expectRedirect(promise: Promise<unknown>, url: string): Promise<void> {
  await expect(promise).rejects.toMatchObject({
    digest: expect.stringContaining(url),
  });
}

async function makeTeacher(roomIds: string[], tag = "a"): Promise<{ accountId: string; staffId: string }> {
  const staff = await store.createStaff({
    instituteId: iid,
    fullName: `Teacher ${tag}`,
    role: "carer",
    roomIds,
  });
  const account = await createAccount({
    email: `kid2619-teacher-${tag}-${Math.random().toString(36).slice(2, 8)}@example.test`,
    password: "kiddy-staff",
    fullName: `Teacher ${tag}`,
    role: "staff",
  });
  await queryRun(
    "UPDATE account SET staff_id = ? WHERE id = ?",
    String(staff.id),
    String(account.id)
  );
  return { accountId: String(account.id), staffId: String(staff.id) };
}

async function postActivity(roomId: string, title: string): Promise<string> {
  const form = new FormData();
  form.set("title", title);
  form.set("eventDate", "2099-01-15");
  form.set("recipientChannel", "rooms");
  form.append("recipientRoomIds", roomId);
  form.set("returnTo", "/portal/learning/activities");
  const { createEventAction } = await import("@/lib/actions");
  await expectRedirect(createEventAction(form), "/portal/learning/activities");
  const event = await queryGet(
    "SELECT id FROM event WHERE title = ? ORDER BY created_at DESC LIMIT 1",
    title
  );
  return String(event!.id);
}

beforeEach(async () => {
  mockState.cookie = "";
  mockState.host = "";
  mockState.cookies = {};
  await seedFixture();
  iid = String((await queryGet("SELECT id FROM institute LIMIT 1"))!.id);
  toddlers = String((await queryGet("SELECT id FROM room WHERE name = 'Toddlers' LIMIT 1"))!.id);
  preschool = String((await queryGet("SELECT id FROM room WHERE name = 'Preschool' LIMIT 1"))!.id);
  ownerId = String((await queryGet("SELECT id FROM account WHERE role = 'owner' LIMIT 1"))!.id);
});

afterEach(() => {
  mockState.cookie = "";
  mockState.host = "";
  mockState.cookies = {};
});

describe("KID-2619: activities are not posted to the newsfeed", () => {
  it("creates the event and keeps the parent activity notification, with no newsfeed post", async () => {
    const child = await queryGet("SELECT id FROM child WHERE room_id = ? LIMIT 1", toddlers);
    const parent = await createAccount({
      email: "kid2619-parent@example.test",
      password: "kiddy-parent",
      fullName: "Pia Parent",
      role: "parent",
    });
    await store.linkFamily(String(parent.id), String(child!.id), "parent");
    const teacher = await makeTeacher([toddlers], "create");
    setCookie(teacher.accountId, "staff");

    const eventId = await postActivity(toddlers, "Toddler painting");

    const event = await queryGet("SELECT * FROM event WHERE id = ?", eventId);
    expect(String(event?.classroom_id)).toBe(toddlers);
    expect(String(event?.created_by_account_id)).toBe(teacher.accountId);

    // No newsfeed post (and therefore no "Activity: ..." entry or duplicate
    // newsfeed announcement notification) is written for the activity.
    const posts = await queryAll(
      "SELECT * FROM newsfeed_post WHERE institute_id = ? AND body LIKE 'Activity: %'",
      iid
    );
    expect(posts).toHaveLength(0);
    const parentNewsfeedNotifications = await queryAll(
      "SELECT * FROM notification WHERE account_id = ? AND activity = 'newsfeed'",
      String(parent.id)
    );
    expect(parentNewsfeedNotifications).toHaveLength(0);

    // KID-2611/KID-2608 parent activity notification still lands.
    const activityNotifications = await queryAll(
      "SELECT * FROM notification WHERE account_id = ? AND activity = 'activities'",
      String(parent.id)
    );
    expect(activityNotifications).toHaveLength(1);
    expect(String(activityNotifications[0].kind)).toBe("event");
    const payload = JSON.parse(String(activityNotifications[0].payload));
    expect(payload.eventId).toBe(eventId);
    const feed = await store.listNewsfeed(iid, String(parent.id));
    expect(feed.some((p) => String(p.body ?? "").startsWith("Activity: "))).toBe(false);
  });

  it("hides legacy activity posts from every newsfeed read while normal posts stay", async () => {
    const child = await queryGet("SELECT id FROM child WHERE room_id = ? LIMIT 1", toddlers);
    const childId = String(child!.id);
    const legacy = await store.createNewsfeedPost({
      instituteId: iid,
      accountId: ownerId,
      body: "Activity: Legacy water play (2099-01-01) @ Garden",
      tagChildIds: [childId],
    });
    const normal = await store.createNewsfeedPost({
      instituteId: iid,
      accountId: ownerId,
      body: "Normal staff note",
      tagChildIds: [childId],
    });

    for (const viewer of [ownerId]) {
      const feed = await store.listNewsfeed(iid, viewer);
      const ids = feed.map((p) => String(p.id));
      expect(ids).toContain(String(normal.id));
      expect(ids).not.toContain(String(legacy.id));
    }
    const childFeed = await store.newsfeedForChild(childId);
    const childFeedIds = childFeed.map((p) => String(p.id));
    expect(childFeedIds).toContain(String(normal.id));
    expect(childFeedIds).not.toContain(String(legacy.id));
    const recent = await store.recentActivityFeed(iid, ownerId);
    const recentIds = recent.map((i) => String(i.id));
    expect(recentIds).not.toContain(String(legacy.id));
    expect(
      await store.newsfeedPostVisibleToAccount(iid, ownerId, "owner", String(legacy.id))
    ).toBe(false);
    expect(
      await store.newsfeedPostVisibleToStaff(iid, ownerId, "owner", String(legacy.id))
    ).toBe(false);
    expect(
      await store.newsfeedPostVisibleToAccount(iid, ownerId, "owner", String(normal.id))
    ).toBe(true);

    // Report-center metric follows the same read rule for unscoped admins.
    const stats = await store.reportCenterStats(iid);
    const normalCount = Number(
      (await queryGet(
        "SELECT COUNT(*) c FROM newsfeed_post WHERE institute_id = ? AND body NOT LIKE 'Activity: %'",
        iid
      ))!.c ?? 0
    );
    expect(Number(stats.newsfeedCount)).toBe(normalCount);
  });
});

describe("KID-2619: posting staff and owner/admin can edit the activity", () => {
  it("lets the posting staff account edit its own activity after its room assignment changes", async () => {
    const creator = await makeTeacher([toddlers], "creator");
    const other = await makeTeacher([], "other");
    setCookie(creator.accountId, "staff");
    const eventId = await postActivity(toddlers, "Music morning");

    // Creator is no longer assigned to the room, yet can still edit the activity.
    await queryRun("DELETE FROM staff_room WHERE staff_id = ?", creator.staffId);
    const edit = new FormData();
    edit.set("eventId", eventId);
    edit.set("title", "Music morning — edited");
    edit.set("eventDate", "2099-01-16");
    edit.set("classroomId", toddlers);
    edit.set("returnTo", "/portal/learning/activities");
    const { updateEventAction } = await import("@/lib/actions");
    await expectRedirect(updateEventAction(edit), "/portal/learning/activities");
    expect(String((await queryGet("SELECT title FROM event WHERE id = ?", eventId))!.title)).toBe(
      "Music morning — edited"
    );

    // The creator still cannot move the activity to a classroom outside scope.
    const move = new FormData();
    move.set("eventId", eventId);
    move.set("title", "Moved by creator");
    move.set("eventDate", "2099-01-16");
    move.set("classroomId", preschool);
    move.set("returnTo", "/portal/learning/activities");
    await expectRedirect(updateEventAction(move), "/portal/learning/activities?error=eventClass");
    expect(String((await queryGet("SELECT title FROM event WHERE id = ?", eventId))!.title)).toBe(
      "Music morning — edited"
    );

    // A different staff account cannot edit someone else's activity.
    setCookie(other.accountId, "staff");
    const stranger = new FormData();
    stranger.set("eventId", eventId);
    stranger.set("title", "Hijacked");
    stranger.set("eventDate", "2099-01-16");
    stranger.set("classroomId", toddlers);
    stranger.set("returnTo", "/portal/learning/activities");
    await expectRedirect(updateEventAction(stranger), "/portal/learning/activities?error=eventClass");
    expect(String((await queryGet("SELECT title FROM event WHERE id = ?", eventId))!.title)).toBe(
      "Music morning — edited"
    );

    // Owner/admin can edit any activity, including moving it center-wide.
    setCookie(ownerId, "owner");
    const adminEdit = new FormData();
    adminEdit.set("eventId", eventId);
    adminEdit.set("title", "Center-wide music morning");
    adminEdit.set("eventDate", "2099-01-17");
    adminEdit.set("classroomId", "");
    adminEdit.set("returnTo", "/portal/learning/activities");
    await expectRedirect(updateEventAction(adminEdit), "/portal/learning/activities");
    const row = await queryGet("SELECT title, classroom_id FROM event WHERE id = ?", eventId);
    expect(String(row!.title)).toBe("Center-wide music morning");
    expect(row!.classroom_id).toBeNull();
  });

  it("shows the activity and an edit control on the Activities tab", async () => {
    const teacher = await makeTeacher([toddlers], "page");
    setCookie(teacher.accountId, "staff");
    const eventId = await postActivity(toddlers, "Story circle");
    const legacy = await store.createNewsfeedPost({
      instituteId: iid,
      accountId: teacher.accountId,
      body: "Activity: Legacy hidden entry",
    });
    expect(legacy.id).toBeTruthy();

    const page = await import("@/app/portal/learning/activities/page");
    const html = renderToStaticMarkup(
      await page.default({ searchParams: Promise.resolve({}) })
    );
    expect(html).toContain("Story circle");
    expect(html).toContain(`/portal/learning/activities?edit=${eventId}`);
    expect(html).not.toContain("Activity: Legacy hidden entry");

    const editHtml = renderToStaticMarkup(
      await page.default({ searchParams: Promise.resolve({ edit: eventId }) })
    );
    expect(editHtml).toContain("Edit event");
    expect(editHtml).toContain('value="Story circle"');
    expect(editHtml).toContain('name="returnTo" value="/portal/learning/activities"');
  });
});
