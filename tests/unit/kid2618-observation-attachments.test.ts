// KID-2618: observation attachments (photos/videos/files) upload end to end
// without the Next server-action body limit error page, and a browser push
// subscription can heal missing server rows / stale VAPID keys.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createSessionToken } from "@/lib/auth";
import { queryGet } from "@/lib/db";
import { seedFixture, mustGet } from "../helpers";
import {
  MAX_OBSERVATION_ATTACHMENT_BYTES,
  MAX_VIDEO_UPLOAD_BYTES,
} from "@/lib/media-limits";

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
  R2_ACCOUNT_ID: "acct-kid2618",
  R2_ACCESS_KEY_ID: "key-kid2618",
  R2_SECRET_ACCESS_KEY: "secret-kid2618-placeholder",
  R2_BUCKET: "kiddy-media-kid2618",
};

function setR2() {
  for (const [key, value] of Object.entries(R2_ENV)) process.env[key] = value;
}
function clearR2() {
  for (const key of Object.keys(R2_ENV)) delete process.env[key];
  delete process.env.R2_ENDPOINT;
}

function headResponse(size: number, contentType: string) {
  return new Response(null, {
    status: 200,
    headers: { "content-length": String(size), "content-type": contentType },
  });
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

let iid = "";
let childId = "";
let ownerId = "";

beforeEach(async () => {
  vi.resetModules();
  clearR2();
  await seedFixture();
  iid = String((await mustGet("SELECT id FROM institute LIMIT 1")).id);
  childId = String((await mustGet("SELECT id FROM child WHERE first_name = 'Ella'")).id);
  ownerId = String((await mustGet("SELECT id FROM account WHERE role = 'owner'")).id);
  sessionCookie.value = createSessionToken({
    accountId: ownerId,
    role: "owner",
    email: "trois4ever+admin@gmail.com",
    accountConfirmed: true,
  } as never);
});

afterEach(() => {
  clearR2();
  vi.unstubAllGlobals();
});

describe("KID-2618 observation upload purpose", () => {
  it("accepts photos, videos and documents with the 4 MB / 30 MB caps", async () => {
    const m = await import("@/lib/media-upload");
    expect(
      m.validateUploadIntent({ purpose: "observation", contentType: "image/jpeg", size: 1000 })
    ).toMatchObject({ ok: true, ext: "jpg" });
    expect(
      m.validateUploadIntent({ purpose: "observation", contentType: "video/mp4", size: 1000 })
    ).toMatchObject({ ok: true, ext: "mp4" });
    expect(
      m.validateUploadIntent({ purpose: "observation", contentType: "application/pdf", size: 1000 })
    ).toMatchObject({ ok: true, ext: "pdf" });
    expect(
      m.validateUploadIntent({
        purpose: "observation",
        contentType: "video/mp4",
        size: MAX_VIDEO_UPLOAD_BYTES,
      })
    ).toMatchObject({ ok: true, ext: "mp4" });
    expect(
      m.validateUploadIntent({
        purpose: "observation",
        contentType: "video/mp4",
        size: MAX_VIDEO_UPLOAD_BYTES + 1,
      })
    ).toEqual({ ok: false, code: "size" });
    expect(
      m.validateUploadIntent({
        purpose: "observation",
        contentType: "image/jpeg",
        size: MAX_OBSERVATION_ATTACHMENT_BYTES + 1,
      })
    ).toEqual({ ok: false, code: "size" });
  });

  it("scopes the key to the observations folder and tenant", async () => {
    const m = await import("@/lib/media-upload");
    const key = m.uploadKeyFor(
      { purpose: "observation", contentType: "video/mp4", size: 1000 },
      "inst-1",
      "mp4",
      "uuid-1"
    );
    expect(key).toBe("observations/inst-1/uuid-1.mp4");
  });

  it("registers observation as a tenant-only entity requirement", async () => {
    const authz = await import("@/lib/media-authz");
    expect(authz.uploadEntityRequirement("observation")).toEqual({
      entityTypes: [],
      entityScoped: false,
    });
  });
});

describe("KID-2618 createObservationAction attachments", () => {
  it("stores a direct-upload video REF on the observation row", async () => {
    setR2();
    vi.stubGlobal("fetch", vi.fn(async () => headResponse(2 * 1024 * 1024, "video/mp4")));
    const ref = `r2-private:observations/${iid}/clip-uuid.mp4`;
    const { createObservationAction } = await import("@/lib/actions");
    const before = Number((await mustGet("SELECT COUNT(*) c FROM learning_observation")).c);
    const form = new FormData();
    form.set("childId", childId);
    form.set("body", "KID-2618 direct video observation");
    form.set("kind", "observation");
    form.set("attachmentsRef", ref);
    form.set("attachmentsName", "clip.mp4");
    const target = await redirectTargetOf(() => createObservationAction(form));
    expect(target).toBe("/portal/learning");
    const after = Number((await mustGet("SELECT COUNT(*) c FROM learning_observation")).c);
    expect(after).toBe(before + 1);
    const row = await queryGet(
      "SELECT id, attachments FROM learning_observation WHERE body = ?",
      "KID-2618 direct video observation"
    );
    expect(row?.attachments).toBeTruthy();
    const { parseObservationAttachments } = await import("@/lib/observation-attachments");
    expect(parseObservationAttachments(row?.attachments)).toEqual([
      { ref, name: "clip.mp4", kind: "video" },
    ]);
  });

  it("refuses a REF minted for another purpose/folder and writes nothing", async () => {
    setR2();
    vi.stubGlobal("fetch", vi.fn(async () => headResponse(1000, "image/jpeg")));
    const { createObservationAction } = await import("@/lib/actions");
    const before = Number((await mustGet("SELECT COUNT(*) c FROM learning_observation")).c);
    const form = new FormData();
    form.set("childId", childId);
    form.set("body", "KID-2618 foreign folder");
    form.set("attachmentsRef", `r2-private:events/${iid}/foreign.jpg`);
    form.set("attachmentsName", "foreign.jpg");
    const target = await redirectTargetOf(() => createObservationAction(form));
    expect(target).toContain("error=observationAttachment");
    const after = Number((await mustGet("SELECT COUNT(*) c FROM learning_observation")).c);
    expect(after).toBe(before);
  });

  it("accepts a multipart fallback image and stores it as a data ref in dev", async () => {
    const { createObservationAction } = await import("@/lib/actions");
    const form = new FormData();
    form.set("childId", childId);
    form.set("body", "KID-2618 fallback image");
    form.set(
      "attachments",
      new File([Buffer.from("jpeg-bytes")], "photo.jpg", { type: "image/jpeg" })
    );
    const target = await redirectTargetOf(() => createObservationAction(form));
    expect(target).toBe("/portal/learning");
    const row = await queryGet(
      "SELECT attachments FROM learning_observation WHERE body = ?",
      "KID-2618 fallback image"
    );
    const { parseObservationAttachments } = await import("@/lib/observation-attachments");
    const attachments = parseObservationAttachments(row?.attachments);
    expect(attachments).toHaveLength(1);
    expect(attachments[0].name).toBe("photo.jpg");
    expect(attachments[0].kind).toBe("image");
    expect(attachments[0].ref).toMatch(/^data:image\/jpeg;base64,/);
  });
});

describe("KID-2618 client and page wiring", () => {
  const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

  it("wraps the observation modal in the media pipeline with the observation purpose", () => {
    const modal = read("components/ObservationModal.tsx");
    expect(modal).toContain("MediaUploadForm");
    expect(modal).toContain('directUpload={{ purpose: "observation", fileField: "attachments" }}');
    expect(modal).toContain("MAX_VIDEO_UPLOAD_BYTES");
  });

  it("prevents the >6 MB multipart fallback that replaced the page with the error boundary", () => {
    const prep = read("lib/media-prepare-client.ts");
    expect(prep).toContain("MAX_SERVER_ACTION_FALLBACK_BYTES");
    expect(prep).toContain("if (file.size > MAX_SERVER_ACTION_FALLBACK_BYTES)");
  });

  it("renders signed observation attachments on parent, learning and child pages", () => {
    for (const page of [
      "app/child/learning/page.tsx",
      "app/portal/learning/page.tsx",
      "app/portal/children/[id]/development/page.tsx",
      "app/portal/children/[id]/page.tsx",
    ]) {
      const src = read(page);
      expect(src, page).toContain("ObservationAttachments");
      expect(src, page).toContain("signedUrlsForRefs");
    }
  });

  it("re-syncs an existing browser subscription and flags a stale VAPID key", () => {
    const card = read("components/PushNotificationsCard.tsx");
    expect(card).toContain("pushKeyMatches");
    expect(card).toContain("syncPushSubscription(existing)");
    expect(card).toContain('setState("stale")');
    const register = read("components/ServiceWorkerRegister.tsx");
    expect(register).toContain("syncPushSubscription(sub)");
    expect(register).toContain("pushKeyMatches(sub, publicKey)");
    const client = read("lib/push-client.ts");
    expect(client).toContain("subscription.options?.applicationServerKey");
    expect(client).toContain('fetch("/api/push/subscribe"');
  });
});
