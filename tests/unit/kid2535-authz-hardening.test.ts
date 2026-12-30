// KID-2535: F-03 + F-04 + F-08 authz hardening.
//
// F-03 — a like/comment must resolve the post in the request tenant and pass
//        the same visibility rule the newsfeed reader uses; a foreign or
//        invisible post is refused before any write.
// F-04 — a presign ticket for an entity-scoped purpose (child/staff/room photo,
//        payment proof, contract) needs an entity this account may write.
// F-08 — every finalize path re-checks the entity encoded in the key, so a REF
//        minted for one child/entity cannot be written onto another.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createAccount, createSessionToken } from "@/lib/auth";
import { queryGet, queryRun } from "@/lib/db";
import {
  createNewsfeedPost,
  createStaff,
  newsfeedPostVisibleToAccount,
} from "@/lib/store";
import { seedFixture, mustGet } from "../helpers";

const sessionCookie = { value: "" };
vi.mock("next/headers", () => ({
  cookies: () => ({ get: (name: string) => (name === "kiddy_sess" ? sessionCookie : undefined) }),
  headers: () => new Headers(),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    const err = new Error(`NEXT_REDIRECT: ${url}`) as Error & { digest?: string };
    err.digest = `NEXT_REDIRECT;replace;${url};`;
    throw err;
  },
  notFound: () => {
    throw Object.assign(new Error("NEXT_NOT_FOUND"), { digest: "NEXT_NOT_FOUND" });
  },
}));

const R2_ENV = {
  R2_ACCOUNT_ID: "acct-kid2535",
  R2_ACCESS_KEY_ID: "key-kid2535",
  R2_SECRET_ACCESS_KEY: "secret-kid2535-placeholder",
  R2_BUCKET: "kiddy-media-kid2535",
};

function setR2() {
  for (const [key, value] of Object.entries(R2_ENV)) process.env[key] = value;
}
function clearR2() {
  for (const key of Object.keys(R2_ENV)) delete process.env[key];
  delete process.env.R2_ENDPOINT;
}

let iid: string;
let ellaId: string;
let leoId: string;
let toddlersId: string;
let preschoolId: string;
let ownerId: string;
let parentId: string;
let otherChildId: string;
let foreignIid: string;
let foreignChildId: string;
let foreignPostId: string;

function headOk(size = 10_000, contentType = "image/jpeg") {
  return new Response(null, {
    status: 200,
    headers: { "content-length": String(size), "content-type": contentType },
  });
}

function signIn(accountId: string, role: string, email: string) {
  sessionCookie.value = createSessionToken({
    accountId,
    role,
    email,
    accountConfirmed: true,
  } as never);
}

async function redirectTargetOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (err) {
    const message = String((err as Error).message ?? "");
    if (message.startsWith("NEXT_REDIRECT")) return message.slice("NEXT_REDIRECT: ".length);
    throw err;
  }
  throw new Error("action did not redirect");
}

async function count(table: string, where = "1=1", ...args: unknown[]): Promise<number> {
  const row = await queryGet(`SELECT COUNT(*) c FROM ${table} WHERE ${where}`, ...args);
  return Number(row?.c ?? 0);
}

async function makeStaffAccount(roomIds: string[]): Promise<string> {
  const staff = await createStaff({
    instituteId: iid,
    fullName: "Scoped Teacher",
    role: "teacher",
    roomIds,
  });
  const account = await createAccount({
    email: `kid2535-staff-${Math.random().toString(36).slice(2, 8)}@example.test`,
    password: "kiddy-staff",
    fullName: "Scoped Teacher",
    role: "staff",
  });
  await queryRun("UPDATE account SET staff_id = ? WHERE id = ?", String(staff.id), String(account.id));
  return String(account.id);
}

beforeEach(async () => {
  vi.resetModules();
  clearR2();
  setR2();
  await seedFixture();
  iid = String((await mustGet("SELECT id FROM institute LIMIT 1")).id);
  ellaId = String((await mustGet("SELECT id FROM child WHERE first_name = 'Ella'")).id);
  leoId = String((await mustGet("SELECT id FROM child WHERE first_name = 'Leo'")).id);
  toddlersId = String((await mustGet("SELECT id FROM room WHERE name = 'Toddlers'")).id);
  preschoolId = String((await mustGet("SELECT id FROM room WHERE name = 'Preschool'")).id);
  ownerId = String((await mustGet("SELECT id FROM account WHERE role = 'owner' LIMIT 1")).id);
  parentId = String((await mustGet("SELECT id FROM account WHERE role = 'parent' LIMIT 1")).id);

  otherChildId = "child-kid2535-unrelated";
  await queryRun(
    "INSERT INTO child (id, institute_id, room_id, first_name, last_name, status) VALUES (?, ?, ?, 'Una', 'Related', 'active')",
    otherChildId,
    iid,
    toddlersId
  );

  foreignIid = "institute-kid2535-foreign";
  foreignChildId = "child-kid2535-foreign";
  await queryRun("INSERT INTO institute (id, name, subdomain) VALUES (?, ?, ?)", foreignIid, "Foreign Daycare", "kid2535-foreign");
  await queryRun(
    "INSERT INTO child (id, institute_id, first_name, last_name, status) VALUES (?, ?, 'Fora', 'Igned', 'active')",
    foreignChildId,
    foreignIid
  );
  foreignPostId = "post-kid2535-foreign";
  await queryRun(
    "INSERT INTO newsfeed_post (id, institute_id, account_id, body) VALUES (?, ?, ?, 'Foreign post')",
    foreignPostId,
    foreignIid,
    ownerId
  );

  signIn(ownerId, "owner", "trois4ever+admin@gmail.com");
});

afterEach(() => {
  clearR2();
  vi.unstubAllGlobals();
});

describe("KID-2535 F-03: newsfeed visibility for like/comment writes", () => {
  it("only admits a post in the request tenant", async () => {
    const own = await createNewsfeedPost({ instituteId: iid, accountId: ownerId, body: "Own post" });
    expect(await newsfeedPostVisibleToAccount(iid, ownerId, "owner", String(own.id))).toBe(true);
    expect(await newsfeedPostVisibleToAccount(iid, ownerId, "owner", foreignPostId)).toBe(false);
    expect(await newsfeedPostVisibleToAccount("", ownerId, "owner", String(own.id))).toBe(false);
  });

  it("gives a parent only posts that tag one of their linked children", async () => {
    const tagged = await createNewsfeedPost({
      instituteId: iid,
      accountId: ownerId,
      body: "For Ella",
      tagChildIds: [ellaId],
    });
    const untagged = await createNewsfeedPost({ instituteId: iid, accountId: ownerId, body: "Center note" });
    const unrelated = await createNewsfeedPost({
      instituteId: iid,
      accountId: ownerId,
      body: "For another child",
      tagChildIds: [otherChildId],
    });
    expect(await newsfeedPostVisibleToAccount(iid, parentId, "parent", String(tagged.id))).toBe(true);
    expect(await newsfeedPostVisibleToAccount(iid, parentId, "parent", String(untagged.id))).toBe(false);
    expect(await newsfeedPostVisibleToAccount(iid, parentId, "parent", String(unrelated.id))).toBe(false);
  });

  it("scopes a staff member to posts tagged in an assigned classroom", async () => {
    const staffId = await makeStaffAccount([preschoolId]);
    const toddlerPost = await createNewsfeedPost({
      instituteId: iid,
      accountId: ownerId,
      body: "Toddlers photo",
      tagChildIds: [ellaId],
    });
    const preschoolPost = await createNewsfeedPost({
      instituteId: iid,
      accountId: ownerId,
      body: "Preschool photo",
      tagChildIds: [leoId],
    });
    const untagged = await createNewsfeedPost({ instituteId: iid, accountId: ownerId, body: "Center note" });
    expect(await newsfeedPostVisibleToAccount(iid, staffId, "staff", String(preschoolPost.id))).toBe(true);
    expect(await newsfeedPostVisibleToAccount(iid, staffId, "staff", String(toddlerPost.id))).toBe(false);
    expect(await newsfeedPostVisibleToAccount(iid, staffId, "staff", String(untagged.id))).toBe(false);
  });

  it("refuses a parent's like and comment on a post they cannot see", async () => {
    const post = await createNewsfeedPost({ instituteId: iid, accountId: ownerId, body: "Center note" });
    signIn(parentId, "parent", "parent@example.test");
    const { toggleLikeAction, commentAction } = await import("@/lib/actions");

    const likeForm = new FormData();
    likeForm.set("postId", String(post.id));
    const likeTarget = await redirectTargetOf(() => toggleLikeAction(likeForm));
    expect(likeTarget).toContain("likeError=forbidden");

    const commentForm = new FormData();
    commentForm.set("postId", String(post.id));
    commentForm.set("body", "Sneaky comment");
    const commentTarget = await redirectTargetOf(() => commentAction(commentForm));
    expect(commentTarget).toContain("commentError=forbidden");

    expect(await count("newsfeed_like", "post_id = ?", String(post.id))).toBe(0);
    expect(await count("newsfeed_comment", "post_id = ?", String(post.id))).toBe(0);
  });

  it("refuses a like on a foreign-tenant post even for an owner", async () => {
    const { toggleLikeAction } = await import("@/lib/actions");
    const form = new FormData();
    form.set("postId", foreignPostId);
    const target = await redirectTargetOf(() => toggleLikeAction(form));
    expect(target).toContain("likeError=forbidden");
    expect(await count("newsfeed_like", "post_id = ?", foreignPostId)).toBe(0);
  });

  it("keeps the existing visible-post like and comment flows working", async () => {
    const post = await createNewsfeedPost({
      instituteId: iid,
      accountId: ownerId,
      body: "For Ella",
      tagChildIds: [ellaId],
    });
    signIn(parentId, "parent", "parent@example.test");
    const { toggleLikeAction, commentAction } = await import("@/lib/actions");

    const likeForm = new FormData();
    likeForm.set("postId", String(post.id));
    expect(await redirectTargetOf(() => toggleLikeAction(likeForm))).toBe("/portal/newsfeed");
    expect(await count("newsfeed_like", "post_id = ? AND account_id = ?", String(post.id), parentId)).toBe(1);

    const commentForm = new FormData();
    commentForm.set("postId", String(post.id));
    commentForm.set("body", "Lovely");
    expect(await redirectTargetOf(() => commentAction(commentForm))).toBe("/portal/newsfeed");
    expect(await count("newsfeed_comment", "post_id = ? AND account_id = ?", String(post.id), parentId)).toBe(1);
  });
});

describe("KID-2535 F-04: presign entity authorization", () => {
  it("issues a child-photo ticket for an in-scope admin and encodes the entity", async () => {
    const { POST } = await import("@/app/api/media/presign/route");
    const res = await POST(
      new NextRequest("https://staging.kiddyapp.net/api/media/presign", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: `kiddy_sess=${sessionCookie.value}` },
        body: JSON.stringify({
          purpose: "photo",
          entityType: "child",
          entityId: ellaId,
          contentType: "image/jpeg",
          size: 10_000,
        }),
      })
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as { ref: string };
    expect(json.ref.startsWith(`r2-private:photos/${iid}/child/${ellaId}/`)).toBe(true);
  });

  it("refuses a child-photo ticket for another daycare's child", async () => {
    const { POST } = await import("@/app/api/media/presign/route");
    const res = await POST(
      new NextRequest("https://staging.kiddyapp.net/api/media/presign", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: `kiddy_sess=${sessionCookie.value}` },
        body: JSON.stringify({
          purpose: "photo",
          entityType: "child",
          entityId: foreignChildId,
          contentType: "image/jpeg",
          size: 10_000,
        }),
      })
    );
    expect(res.status).toBe(403);
    const json = (await res.json()) as { error: { code: string } };
    expect(json.error.code).toBe("forbidden");
  });

  it("grants a parent a child-photo ticket only on their own child, and refuses an out-of-room staff member", async () => {
    const { POST } = await import("@/app/api/media/presign/route");
    signIn(parentId, "parent", "parent@example.test");
    // KID-2650: a full parent presigns their own child's photo (the parent
    // surface's photo form rides the shared presigned path now).
    const ownRes = await POST(
      new NextRequest("https://staging.kiddyapp.net/api/media/presign", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: `kiddy_sess=${sessionCookie.value}` },
        body: JSON.stringify({
          purpose: "photo",
          entityType: "child",
          entityId: ellaId,
          contentType: "image/jpeg",
          size: 10_000,
        }),
      })
    );
    expect(ownRes.status).toBe(200);

    // An unlinked child in the same tenant stays refused.
    const unlinkedRes = await POST(
      new NextRequest("https://staging.kiddyapp.net/api/media/presign", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: `kiddy_sess=${sessionCookie.value}` },
        body: JSON.stringify({
          purpose: "photo",
          entityType: "child",
          entityId: otherChildId,
          contentType: "image/jpeg",
          size: 10_000,
        }),
      })
    );
    expect(unlinkedRes.status).toBe(403);

    const staffId = await makeStaffAccount([preschoolId]);
    signIn(staffId, "staff", "scoped@example.test");
    const staffRes = await POST(
      new NextRequest("https://staging.kiddyapp.net/api/media/presign", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: `kiddy_sess=${sessionCookie.value}` },
        body: JSON.stringify({
          purpose: "photo",
          entityType: "child",
          entityId: ellaId,
          contentType: "image/jpeg",
          size: 10_000,
        }),
      })
    );
    expect(staffRes.status).toBe(403);
  });

  it("refuses a room-photo ticket to a non-admin", async () => {
    const { POST } = await import("@/app/api/media/presign/route");
    const staffId = await makeStaffAccount([preschoolId]);
    signIn(staffId, "staff", "scoped@example.test");
    const res = await POST(
      new NextRequest("https://staging.kiddyapp.net/api/media/presign", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: `kiddy_sess=${sessionCookie.value}` },
        body: JSON.stringify({
          purpose: "photo",
          entityType: "room",
          entityId: preschoolId,
          contentType: "image/jpeg",
          size: 10_000,
        }),
      })
    );
    expect(res.status).toBe(403);
  });

  it("requires an entity for an entity-scoped purpose and rejects one elsewhere", async () => {
    const { POST } = await import("@/app/api/media/presign/route");
    const missing = await POST(
      new NextRequest("https://staging.kiddyapp.net/api/media/presign", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: `kiddy_sess=${sessionCookie.value}` },
        body: JSON.stringify({ purpose: "photo", contentType: "image/jpeg", size: 10_000 }),
      })
    );
    expect(missing.status).toBe(400);

    const stray = await POST(
      new NextRequest("https://staging.kiddyapp.net/api/media/presign", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: `kiddy_sess=${sessionCookie.value}` },
        body: JSON.stringify({
          purpose: "newsfeed",
          entityType: "child",
          entityId: ellaId,
          contentType: "image/jpeg",
          size: 10_000,
        }),
      })
    );
    expect(stray.status).toBe(400);
  });
});

describe("KID-2535 F-08: finalize binds the key to the written entity", () => {
  it("rejects a REF minted for one child when the action writes another", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => headOk()));
    const before = await queryGet("SELECT photo_url FROM child WHERE id = ?", leoId);
    const { uploadPhotoAction } = await import("@/lib/actions");
    const form = new FormData();
    form.set("entityType", "child");
    form.set("entityId", leoId);
    form.set("fileRef", `r2-private:photos/${iid}/child/${ellaId}/photo-1234-stolen.jpg`);
    const target = await redirectTargetOf(() => uploadPhotoAction(form));
    expect(target).toContain("/portal/children/");
    const after = await queryGet("SELECT photo_url FROM child WHERE id = ?", leoId);
    expect(after?.photo_url ?? null).toBe(before?.photo_url ?? null);
  });

  it("accepts a REF that matches the written child and records it", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => headOk()));
    const ref = `r2-private:photos/${iid}/child/${leoId}/photo-1234-good.jpg`;
    const { uploadPhotoAction } = await import("@/lib/actions");
    const form = new FormData();
    form.set("entityType", "child");
    form.set("entityId", leoId);
    form.set("fileRef", ref);
    const target = await redirectTargetOf(() => uploadPhotoAction(form));
    expect(target).toBe(`/portal/children/${leoId}`);
    const after = await queryGet("SELECT photo_url FROM child WHERE id = ?", leoId);
    expect(after?.photo_url).toBe(ref);
  });
});
