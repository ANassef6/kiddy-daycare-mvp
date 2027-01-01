// KID-2657: the newsfeed composer gave no success feedback and kept the typed
// text after a same-route redirect. The action now lands back on the newsfeed
// with ?posted=1 (rendered as a green banner) and fails loudly when an
// attachment arrives with an empty body instead of dropping it silently.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionToken } from "@/lib/auth";
import { queryGet } from "@/lib/db";
import { seedFixture, mustGet } from "../helpers";

const sessionCookie = { value: "" };
vi.mock("next/headers", () => ({
  cookies: () => ({ get: (name: string) => (name === "kiddy_sess" ? sessionCookie : undefined) }),
  headers: () => new Headers({ cookie: `kiddy_sess=${sessionCookie.value}` }),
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

beforeEach(async () => {
  await seedFixture();
  const owner = await mustGet("SELECT id FROM account WHERE role = 'owner'");
  sessionCookie.value = createSessionToken({
    accountId: String(owner.id),
    role: "owner",
    email: "trois4ever+admin@gmail.com",
    accountConfirmed: true,
  } as never);
});

describe("KID-2657 newsfeed publish feedback", () => {
  it("redirects back with ?posted=1 after a successful post", async () => {
    const before = Number((await mustGet("SELECT COUNT(*) c FROM newsfeed_post")).c);
    const { createNewsfeedWithAttachmentAction } = await import("@/lib/actions");
    const form = new FormData();
    form.set("body", "First day of spring!");
    const target = await redirectTargetOf(() => createNewsfeedWithAttachmentAction(form));
    expect(target).toBe("/portal/newsfeed?posted=1");
    const after = Number((await mustGet("SELECT COUNT(*) c FROM newsfeed_post")).c);
    expect(after).toBe(before + 1);
  });

  it("redirects with ?posted=1 for an attachment post too", async () => {
    const { createNewsfeedWithAttachmentAction } = await import("@/lib/actions");
    const form = new FormData();
    form.set("body", "With a data-url photo");
    form.set("attachment", new File([Buffer.from("fake-png")], "photo.png", { type: "image/png" }));
    const target = await redirectTargetOf(() => createNewsfeedWithAttachmentAction(form));
    expect(target).toBe("/portal/newsfeed?posted=1");
  });

  it("refuses an empty body with a visible error and writes no post", async () => {
    const before = Number((await mustGet("SELECT COUNT(*) c FROM newsfeed_post")).c);
    const { createNewsfeedWithAttachmentAction } = await import("@/lib/actions");
    const form = new FormData();
    form.set("body", "");
    form.set("attachment", new File([Buffer.from("fake-png")], "photo.png", { type: "image/png" }));
    const target = await redirectTargetOf(() => createNewsfeedWithAttachmentAction(form));
    expect(target).toBe("/portal/newsfeed?error=empty");
    const after = Number((await mustGet("SELECT COUNT(*) c FROM newsfeed_post")).c);
    expect(after).toBe(before);
  });
});

// Guard the page's banner wiring: the success and empty-body banners must
// render from the search params, localized through the same dict pipeline.
describe("KID-2657 page banners", () => {
  it("exposes the posted and errorEmpty labels in both locales", async () => {
    const { en, ar } = await import("@/lib/i18n");
    const enFeed = (en as any).newsfeed;
    const arFeed = (ar as any).newsfeed;
    expect(enFeed.posted).toBe("Post published.");
    expect(enFeed.errorEmpty).toBeTruthy();
    expect(arFeed.posted).toBeTruthy();
    expect(arFeed.errorEmpty).toBeTruthy();
  });

  it("keeps the existing attachment error banner param distinct", async () => {
    const { en } = await import("@/lib/i18n");
    expect((en as any).newsfeed.errorAttachment).toBeTruthy();
  });

  it("renders a green posted banner when ?posted=1 (regression)", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { default: Page } = await import("@/app/portal/newsfeed/page");
    const owner = await mustGet("SELECT id FROM account WHERE role = 'owner'");
    sessionCookie.value = createSessionToken({
      accountId: String(owner.id),
      role: "owner",
      email: "trois4ever+admin@gmail.com",
      accountConfirmed: true,
    } as never);
    const html = renderToStaticMarkup(
      await (Page as any)({ searchParams: Promise.resolve({ posted: "1" }) })
    );
    expect(html).toContain("Post published.");
  });

  it("renders the empty-body warning when ?error=empty (regression)", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { default: Page } = await import("@/app/portal/newsfeed/page");
    const html = renderToStaticMarkup(
      await (Page as any)({ searchParams: Promise.resolve({ error: "empty" }) })
    );
    expect(html).toContain("The post was not published. Write a message first.");
    expect(html).not.toContain("Post published.");
  });
});
