// KID-2531: P1 regressions from the KID-2528 QA pass.
//
// D1 — a staff member created as "admin" from the staff UI must get an ADMIN
//      account, because every isAdminRole(session.role) gate reads account.role.
//      A later staff-role edit must move the linked account too, and the new
//      admin must receive staff check-in/out notifications.
// D2 — a parent must get a real <video controls> player for a video post; the
//      parent feed used to render every attachment as an <img>.
// D5 — the direct-upload progress copy must name the media kind (photo vs
//      video), in both locales.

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

import { createAccount, createSessionToken, findAccountByEmail } from "@/lib/auth";
import { queryGet, queryRun } from "@/lib/db";
import { isAdminRole, accountRoleForStaffRole } from "@/lib/role";
import { getDictionary, tr } from "@/lib/i18n";
import { mediaUploadLabels } from "@/lib/media-i18n";
import { uploadingLabelForKind } from "@/lib/media-prepare-client";
import {
  createNewsfeedPost,
  createStaff,
  listNotificationsFor,
  logStaffStatus,
  updateStaffInfo,
} from "@/lib/store";
import { seedFixture } from "../helpers";

let iid: string;
let ownerId: string;
let ownerEmail: string;

function form(...pairs: [string, string][]): FormData {
  const fd = new FormData();
  for (const [key, value] of pairs) fd.set(key, value);
  return fd;
}

async function redirectTarget(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return "";
  } catch (err) {
    const digest = String((err as { digest?: unknown })?.digest ?? "");
    if (digest.startsWith("NEXT_REDIRECT")) return digest.split(";")[2] ?? "";
    throw err;
  }
}

function signIn(accountId: string, role: string, email: string): void {
  sessionCookie.value = createSessionToken({ accountId, role, email, emailConfirmed: true });
}

async function makeLinkedStaff(
  fullName: string,
  staffRole: string,
  accountRole: string
): Promise<{ staffId: string; accountId: string }> {
  const staff = await createStaff({ instituteId: iid, fullName, role: staffRole });
  const account = await createAccount({
    email: `${fullName.toLowerCase().replace(/[^a-z]/g, ".")}@sunshine.example`,
    password: "linked-staff-1",
    fullName,
    role: accountRole,
  });
  await queryRun("UPDATE account SET staff_id = ? WHERE id = ?", staff.id, account.id);
  return { staffId: String(staff.id), accountId: String(account.id) };
}

beforeEach(async () => {
  sessionCookie.value = "";
  await seedFixture();
  iid = String((await queryGet("SELECT id FROM institute LIMIT 1"))!.id);
  const owner = await queryGet("SELECT id, email FROM account WHERE role = 'owner' LIMIT 1");
  ownerId = String(owner!.id);
  ownerEmail = String(owner!.email);
});

describe("KID-2531 D1: UI-created admins are admin accounts", () => {
  it("creates an admin account for a staff row created as admin", async () => {
    signIn(ownerId, "owner", ownerEmail);
    const { addStaffAction } = await import("@/lib/actions");
    const target = await redirectTarget(() =>
      addStaffAction(
        form(
          ["fullName", "Mariam Adel"],
          ["role", "admin"],
          ["email", "mariam.admin@sunshine.example"],
          ["password", "TempPass-2531"]
        )
      )
    );
    expect(target).toContain("/portal/staff?added=1");

    const account = await findAccountByEmail("mariam.admin@sunshine.example");
    expect(account).toBeTruthy();
    expect(String(account!.role)).toBe("admin");
    expect(isAdminRole(String(account!.role))).toBe(true);
    const linked = await queryGet("SELECT staff_id FROM account WHERE id = ?", String(account!.id));
    const staff = await queryGet("SELECT role FROM staff WHERE id = ?", String(linked!.staff_id));
    expect(String(staff!.role)).toBe("admin");
  });

  it("still creates a plain staff account for a carer", async () => {
    signIn(ownerId, "owner", ownerEmail);
    const { addStaffAction } = await import("@/lib/actions");
    await redirectTarget(() =>
      addStaffAction(
        form(
          ["fullName", "Nour Sami"],
          ["role", "carer"],
          ["email", "nour.carer@sunshine.example"],
          ["password", "TempPass-2531"]
        )
      )
    );
    const account = await findAccountByEmail("nour.carer@sunshine.example");
    expect(String(account!.role)).toBe("staff");
    expect(isAdminRole(String(account!.role))).toBe(false);
  });

  it("delivers staff check-in notifications to the UI-created admin", async () => {
    signIn(ownerId, "owner", ownerEmail);
    const { addStaffAction } = await import("@/lib/actions");
    await redirectTarget(() =>
      addStaffAction(
        form(
          ["fullName", "Hoda Admin"],
          ["role", "admin"],
          ["email", "hoda.admin@sunshine.example"],
          ["password", "TempPass-2531"]
        )
      )
    );
    const newAdmin = await findAccountByEmail("hoda.admin@sunshine.example");

    const actorStaff = await createStaff({ instituteId: iid, fullName: "Rami Teacher", role: "teacher" });
    const actor = await createAccount({
      email: "rami.teacher@sunshine.example",
      password: "actor-pass-1",
      fullName: "Rami Teacher",
      role: "staff",
    });
    await queryRun("UPDATE account SET staff_id = ? WHERE id = ?", actorStaff.id, actor.id);
    await logStaffStatus({
      staffId: String(actorStaff.id),
      kind: "checkin",
      accountId: String(actor.id),
    });

    const rows = (await listNotificationsFor(String(newAdmin!.id))).filter(
      (row) => String(row.kind) === "staff_checkin"
    );
    expect(rows).toHaveLength(1);
  });

  it("moves the linked account when the staff role changes", async () => {
    const { staffId, accountId } = await makeLinkedStaff("Sara Manager", "carer", "staff");

    await updateStaffInfo(staffId, { role: "admin" });
    expect(String((await queryGet("SELECT role FROM account WHERE id = ?", accountId))!.role)).toBe("admin");

    // Editing another field while posting the unchanged role must not rewrite it.
    await queryRun("UPDATE account SET role = 'owner' WHERE id = ?", accountId);
    await updateStaffInfo(staffId, { role: "admin", fullName: "Sara Manager" });
    expect(String((await queryGet("SELECT role FROM account WHERE id = ?", accountId))!.role)).toBe("owner");

    await updateStaffInfo(staffId, { role: "carer" });
    expect(String((await queryGet("SELECT role FROM account WHERE id = ?", accountId))!.role)).toBe("staff");
  });

  it("maps every staff role the edit form exposes", () => {
    expect(accountRoleForStaffRole("admin")).toBe("admin");
    expect(accountRoleForStaffRole("owner")).toBe("owner");
    expect(accountRoleForStaffRole("teacher")).toBe("staff");
    expect(accountRoleForStaffRole("carer")).toBe("staff");
    expect(accountRoleForStaffRole("caregiver")).toBe("staff");
  });
});

describe("KID-2531 D2: parent feed plays video posts", () => {
  it("renders a video player for a video post tagged to the parent's child", async () => {
    const child = await queryGet("SELECT id FROM child WHERE first_name = 'Ella'");
    const mediaUrl = "https://cdn.example.test/newsfeed/ella-clip.mp4";
    await createNewsfeedPost({
      instituteId: iid,
      accountId: ownerId,
      body: "Ella's first video",
      mediaUrl,
      tagChildIds: [String(child!.id)],
    });

    const parent = await queryGet("SELECT id, email FROM account WHERE email = 'parent@example.test'");
    signIn(String(parent!.id), "parent", String(parent!.email));
    const page = await import("@/app/child/newsfeed/page");
    const html = renderToStaticMarkup(await page.default());

    expect(html).toContain(`<video src="${mediaUrl}"`);
    expect(html).toContain("controls");
    expect(html).not.toContain(`<img src="${mediaUrl}"`);
  });

  it("keeps image posts on the image path", async () => {
    const child = await queryGet("SELECT id FROM child WHERE first_name = 'Ella'");
    const mediaUrl = "https://cdn.example.test/newsfeed/ella-photo.jpg";
    await createNewsfeedPost({
      instituteId: iid,
      accountId: ownerId,
      body: "Ella's photo",
      mediaUrl,
      tagChildIds: [String(child!.id)],
    });

    const parent = await queryGet("SELECT id, email FROM account WHERE email = 'parent@example.test'");
    signIn(String(parent!.id), "parent", String(parent!.email));
    const page = await import("@/app/child/newsfeed/page");
    const html = renderToStaticMarkup(await page.default());

    expect(html).toContain(`<img src="${mediaUrl}"`);
    expect(html).not.toContain(`<video src="${mediaUrl}"`);
  });
});

describe("KID-2531 D5: upload progress names the media kind", () => {
  it("splits photo, video and file copy in EN and AR", () => {
    const en = getDictionary("en");
    const ar = getDictionary("ar");
    expect(tr(en, "media.uploadingPhoto")).toContain("photo");
    expect(tr(en, "media.uploadingVideo")).toContain("video");
    expect(tr(en, "media.uploadingFile")).toContain("file");
    expect(tr(ar, "media.uploadingPhoto")).toContain("الصورة");
    expect(tr(ar, "media.uploadingVideo")).toContain("الفيديو");
    expect(tr(ar, "media.uploadingFile")).toContain("الملف");

    const labels = mediaUploadLabels(en);
    expect(uploadingLabelForKind(labels, "image")).toBe(labels.uploadingPhoto);
    expect(uploadingLabelForKind(labels, "video")).toBe(labels.uploadingVideo);
    expect(uploadingLabelForKind(labels, "pdf")).toBe(labels.uploadingFile);
    expect(uploadingLabelForKind(labels, "other")).toBe(labels.uploadingFile);
  });
});
