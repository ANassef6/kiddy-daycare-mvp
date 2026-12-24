import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const sessionCookie = { value: "" };
vi.mock("next/headers", () => ({
  cookies: () => ({
    get: (name: string) => (name === "kiddy_sess" && sessionCookie.value ? { value: sessionCookie.value } : undefined),
  }),
  headers: () =>
    new Headers(
      sessionCookie.value ? { cookie: `kiddy_sess=${encodeURIComponent(sessionCookie.value)}` } : undefined
    ),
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

import { createSessionToken } from "@/lib/auth";
import { queryGet, queryRun } from "@/lib/db";
import { createNewsfeedPost } from "@/lib/store";
import { dictionaries, getDictionary, keysOf, tr } from "@/lib/i18n";
import { clampLongText, LONG_TEXT_DISPLAY_LIMIT } from "@/lib/text-clamp";
import ExpandableText from "@/components/ExpandableText";
import { seedFixture } from "../helpers";

let iid: string;
let ownerId: string;
let ownerEmail: string;

function signIn(accountId: string, role: string, email: string): void {
  sessionCookie.value = createSessionToken({ accountId, role, email, emailConfirmed: true });
}

beforeEach(async () => {
  sessionCookie.value = "";
  await seedFixture();
  iid = String((await queryGet("SELECT id FROM institute LIMIT 1"))!.id);
  const owner = await queryGet("SELECT id, email FROM account WHERE role = 'owner' LIMIT 1");
  ownerId = String(owner!.id);
  ownerEmail = String(owner!.email);
});

describe("KID-2620: long-text clamp helper", () => {
  it("leaves short text untouched", () => {
    const result = clampLongText("A short update", 20);
    expect(result.truncated).toBe(false);
    expect(result.clamped).toBe("A short update");
  });

  it("clamps text above the limit and appends an ellipsis", () => {
    const long = "Children spent the morning painting autumn leaves and singing together. ".repeat(6).trim();
    const result = clampLongText(long);
    expect(result.truncated).toBe(true);
    expect(result.clamped.length).toBeLessThanOrEqual(LONG_TEXT_DISPLAY_LIMIT + 1);
    expect(result.clamped.endsWith("…")).toBe(true);
    expect(long.startsWith(result.clamped.slice(0, -1))).toBe(true);
  });

  it("clamps long Arabic text without breaking the limit", () => {
    const long = "قضى الأطفال الصباح في الرسم والغناء معًا ثم لعبوا في الحديقة. ".repeat(8).trim();
    const result = clampLongText(long, 80);
    expect(result.truncated).toBe(true);
    expect(result.clamped.endsWith("…")).toBe(true);
    expect(result.clamped.length).toBeLessThanOrEqual(81);
  });
});

describe("KID-2620: ExpandableText component", () => {
  const long = "This is a deliberately long newsfeed post body that should be clamped for display. ".repeat(4).trim();

  it("shows the clamped text and a See more control for over-limit text", () => {
    const html = renderToStaticMarkup(
      <ExpandableText text={long} seeMore="See more" seeLess="See less" />
    );
    expect(html).toContain("See more");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("See less");
    expect(html).toContain("…");
    expect(html).not.toContain(long);
  });

  it("renders the full text and See less when expanded", () => {
    const html = renderToStaticMarkup(
      <ExpandableText text={long} seeMore="See more" seeLess="See less" defaultExpanded />
    );
    expect(html).toContain(long);
    expect(html).toContain("See less");
    expect(html).toContain('aria-expanded="true"');
    expect(html).not.toContain("See more");
  });

  it("does not add a control for short text", () => {
    const html = renderToStaticMarkup(
      <ExpandableText text="Short post" seeMore="See more" seeLess="See less" />
    );
    expect(html).toContain("Short post");
    expect(html).not.toContain("See more");
    expect(html).not.toContain("button");
  });

  it("uses the Arabic labels when rendered for Arabic", () => {
    const ar = getDictionary("ar");
    const html = renderToStaticMarkup(
      <ExpandableText
        text={long}
        seeMore={tr(ar, "common.seeMore")}
        seeLess={tr(ar, "common.seeLess")}
      />
    );
    expect(html).toContain("عرض المزيد");
    expect(html).not.toContain("See more");
  });
});

describe("KID-2620: EN and AR dictionary parity", () => {
  it("defines See more / See less in both locales at the same keys", () => {
    const en = getDictionary("en");
    const ar = getDictionary("ar");
    expect(tr(en, "common.seeMore")).toBe("See more");
    expect(tr(en, "common.seeLess")).toBe("See less");
    expect(tr(ar, "common.seeMore")).toBe("عرض المزيد");
    expect(tr(ar, "common.seeLess")).toBe("عرض أقل");
    const enKeys = new Set(keysOf(dictionaries.en));
    const arKeys = new Set(keysOf(dictionaries.ar));
    expect(enKeys.has("common.seeMore")).toBe(true);
    expect(arKeys.has("common.seeMore")).toBe(true);
    expect(enKeys.has("common.seeLess")).toBe(true);
    expect(arKeys.has("common.seeLess")).toBe(true);
  });
});

describe("KID-2620: newsfeed rendering", () => {
  it("clamps an over-limit staff newsfeed post with See more", async () => {
    const long = "Staff update: the children built a tall tower with blocks and practiced counting to twenty. ".repeat(4).trim();
    await createNewsfeedPost({ instituteId: iid, accountId: ownerId, body: long });
    signIn(ownerId, "owner", ownerEmail);
    const page = await import("@/app/portal/newsfeed/page");
    const html = renderToStaticMarkup(await page.default({ searchParams: Promise.resolve({}) }));
    expect(html).toContain("See more");
    expect(html).toContain("…");
    expect(html).not.toContain(long);
  });

  it("leaves a short staff newsfeed post unclamped", async () => {
    const short = "Short staff update";
    await createNewsfeedPost({ instituteId: iid, accountId: ownerId, body: short });
    signIn(ownerId, "owner", ownerEmail);
    const page = await import("@/app/portal/newsfeed/page");
    const html = renderToStaticMarkup(await page.default({ searchParams: Promise.resolve({}) }));
    expect(html).toContain(short);
    expect(html).not.toContain("See more");
  });

  it("clamps an over-limit parent newsfeed post and keeps short posts intact", async () => {
    const child = await queryGet("SELECT id FROM child WHERE first_name = 'Ella'");
    const long = "Parent update: we read two stories and painted pictures of our families in the garden today. ".repeat(4).trim();
    await createNewsfeedPost({
      instituteId: iid,
      accountId: ownerId,
      body: long,
      tagChildIds: [String(child!.id)],
    });
    await createNewsfeedPost({
      instituteId: iid,
      accountId: ownerId,
      body: "Short parent note",
      tagChildIds: [String(child!.id)],
    });
    const parent = await queryGet("SELECT id, email FROM account WHERE email = 'parent@example.test'");
    signIn(String(parent!.id), "parent", String(parent!.email));
    const page = await import("@/app/child/newsfeed/page");
    const html = renderToStaticMarkup(await page.default());
    expect(html).toContain("Short parent note");
    expect(html).toContain("See more");
    expect(html).not.toContain(long);
  });

  it("renders the Arabic See more label on the Arabic parent feed", async () => {
    const child = await queryGet("SELECT id FROM child WHERE first_name = 'Ella'");
    const long = "تحديث للأهالي: قرأنا قصتين ورسمنا صورًا لعائلاتنا في الحديقة اليوم. ".repeat(8).trim();
    await createNewsfeedPost({
      instituteId: iid,
      accountId: ownerId,
      body: long,
      tagChildIds: [String(child!.id)],
    });
    const parent = await queryGet("SELECT id, email FROM account WHERE email = 'parent@example.test'");
    await queryRun("UPDATE account SET language = 'ar' WHERE id = ?", parent!.id);
    signIn(String(parent!.id), "parent", String(parent!.email));
    const page = await import("@/app/child/newsfeed/page");
    const html = renderToStaticMarkup(await page.default());
    expect(html).toContain("عرض المزيد");
    expect(html).not.toContain("See more");
  });
});
