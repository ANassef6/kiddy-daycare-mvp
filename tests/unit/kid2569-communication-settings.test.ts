// KID-2569: Communication settings (Settings revamp P2).
//
// Covers the pure rules (messaging directions, the parent thread gate), the
// newsfeed per-post comments override + center default, the server-side
// messaging toggle enforcement, and the owner/admin monitoring read log.

import { beforeEach, describe, expect, it, vi } from "vitest";
import * as store from "@/lib/store";
import { createAccount, createSessionToken } from "@/lib/auth";
import { queryAll, queryGet, queryRun } from "@/lib/db";
import { seedFixture } from "../helpers";
import {
  messagingFlagsFromInstitute,
  messagingKindAllowed,
  pairMessagingKind,
  threadMessagingKind,
} from "@/lib/messaging-policy";
import { parentMayUseThread } from "@/lib/parent-thread-policy";

// next/headers has no request scope under vitest. The session cookie is the
// only request input the actions read, so this mock is the whole harness and
// the real NEXT_REDIRECT digest stays observable.
const sessionCookie = { value: "" };
vi.mock("next/headers", () => ({
  cookies: () => ({ get: (name: string) => (name === "kiddy_sess" ? sessionCookie : undefined) }),
  headers: () => new Headers(),
}));

let iid: string;
let roomA: string;
let parentId: string;
let parentEmail: string;
let staffAccountId: string;

async function redirectTargetOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (err) {
    const digest = String((err as { digest?: unknown })?.digest ?? "");
    if (digest.startsWith("NEXT_REDIRECT")) return digest.split(";")[2] ?? "";
    throw err;
  }
  throw new Error("expected the action to redirect");
}

async function messageCount(): Promise<number> {
  const row = await queryGet("SELECT COUNT(*) AS c FROM message");
  return Number(row?.c ?? 0);
}

beforeEach(async () => {
  await seedFixture();
  iid = String((await queryGet("SELECT id FROM institute LIMIT 1"))!.id);
  roomA = String((await queryGet("SELECT id FROM room WHERE name = 'Toddlers'"))!.id);

  const staff = await store.createStaff({
    instituteId: iid,
    fullName: "Room Teacher",
    role: "carer",
    roomIds: [roomA],
  });
  const staffAcc = await createAccount({
    email: "kid2569-staff@test",
    password: "x",
    fullName: "Room Teacher",
    role: "staff",
  });
  await queryRun("UPDATE account SET staff_id = ? WHERE id = ?", String(staff.id), String(staffAcc.id));
  staffAccountId = String(staffAcc.id);

  const child = await store.createChild({
    instituteId: iid,
    firstName: "Noor",
    lastName: "Kid2569",
    roomId: roomA,
  });
  parentEmail = "kid2569-parent@test";
  const parent = await createAccount({
    email: parentEmail,
    password: "x",
    fullName: "Parent Kid2569",
    role: "parent",
  });
  await store.linkFamily(String(parent.id), String(child.id));
  parentId = String(parent.id);
});

describe("KID-2569 messaging policy (pure)", () => {
  it("defaults flags to comments ON, messaging ON, monitoring OFF", () => {
    expect(messagingFlagsFromInstitute(undefined)).toEqual({
      newsfeedComments: true,
      staffParent: true,
      staffStaff: true,
      monitoring: false,
    });
  });

  it("classifies 1:1 pairs and threads by role side", () => {
    expect(pairMessagingKind("staff", "parent")).toBe("staff-parent");
    expect(pairMessagingKind("parent", "owner")).toBe("staff-parent");
    expect(pairMessagingKind("admin", "staff")).toBe("staff-staff");
    expect(pairMessagingKind("parent", "parent")).toBe("parent-parent");
    expect(threadMessagingKind(["staff", "parent"])).toBe("staff-parent");
    expect(threadMessagingKind(["admin", "staff"])).toBe("staff-staff");
    expect(threadMessagingKind(["parent"])).toBe("parent-parent");
  });

  it("gates a direction by the matching toggle only", () => {
    const offParent = { staffParent: false, staffStaff: true };
    expect(messagingKindAllowed("staff-parent", offParent)).toBe(false);
    expect(messagingKindAllowed("staff-staff", offParent)).toBe(true);
    const offStaff = { staffParent: true, staffStaff: false };
    expect(messagingKindAllowed("staff-parent", offStaff)).toBe(true);
    expect(messagingKindAllowed("staff-staff", offStaff)).toBe(false);
  });

  it("the parent thread gate refuses every thread when parent messaging is off", () => {
    const access = {
      viewerId: "p1",
      participantIds: ["p1", "s1"],
      creatorRole: "staff",
      allowedStaffIds: new Set(["s1"]),
    };
    expect(parentMayUseThread(access)).toBe(true);
    expect(parentMayUseThread({ ...access, staffParentMessagingEnabled: false })).toBe(false);
  });
});

describe("KID-2569 newsfeed comments", () => {
  async function commentsEnabled(value: number): Promise<void> {
    await queryRun("UPDATE institute SET newsfeed_comments_enabled = ? WHERE id = ?", value, iid);
  }

  it("a post created with comments off hides existing comments and refuses writes", async () => {
    await commentsEnabled(1);
    const post = await store.createNewsfeedPost({
      instituteId: iid,
      accountId: staffAccountId,
      body: "Open first",
      allowComments: true,
    });
    const comment = await store.addComment(String(post.id), parentId, "First!", iid);
    expect(comment).not.toBeNull();

    const closed = await store.createNewsfeedPost({
      instituteId: iid,
      accountId: staffAccountId,
      body: "Comments off",
      allowComments: false,
    });
    // Even though a stray row exists, a closed post refuses the write.
    await queryRun(
      "INSERT INTO newsfeed_comment (id, post_id, account_id, body) VALUES ('legacy-2569', ?, ?, 'old')",
      String(closed.id),
      parentId
    );
    expect(await store.addComment(String(closed.id), parentId, "nope", iid)).toBeNull();

    const feed = await store.listNewsfeed(iid, parentId);
    const closedRow = feed.find((p) => String(p.id) === String(closed.id))!;
    expect(Number(closedRow.allow_comments)).toBe(0);
    expect(Number(closedRow.comment_count)).toBe(0);
    expect(closedRow.comments).toEqual([]);
  });

  it("defaults a new post to the center switch", async () => {
    await commentsEnabled(0);
    const post = await store.createNewsfeedPost({
      instituteId: iid,
      accountId: staffAccountId,
      body: "Follows the center",
    });
    expect(Number(post.allow_comments)).toBe(0);
  });
});

describe("KID-2569 messaging toggle enforcement", () => {
  it("refuses a parent send when staff<->parent messaging is off", async () => {
    await queryRun("UPDATE institute SET messaging_staff_parent_enabled = 0 WHERE id = ?", iid);
    sessionCookie.value = createSessionToken({
      accountId: parentId,
      role: "parent",
      email: parentEmail,
      accountConfirmed: true,
    } as never);
    const { sendParentMessageAction } = await import("@/lib/actions");
    const before = await messageCount();
    const form = new FormData();
    form.set("recipientId", staffAccountId);
    form.set("body", "Hello?");
    const target = await redirectTargetOf(() => sendParentMessageAction(form));
    expect(target).toContain("error=disabled");
    expect(await messageCount()).toBe(before);
  });

  it("refuses a staff-only composer send when staff<->staff messaging is off", async () => {
    await queryRun("UPDATE institute SET messaging_staff_staff_enabled = 0 WHERE id = ?", iid);
    const owner = await queryGet("SELECT id FROM account WHERE role = 'owner'");
    sessionCookie.value = createSessionToken({
      accountId: String(owner!.id),
      role: "owner",
      email: "trois4ever+admin@gmail.com",
      accountConfirmed: true,
    } as never);
    const { sendComposerAction } = await import("@/lib/actions");
    const before = await messageCount();
    const form = new FormData();
    form.set("body", "Staff only");
    form.set("channels", roomA);
    form.set(`audience:${roomA}`, "staff");
    const target = await redirectTargetOf(() => sendComposerAction(form));
    expect(target).toContain("error=disabled");
    expect(await messageCount()).toBe(before);
  });
});

describe("KID-2569 monitoring + audit log", () => {
  it("lists only staff<->parent threads and records every monitored read", async () => {
    const owner = await queryGet("SELECT id FROM account WHERE role = 'owner'");
    const ownerId = String(owner!.id);
    const staffParent = await store.createMessageThread({
      instituteId: iid,
      title: "Staff and parent",
      isGroup: false,
      createdBy: staffAccountId,
      participantIds: [parentId],
    });
    const staffOnly = await store.createMessageThread({
      instituteId: iid,
      title: "Staff only",
      isGroup: false,
      createdBy: staffAccountId,
      participantIds: [ownerId],
    });

    const list = await store.listStaffParentThreads(iid);
    const ids = list.map((t) => String(t.id));
    expect(ids).toContain(String(staffParent.id));
    expect(ids).not.toContain(String(staffOnly.id));

    expect(await store.threadForMonitor(String(staffParent.id), iid)).toBeDefined();
    expect(await store.threadForMonitor(String(staffOnly.id), iid)).toBeUndefined();

    await store.recordThreadView({
      instituteId: iid,
      threadId: String(staffParent.id),
      viewerAccountId: ownerId,
      viewerName: "Owner",
    });
    const log = await store.listThreadViewLog(iid);
    expect(log.length).toBe(1);
    expect(String(log[0].thread_id)).toBe(String(staffParent.id));
    expect(String(log[0].viewer_name)).toBe("Owner");
    expect(String(log[0].thread_title)).toBe("Staff and parent");
  });

  it("refuses to monitor another center's thread", async () => {
    const thread = await store.createMessageThread({
      instituteId: iid,
      title: "Cross-tenant probe",
      isGroup: false,
      createdBy: staffAccountId,
      participantIds: [parentId],
    });
    expect(await store.threadForMonitor(String(thread.id), "some-other-institute")).toBeUndefined();
  });
});
