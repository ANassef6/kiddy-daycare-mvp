// KID-2646: the parent invite as a scannable QR code on the staff side.
//
// Pinned here:
//   1. Link encoding — the QR target is the EXISTING activation deep link
//      (`/register?code=...&email=...&name=...`, public origin, KID-119), not
//      a new route or a new token format. No origin / no usable code → no QR,
//      never a localhost or empty-code QR.
//   2. The rendered SVG really encodes that link: the dark-module matrix
//      reconstructed from the SVG path equals the matrix `qrcode` produces
//      for the same URL — a wrong or stale URL would draw a different code.
//   3. Scannability basics: level-M error correction and a 2-module quiet
//      zone (viewBox = modules + 4) with a white background path.
//   4. The activation path is untouched end-to-end: a parent who scans and
//      submits the code the link carries activates through registerAction —
//      the invite row flips to `accepted`, the parent account is created and
//      family-linked, and a replayed code is refused.

process.env.TZ = "UTC";

import { beforeEach, describe, expect, it, vi } from "vitest";
import QRCodeLib from "qrcode";

const sessionCookie = { value: "" };
vi.mock("next/headers", () => ({
  cookies: () => ({
    get: (name: string) => (name === "kiddy_sess" ? sessionCookie : undefined),
    set: () => {},
  }),
  headers: () => new Headers(),
}));

import { queryGet, queryAll } from "@/lib/db";
import { seedFixture } from "../helpers";
import { createAccount, createSessionToken, findAccountByEmail } from "@/lib/auth";
import * as store from "@/lib/store";
import { parentInviteQrUrl, renderInviteQrSvg, inviteQrImgSrc, parentInviteQr } from "@/lib/invite-qr";

function adminSession(accountId: string, email: string) {
  sessionCookie.value = createSessionToken({ accountId, role: "admin", email, emailConfirmed: true });
}

const ORIGIN = "https://staging.kiddy.example";

/** registerAction ends in redirect(); NEXT_REDIRECT must be swallowed like the
 *  framework does so the success path can be asserted from the database. */
async function swallowRedirect(run: () => Promise<unknown>): Promise<unknown> {
  try {
    return await run();
  } catch (err) {
    if (String((err as { digest?: unknown })?.digest ?? "").startsWith("NEXT_REDIRECT")) return undefined;
    throw err;
  }
}

function form(...pairs: [string, string][]): FormData {
  const fd = new FormData();
  for (const [k, v] of pairs) fd.set(k, v);
  return fd;
}

/** Reconstruct the dark-module grid from the qrcode SVG renderer's path.
 *  Rows are `M{x} {y}.5h{run}m{gap} 0h{run}...` segments; x/y carry the
 *  quiet-zone margin. Returns null when the shape does not parse. */
function svgToMatrix(svg: string, modules: number, margin: number): Uint8Array | null {
  const viewBox = /viewBox="0 0 (\d+) (\d+)"/.exec(svg);
  if (!viewBox) return null;
  if (Number(viewBox[1]) !== modules + margin * 2) return null;
  // Only the dark path has a stroke attribute (the white quiet zone is fill).
  const d = /stroke="[^"]*" d="([^"]+)"/.exec(svg)?.[1] ?? "";
  if (!d) return null;
  const grid = new Uint8Array(modules * modules);
  for (const rowPath of d.split(/(?=M)/)) {
    const start = /^M(\d+(?:\.\d+)?) (\d+(?:\.\d+)?)\s*/.exec(rowPath.trim());
    if (!start) continue;
    const row = Math.round(Number(start[2]) - margin - 0.5);
    if (row < 0 || row >= modules) continue;
    let col = Math.round(Number(start[1]) - margin);
    for (const tok of rowPath.trim().slice(start[0].length).match(/[mh]\d+(?:\.\d+)?/g) ?? []) {
      const n = Math.round(Number(tok.slice(1)));
      if (tok[0] === "h") {
        for (let i = 0; i < n; i++) {
          if (col + i >= 0 && col + i < modules) grid[row * modules + col + i] = 1;
        }
      }
      col += n;
    }
  }
  return grid;
}

let iid: string;
let adminId: string;
let childId: string;
const EMAIL = "qr-parent@sunshine.example";
const CODE = "KID2646QA";

beforeEach(async () => {
  delete process.env.NEXT_PUBLIC_SITE_URL;
  await seedFixture();
  iid = String((await queryGet("SELECT id FROM institute LIMIT 1"))!.id);
  const admin = await createAccount({
    email: "kid2646-admin@sunshine.example",
    password: "admin-password-1",
    fullName: "Centre Admin",
    role: "admin",
  });
  adminId = String(admin.id);
  const child = await store.createChild({ instituteId: iid, firstName: "Lina", lastName: "Sameh" });
  childId = String(child.id);
  await store.createInvite(iid, childId, EMAIL, CODE, "parent");
});

describe("KID-2646 deep-link encoding", () => {
  it("encodes the existing /register activation URL with prefill, on the given origin", async () => {
    const url = await parentInviteQrUrl({ code: CODE, email: EMAIL }, `${ORIGIN}/`, { name: "Nour Sameh" });
    expect(url).toBeTruthy();
    const parsed = new URL(url!);
    expect(parsed.origin).toBe(ORIGIN);
    expect(parsed.pathname).toBe("/register");
    expect(parsed.searchParams.get("code")).toBe(CODE);
    expect(parsed.searchParams.get("email")).toBe(EMAIL);
    expect(parsed.searchParams.get("name")).toBe("Nour Sameh");
  });

  it("returns no link (and therefore no QR) without a public origin", async () => {
    // headers() is mocked empty, so publicOrigin("") has no fallback either.
    expect(await parentInviteQrUrl({ code: CODE, email: EMAIL }, "")).toBeNull();
  });

  it("returns no link for a row without a usable code", async () => {
    expect(await parentInviteQrUrl({ code: "  ", email: EMAIL }, ORIGIN)).toBeNull();
    expect(await parentInviteQrUrl({ code: "ab", email: EMAIL }, ORIGIN)).toBeNull();
    expect(await parentInviteQrUrl({ code: CODE, email: "" }, ORIGIN)).toBeNull();
  });
});

describe("KID-2646 QR encoding", () => {
  it("the SVG matrix is exactly the QR of the deep link", async () => {
    const url = (await parentInviteQrUrl({ code: CODE, email: EMAIL }, ORIGIN))!;
    const svg = await renderInviteQrSvg(url);
    expect(svg).toBeTruthy();
    const expected = QRCodeLib.create(url, { errorCorrectionLevel: "M" }).modules;
    const grid = svgToMatrix(svg!, expected.size, 2);
    expect(grid).not.toBeNull();
    expect(Array.from(grid!)).toEqual(Array.from(expected.data));
  });

  it("keeps a 2-module quiet zone with a white background for print", async () => {
    const url = (await parentInviteQrUrl({ code: CODE, email: EMAIL }, ORIGIN))!;
    const svg = (await renderInviteQrSvg(url))!;
    const size = QRCodeLib.create(url, { errorCorrectionLevel: "M" }).modules.size;
    expect(svg).toContain(`viewBox="0 0 ${size + 4} ${size + 4}"`);
    expect(svg).toMatch(/path fill="#ffffff" d="M0 0/);
  });

  it("surfaces the full QR object as a data-URL image with the code", async () => {
    const qr = await parentInviteQr({ code: CODE, email: EMAIL }, ORIGIN, { name: "Nour Sameh" });
    expect(qr).toBeTruthy();
    expect(qr!.code).toBe(CODE);
    expect(qr!.url).toContain("/register?code=KID2646QA");
    expect(qr!.img).toMatch(/^data:image\/svg\+xml;utf8,%3Csvg/);
    expect(decodeURIComponent(qr!.img)).toContain("<svg");
  });

  it("degrades to null (never throws) when rendering fails", async () => {
    expect(await inviteQrImgSrc("")).toBeNull();
  });
});

describe("KID-2646 activation path", () => {
  it("scanning the QR (its code) activates the parent through registerAction", async () => {
    adminSession(adminId, "kid2646-admin@sunshine.example");
    const url = (await parentInviteQrUrl({ code: CODE, email: EMAIL }, ORIGIN))!;
    // The parent's phone opens /register with these params pre-filled; the
    // submit carries the same code the QR encoded.
    const code = new URL(url).searchParams.get("code");
    expect(code).toBe(CODE);

    const { registerAction } = await import("@/lib/actions");
    await swallowRedirect(() => registerAction(form(
      ["email", EMAIL],
      ["password", "parent-pass-1"],
      ["fullName", "Nour Sameh"],
      ["inviteCode", code!],
    )));

    const account = await findAccountByEmail(EMAIL);
    expect(account).toBeTruthy();
    expect(String(account!.role)).toBe("parent");
    const invite = await queryGet("SELECT status FROM invite WHERE code = ?", CODE);
    expect(String(invite!.status)).toBe("accepted");
    const links = await queryAll("SELECT id FROM family_member WHERE account_id = ? AND child_id = ?", account!.id, childId);
    expect(links.length).toBe(1);
  });

  it("a replayed code is refused and does not create a second account", async () => {
    adminSession(adminId, "kid2646-admin@sunshine.example");
    const url = (await parentInviteQrUrl({ code: CODE, email: EMAIL }, ORIGIN))!;
    const code = new URL(url).searchParams.get("code");

    const { registerAction } = await import("@/lib/actions");
    await swallowRedirect(() => registerAction(form(
      ["email", EMAIL],
      ["password", "parent-pass-1"],
      ["fullName", "Nour Sameh"],
      ["inviteCode", code!],
    )));

    const replay = (await swallowRedirect(() => registerAction(form(
      ["email", "other-parent@sunshine.example"],
      ["password", "parent-pass-2"],
      ["fullName", "Someone Else"],
      ["inviteCode", code!],
    )))) as { error?: string };
    expect(replay?.error).toBeTruthy();
    expect(await findAccountByEmail("other-parent@sunshine.example")).toBeUndefined();
    const accepted = await queryGet("SELECT email FROM invite WHERE code = ?", CODE);
    expect(String(accepted!.email)).toBe(EMAIL);
  });
});
