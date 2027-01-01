// KID-2650 — parent child-photo and payment-proof uploads no longer fail
// silently for large files.
//
// Pins the three pieces the fix stands on:
//   * the parent surface's photo + proof forms are wrapped in the shared
//     MediaUploadForm (client resize + presigned R2 PUT) instead of posting
//     raw multipart bodies that die inside the 6 MB server-action limit;
//   * a full parent may presign and finalize their OWN child's photo while
//     the center's child-data toggle is ON — the same gate the multipart
//     fallback enforces (family/pickup links, foreign children and the
//     toggle-OFF case stay refused);
//   * uploadOwnChildPhotoAction accepts the presigned REF and keeps the
//     validated multipart file as the fallback.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { createSessionToken } from "@/lib/auth";
import { queryRun } from "@/lib/db";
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
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

const R2_ENV = {
  R2_ACCOUNT_ID: "acct-unittest",
  R2_ACCESS_KEY_ID: "key-unittest",
  R2_SECRET_ACCESS_KEY: "secret-unittest-placeholder",
  R2_BUCKET: "kiddy-media-unittest",
};

function setR2() {
  for (const [key, value] of Object.entries(R2_ENV)) process.env[key] = value;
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

async function signInAs(accountId: string, role: string, email: string) {
  sessionCookie.value = createSessionToken({
    accountId,
    role,
    email,
    accountConfirmed: true,
  } as never);
}

async function parentSession() {
  const parent = await mustGet("SELECT id, email FROM account WHERE role = 'parent' LIMIT 1");
  await signInAs(String(parent.id), "parent", String(parent.email));
  return parent;
}

describe("KID-2650: the parent surface rides the shared media pipeline", () => {
  const page = readFileSync("app/child/[id]/page.tsx", "utf8");

  it("wraps the parent child-photo upload in MediaUploadForm with a child presign", () => {
    expect(page).toContain("MediaUploadForm");
    expect(page).toContain('directUpload={{ purpose: "photo", entityType: "child", entityId: String(child.id) }}');
    expect(page).toContain("action={uploadOwnChildPhotoAction}");
  });

  it("wraps the payment-proof upload with the proof presign", () => {
    expect(page).toContain('directUpload={{ purpose: "proof", entityType: "billing", entityId: String(b.id) }}');
    expect(page).toContain("action={uploadPaymentProofAction}");
    expect(page).toContain("MAX_PAYMENT_PROOF_BYTES");
  });
});

describe("KID-2650: a full parent may presign their own child's photo", () => {
  beforeEach(async () => {
    await seedFixture();
    setR2();
  });

  it("authorizes a parent-family link while the child-data toggle is ON", async () => {
    const parent = await parentSession();
    const iid = String((await mustGet("SELECT id FROM institute LIMIT 1")).id);
    const child = await mustGet("SELECT id FROM child LIMIT 1");
    const { authorizeUploadEntity } = await import("@/lib/media-authz");
    const authz = await authorizeUploadEntity({
      purpose: "photo",
      instituteId: iid,
      entityType: "child",
      entityId: String(child.id),
      actor: { accountId: String(parent.id), role: "parent" },
    });
    expect(authz.ok).toBe(true);
  });

  it("refuses a family (view-only) link", async () => {
    const parent = await parentSession();
    const iid = String((await mustGet("SELECT id FROM institute LIMIT 1")).id);
    const child = await mustGet("SELECT id FROM child LIMIT 1");
    await queryRun(
      "UPDATE family_member SET role = 'family' WHERE account_id = ? AND child_id = ?",
      String(parent.id),
      String(child.id)
    );
    const { authorizeUploadEntity } = await import("@/lib/media-authz");
    const authz = await authorizeUploadEntity({
      purpose: "photo",
      instituteId: iid,
      entityType: "child",
      entityId: String(child.id),
      actor: { accountId: String(parent.id), role: "parent" },
    });
    expect(authz.ok).toBe(false);
  });

  it("refuses a child outside the caller's family link", async () => {
    const parent = await parentSession();
    const iid = String((await mustGet("SELECT id FROM institute LIMIT 1")).id);
    const { createChild } = await import("@/lib/store");
    const child = await createChild({
      instituteId: iid,
      firstName: "Other",
      lastName: "Family",
      bypassLimits: true,
    });
    const { authorizeUploadEntity } = await import("@/lib/media-authz");
    const authz = await authorizeUploadEntity({
      purpose: "photo",
      instituteId: iid,
      entityType: "child",
      entityId: String(child.id),
      actor: { accountId: String(parent.id), role: "parent" },
    });
    expect(authz.ok).toBe(false);
  });

  it("refuses a child in another tenant even with a family link", async () => {
    const parent = await parentSession();
    const iid = String((await mustGet("SELECT id FROM institute LIMIT 1")).id);
    const child = await mustGet("SELECT id FROM child LIMIT 1");
    const { authorizeUploadEntity } = await import("@/lib/media-authz");
    const authz = await authorizeUploadEntity({
      purpose: "photo",
      instituteId: "other-institute-unittest",
      entityType: "child",
      entityId: String(child.id),
      actor: { accountId: String(parent.id), role: "parent" },
    });
    expect(authz.ok).toBe(false);
  });
});

describe("KID-2650: uploadOwnChildPhotoAction consumes the presigned REF", () => {
  beforeEach(async () => {
    await seedFixture();
    setR2();
  });

  function stubHead(contentType: string) {
    return vi.fn(async () =>
      new Response(null, {
        status: 200,
        headers: { "content-length": "1024", "content-type": contentType },
      })
    );
  }

  it("saves the direct-upload REF and writes the audit trail", async () => {
    const parent = await parentSession();
    const iid = String((await mustGet("SELECT id FROM institute LIMIT 1")).id);
    const child = await mustGet("SELECT id, photo_url FROM child LIMIT 1");
    const upload = await import("@/lib/media-upload");
    const ticket = await upload.presignMediaUpload(
      {
        purpose: "photo",
        entityType: "child",
        entityId: String(child.id),
        contentType: "image/webp",
        size: 1024,
      },
      iid
    );
    expect(ticket.ok).toBe(true);
    if (!ticket.ok) return;
    const fetchMock = stubHead("image/webp");
    vi.stubGlobal("fetch", fetchMock);

    const form = new FormData();
    form.set("childId", String(child.id));
    form.set("fileRef", ticket.ref);
    const { uploadOwnChildPhotoAction } = await import("@/lib/actions");
    const target = await redirectTargetOf(() => uploadOwnChildPhotoAction(form));
    expect(target).toBe(`/child/${String(child.id)}?saved=childPhoto`);

    const after = await mustGet("SELECT photo_url FROM child WHERE id = ?", String(child.id));
    expect(String(after.photo_url)).toBe(ticket.ref);
    const audit = await mustGet(
      "SELECT actor_account_id FROM audit_event WHERE entity_type = 'child' AND entity_id = ? AND summary = 'Parent changed the child''s photo' ORDER BY created_at DESC LIMIT 1",
      String(child.id)
    );
    expect(String(audit.actor_account_id)).toBe(String(parent.id));
    vi.unstubAllGlobals();
  });

  it("keeps the multipart file path as the fallback", async () => {
    await parentSession();
    const child = await mustGet("SELECT id FROM child LIMIT 1");
    const uploadMock = vi.fn(async () => new Response("", { status: 200 }));
    vi.stubGlobal("fetch", uploadMock);
    const form = new FormData();
    form.set("childId", String(child.id));
    form.set("file", new File([new Uint8Array([137, 80, 78, 71])], "photo.png", { type: "image/png" }));
    const { uploadOwnChildPhotoAction } = await import("@/lib/actions");
    const target = await redirectTargetOf(() => uploadOwnChildPhotoAction(form));
    expect(target).toBe(`/child/${String(child.id)}?saved=childPhoto`);
    const after = await mustGet("SELECT photo_url FROM child WHERE id = ?", String(child.id));
    expect(String(after.photo_url).startsWith("r2-private:child/")).toBe(true);
    vi.unstubAllGlobals();
  });

  it("still refuses a multipart upload without a file", async () => {
    await parentSession();
    const child = await mustGet("SELECT id FROM child LIMIT 1");
    const form = new FormData();
    form.set("childId", String(child.id));
    const { uploadOwnChildPhotoAction } = await import("@/lib/actions");
    const target = await redirectTargetOf(() => uploadOwnChildPhotoAction(form));
    expect(target).toBe(`/child/${String(child.id)}?error=photoType`);
  });
});
