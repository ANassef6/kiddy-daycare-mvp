// KID-2661: a PAID invoice with a payment_link must never offer an active
// "Pay with Instapay" button.
//
// Pre-fix, app/child/[id]/page.tsx rendered the button whenever
// b.payment_link existed regardless of b.status, so a paid invoice (proof
// uploads never move status; the admin status control is the only writer)
// still offered a live pay link. The admin billing table
// (app/portal/children/[id]/billing) had the same unguarded pattern; the
// account-billing surface already guarded on status (KID-737).
//
// Pinned here:
//   1. Parent child page — a paid invoice with a payment_link renders NO
//      pay button and NO href to the link; the paid badge stays.
//   2. Parent child page — a pending invoice with a payment_link keeps the
//      button and its href (behavior unchanged).
//   3. Admin child billing table — paid + link renders the "—" placeholder;
//      pending + link renders the link.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

// --- request-scope mock (kid489 pattern): pages read the Cookie header for
// the session and headers() for the tenant ---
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
    get: (name: string) => (mockState.cookies[name] ? { name, value: mockState.cookies[name] } : undefined),
    set: () => undefined,
  }),
}));

// KID-1177 storage stand-in: pages resolve proof refs to signed URLs; no
// uploads happen in this suite but the helpers must exist for the pages.
const kid1177 = vi.hoisted(() => {
  const PREFIX = "kiddy-private:";
  const state = { count: 0 };
  const client = () => ({
    storage: {
      from: (bucket: string) => ({
        createSignedUrl: async (path: string) => {
          state.count += 1;
          return {
            data: { signedUrl: `https://storage.test/storage/v1/object/sign/${bucket}/${path}?token=signed-${state.count}` },
            error: null,
          };
        },
      }),
    },
  });
  const signedUrlForRef = async (ref: string): Promise<string | null> => {
    if (typeof ref !== "string" || !ref.startsWith(PREFIX)) return null;
    const got = await client().storage.from("kiddy-private").createSignedUrl(ref.slice(PREFIX.length));
    return got.data?.signedUrl ?? null;
  };
  const storageSrcFor = async (stored: string | null | undefined): Promise<string | null> => {
    const value = stored ? String(stored) : "";
    if (!value) return null;
    if (value.startsWith(PREFIX)) return signedUrlForRef(value);
    return value;
  };
  const signedUrlsForRefs = async (refs: string[]): Promise<Map<string, string | null>> => {
    const out = new Map<string, string | null>();
    for (const ref of refs) {
      const value = typeof ref === "string" ? ref : "";
      if (!value || !value.startsWith(PREFIX)) {
        out.set(value, value || null);
        continue;
      }
      out.set(value, await signedUrlForRef(value));
    }
    return out;
  };
  return { PREFIX, state, client, signedUrlForRef, storageSrcFor, signedUrlsForRefs };
});
vi.mock("@/lib/storage", () => ({
  ...kid1177,
  storageAdminConfigured: () => true,
  getStorageAdmin: kid1177.client,
  PRIVATE_BUCKET: "kiddy-private",
  PUBLIC_BUCKET: "kiddy-public",
  PRIVATE_REF_PREFIX: kid1177.PREFIX,
  privateRef: (path: string) => `kiddy-private:${path}`,
  publicUrl: async (path: string) => `https://storage.test/kiddy-public/${path}`,
  uploadPrivateObject: async () => null,
  uploadPublicObject: async (path: string) => `https://storage.test/kiddy-public/${path}`,
  isR2PrivateRef: () => false,
  headPrivateObject: async () => null,
  deletePrivateObject: async () => undefined,
  signedPrivateUpload: async () => null,
  isPrivateRef: (value: unknown) => typeof value === "string" && value.startsWith(kid1177.PREFIX),
  privateRefPath: (value: string) => value.slice(kid1177.PREFIX.length),
  signedUrlForRef: kid1177.signedUrlForRef,
  storageSrcFor: kid1177.storageSrcFor,
  signedUrlsForRefs: kid1177.signedUrlsForRefs,
  SIGNED_URL_TTL_SECONDS: 3600,
}));

import * as store from "@/lib/store";
import { createSessionToken } from "@/lib/auth";
import { dictionaries } from "@/lib/i18n";
import { queryGet } from "@/lib/db";
import { seedFixture } from "../helpers";

const PAY_LINK = "https://instapay.example.test/pay/kid2661";
const PAY_BUTTON = String(dictionaries.en.child.payWithInstapay);

let sunshineIid: string;
let sunshineChildId: string;
let sunshineAdminId: string;
let parentId: string;

function sessionCookieFor(accountId: string, role: string, email: string): void {
  const token = createSessionToken({ accountId, role, email, emailConfirmed: true });
  mockState.cookies = { kiddy_sess: token };
  mockState.cookie = `kiddy_sess=${token}`;
}

async function createInvoice(description: string, opts?: { status?: string; paymentLink?: string }): Promise<any> {
  return store.createChildBilling({
    childId: sunshineChildId,
    instituteId: sunshineIid,
    description,
    amountCents: 120000,
    status: opts?.status,
    paymentLink: opts?.paymentLink,
  });
}

async function renderParentChildPage(): Promise<string> {
  const { default: ParentPage } = await import("@/app/child/[id]/page");
  return renderToStaticMarkup(
    await ParentPage({ params: Promise.resolve({ id: sunshineChildId }), searchParams: Promise.resolve({}) })
  );
}

async function renderAdminBillingPage(): Promise<string> {
  const { default: AdminBillingPage } = await import("@/app/portal/children/[id]/billing/page");
  return renderToStaticMarkup(
    await AdminBillingPage({ params: Promise.resolve({ id: sunshineChildId }) })
  );
}

beforeEach(async () => {
  mockState.cookie = "";
  mockState.host = "";
  mockState.cookies = {};
  await seedFixture();
  sunshineIid = String((await queryGet("SELECT id FROM institute LIMIT 1"))!.id);
  sunshineChildId = String((await queryGet("SELECT id FROM child LIMIT 1"))!.id);
  sunshineAdminId = String((await queryGet("SELECT id FROM account WHERE email = 'trois4ever+admin@gmail.com'"))!.id);
  parentId = String((await queryGet("SELECT id FROM account WHERE email = 'parent@example.test'"))!.id);
});

describe("KID-2661: the parent child page hides the pay button for a paid invoice", () => {
  it("a paid invoice with a payment_link renders NO active pay button; the paid badge stays", async () => {
    await createInvoice("Kid2661 settled fees", { status: "paid", paymentLink: PAY_LINK });
    sessionCookieFor(parentId, "parent", "parent@example.test");
    const html = await renderParentChildPage();
    expect(html).toContain("Kid2661 settled fees");
    expect(html).not.toContain(PAY_BUTTON);
    expect(html).not.toContain(PAY_LINK);
    // The paid badge must remain visible on the same row.
    expect(html).toContain(">paid</span>");
  });

  it("a pending invoice with a payment_link keeps the button and its href", async () => {
    await createInvoice("Kid2661 pending fees", { status: "pending", paymentLink: PAY_LINK });
    sessionCookieFor(parentId, "parent", "parent@example.test");
    const html = await renderParentChildPage();
    expect(html).toContain(PAY_BUTTON);
    expect(html).toContain(`href="${PAY_LINK}"`);
  });
});

describe("KID-2661: the admin child billing table is consistent", () => {
  it("a paid invoice with a payment_link shows the placeholder, not the link", async () => {
    await createInvoice("Kid2661 admin settled fees", { status: "paid", paymentLink: PAY_LINK });
    sessionCookieFor(sunshineAdminId, "owner", "trois4ever+admin@gmail.com");
    const html = await renderAdminBillingPage();
    expect(html).toContain("Kid2661 admin settled fees");
    expect(html).not.toContain(`href="${PAY_LINK}"`);
    expect(html).not.toContain(`>${PAY_BUTTON}</a>`);
  });

  it("a pending invoice with a payment_link keeps the link", async () => {
    await createInvoice("Kid2661 admin pending fees", { status: "pending", paymentLink: PAY_LINK });
    sessionCookieFor(sunshineAdminId, "owner", "trois4ever+admin@gmail.com");
    const html = await renderAdminBillingPage();
    expect(html).toContain(`href="${PAY_LINK}"`);
    expect(html).toContain(PAY_BUTTON);
  });
});
