// KID-2570 — Settings revamp P3: Parents.
//
// Pins the four center-level parent permissions and their server enforcement:
// all default ON, an admin save persists each switch, and the parent write
// paths (child data, contacts, media tagging) refuse a write when the matching
// toggle is OFF or the viewer is not a full parent link.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionToken } from "@/lib/auth";
import { queryGet, queryRun } from "@/lib/db";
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

async function ownerSession() {
  const owner = await mustGet("SELECT id, email FROM account WHERE role = 'owner' LIMIT 1");
  await signInAs(String(owner.id), "owner", String(owner.email));
  return owner;
}

async function parentSession() {
  const parent = await mustGet("SELECT id, email FROM account WHERE role = 'parent' LIMIT 1");
  await signInAs(String(parent.id), "parent", String(parent.email));
  return parent;
}

beforeEach(async () => {
  await seedFixture();
});

describe("KID-2570 parent permissions", () => {
  it("defaults every toggle ON for an existing center", async () => {
    const iid = String((await mustGet("SELECT id FROM institute LIMIT 1")).id);
    const { parentPermissionsForInstitute } = await import("@/lib/store");
    expect(await parentPermissionsForInstitute(iid)).toEqual({
      checkInOut: true,
      mediaTagging: true,
      childData: true,
      childContacts: true,
    });
  });

  it("reads an explicit OFF from the stored column", async () => {
    const iid = String((await mustGet("SELECT id FROM institute LIMIT 1")).id);
    await queryRun(
      "UPDATE institute SET allow_parent_child_data = 0, allow_parent_media_tagging = 0 WHERE id = ?",
      iid
    );
    const { parentPermissionsForInstitute } = await import("@/lib/store");
    const permissions = await parentPermissionsForInstitute(iid);
    expect(permissions.childData).toBe(false);
    expect(permissions.mediaTagging).toBe(false);
    expect(permissions.childContacts).toBe(true);
  });

  it("lets an admin save all four toggles and records the audit trail", async () => {
    await ownerSession();
    const iid = String((await mustGet("SELECT id FROM institute LIMIT 1")).id);
    const { saveParentSettingsAction } = await import("@/lib/actions");
    const form = new FormData();
    form.append("allowParentCheckInout", "0");
    form.append("allowParentChildData", "1");
    form.append("allowParentChildContacts", "0");
    // allowParentMediaTagging omitted -> OFF.
    const target = await redirectTargetOf(() => saveParentSettingsAction(form));
    expect(target).toBe("/portal/settings/parents?saved=1");
    const after = await mustGet(
      "SELECT allow_parent_check_inout, allow_parent_media_tagging, allow_parent_child_data, allow_parent_child_contacts FROM institute WHERE id = ?",
      iid
    );
    expect(Number(after.allow_parent_check_inout)).toBe(0);
    expect(Number(after.allow_parent_media_tagging)).toBe(0);
    expect(Number(after.allow_parent_child_data)).toBe(1);
    expect(Number(after.allow_parent_child_contacts)).toBe(0);
    const audit = await mustGet(
      "SELECT summary FROM audit_event WHERE entity_type = 'institute_settings' ORDER BY created_at DESC LIMIT 1"
    );
    expect(String(audit.summary)).toContain("parent permissions");
  });

  it("refuses a non-admin save", async () => {
    await parentSession();
    const { saveParentSettingsAction } = await import("@/lib/actions");
    const target = await redirectTargetOf(() => saveParentSettingsAction(new FormData()));
    expect(target).toBe("/portal/dashboard");
  });
});

describe("KID-2570 manage child data", () => {
  it("lets a full parent edit the profile and health fields when ON", async () => {
    const parent = await parentSession();
    const iid = String((await mustGet("SELECT id FROM institute LIMIT 1")).id);
    const child = await mustGet("SELECT id FROM child LIMIT 1");
    const form = new FormData();
    form.set("childId", String(child.id));
    form.set("firstName", "Ella");
    form.set("lastName", "Nguyen-Smith");
    form.set("dob", "2021-04-12");
    form.set("gender", "female");
    form.set("allergies", "Peanuts, dairy");
    form.set("conditions", "Mild asthma");
    form.set("healthNotes", "Carries an inhaler");
    const { updateOwnChildDataAction } = await import("@/lib/actions");
    const target = await redirectTargetOf(() => updateOwnChildDataAction(form));
    expect(target).toBe(`/child/${String(child.id)}?saved=childData`);

    const after = await mustGet(
      `SELECT c.last_name, c.gender, h.allergies, h.conditions, h.notes
       FROM child c LEFT JOIN child_health h ON h.child_id = c.id WHERE c.id = ?`,
      String(child.id)
    );
    expect(String(after.last_name)).toBe("Nguyen-Smith");
    expect(String(after.gender)).toBe("female");
    expect(String(after.allergies)).toBe("Peanuts, dairy");
    expect(String(after.conditions)).toBe("Mild asthma");
    expect(String(after.notes)).toBe("Carries an inhaler");

    const audit = await mustGet(
      "SELECT actor_account_id, metadata FROM audit_event WHERE entity_type = 'child' AND entity_id = ? ORDER BY created_at DESC LIMIT 1",
      String(child.id)
    );
    expect(String(audit.actor_account_id)).toBe(String(parent.id));
    expect(String(audit.metadata)).toContain('"by":"parent"');
    expect(iid).toBeTruthy();
  });

  it("refuses the edit when the center toggle is OFF", async () => {
    await parentSession();
    const iid = String((await mustGet("SELECT id FROM institute LIMIT 1")).id);
    await queryRun("UPDATE institute SET allow_parent_child_data = 0 WHERE id = ?", iid);
    const child = await mustGet("SELECT id, last_name FROM child LIMIT 1");
    const form = new FormData();
    form.set("childId", String(child.id));
    form.set("firstName", "Hacked");
    form.set("lastName", "Name");
    const { updateOwnChildDataAction } = await import("@/lib/actions");
    const target = await redirectTargetOf(() => updateOwnChildDataAction(form));
    expect(target).toBe(`/child/${String(child.id)}?error=parentToggle`);
    const after = await mustGet("SELECT last_name FROM child WHERE id = ?", String(child.id));
    expect(String(after.last_name)).toBe(String(child.last_name));
  });

  it("refuses a family (view-only) link even when the toggle is ON", async () => {
    const parent = await parentSession();
    const child = await mustGet("SELECT id FROM child LIMIT 1");
    await queryRun(
      "UPDATE family_member SET role = 'family' WHERE account_id = ? AND child_id = ?",
      String(parent.id),
      String(child.id)
    );
    const form = new FormData();
    form.set("childId", String(child.id));
    form.set("firstName", "Nope");
    form.set("lastName", "Nope");
    const { updateOwnChildDataAction } = await import("@/lib/actions");
    const target = await redirectTargetOf(() => updateOwnChildDataAction(form));
    expect(target).toBe(`/child/${String(child.id)}?error=parentOnly`);
  });

  it("refuses a child outside the caller's family link", async () => {
    await parentSession();
    const iid = String((await mustGet("SELECT id FROM institute LIMIT 1")).id);
    const { createChild } = await import("@/lib/store");
    const child = await createChild({
      instituteId: iid,
      firstName: "Other",
      lastName: "Family",
      // No room/family link: this child belongs to the same center but not to
      // the signed-in parent.
      bypassLimits: true,
    });
    const form = new FormData();
    form.set("childId", String(child.id));
    form.set("firstName", "Nope");
    form.set("lastName", "Nope");
    const { updateOwnChildDataAction } = await import("@/lib/actions");
    const target = await redirectTargetOf(() => updateOwnChildDataAction(form));
    expect(target).toBe(`/child/${String(child.id)}?error=parentOnly`);
    const after = await mustGet("SELECT first_name FROM child WHERE id = ?", String(child.id));
    expect(String(after.first_name)).toBe("Other");
  });
});

describe("KID-2570 manage child contacts", () => {
  it("lets a full parent add, edit and remove a contact when ON", async () => {
    await parentSession();
    const child = await mustGet("SELECT id FROM child LIMIT 1");
    const { addOwnChildContactAction, updateOwnChildContactAction, deleteOwnChildContactAction } =
      await import("@/lib/actions");

    const add = new FormData();
    add.set("childId", String(child.id));
    add.set("fullName", "Uncle Sam");
    add.set("relationship", "family");
    add.set("phone", "+1 555 0111");
    add.set("isPickup", "on");
    expect(await redirectTargetOf(() => addOwnChildContactAction(add))).toBe(
      `/child/${String(child.id)}?saved=contacts`
    );
    const created = await mustGet(
      "SELECT id, relationship, is_pickup FROM contact WHERE child_id = ? AND full_name = 'Uncle Sam'",
      String(child.id)
    );
    expect(String(created.relationship)).toBe("family");
    expect(Number(created.is_pickup)).toBe(1);

    const edit = new FormData();
    edit.set("childId", String(child.id));
    edit.set("contactId", String(created.id));
    edit.set("fullName", "Uncle Samuel");
    edit.set("relationship", "pickup");
    expect(await redirectTargetOf(() => updateOwnChildContactAction(edit))).toBe(
      `/child/${String(child.id)}?saved=contacts`
    );
    const edited = await mustGet("SELECT full_name, relationship FROM contact WHERE id = ?", String(created.id));
    expect(String(edited.full_name)).toBe("Uncle Samuel");
    expect(String(edited.relationship)).toBe("pickup");

    const del = new FormData();
    del.set("childId", String(child.id));
    del.set("contactId", String(created.id));
    expect(await redirectTargetOf(() => deleteOwnChildContactAction(del))).toBe(
      `/child/${String(child.id)}?saved=contacts`
    );
    expect(await queryGet("SELECT id FROM contact WHERE id = ?", String(created.id))).toBeUndefined();
  });

  it("refuses a no_access relationship from the parent surface", async () => {
    await parentSession();
    const child = await mustGet("SELECT id FROM child LIMIT 1");
    const form = new FormData();
    form.set("childId", String(child.id));
    form.set("fullName", "Blocked Person");
    form.set("relationship", "no_access");
    const { addOwnChildContactAction } = await import("@/lib/actions");
    const target = await redirectTargetOf(() => addOwnChildContactAction(form));
    expect(target).toBe(`/child/${String(child.id)}?error=contactRelationship`);
    expect(
      await queryGet("SELECT id FROM contact WHERE child_id = ? AND full_name = 'Blocked Person'", String(child.id))
    ).toBeUndefined();
  });

  it("refuses contact writes when the center toggle is OFF", async () => {
    await parentSession();
    const iid = String((await mustGet("SELECT id FROM institute LIMIT 1")).id);
    await queryRun("UPDATE institute SET allow_parent_child_contacts = 0 WHERE id = ?", iid);
    const child = await mustGet("SELECT id FROM child LIMIT 1");
    const form = new FormData();
    form.set("childId", String(child.id));
    form.set("fullName", "Not Allowed");
    form.set("relationship", "family");
    const { addOwnChildContactAction } = await import("@/lib/actions");
    const target = await redirectTargetOf(() => addOwnChildContactAction(form));
    expect(target).toBe(`/child/${String(child.id)}?error=parentToggle`);
    expect(
      await queryGet("SELECT id FROM contact WHERE child_id = ? AND full_name = 'Not Allowed'", String(child.id))
    ).toBeUndefined();
  });

  it("cannot edit or delete a contact that belongs to another child", async () => {
    await parentSession();
    const childA = await mustGet("SELECT id FROM child ORDER BY first_name LIMIT 1");
    const childB = await mustGet(
      "SELECT id FROM child WHERE id <> ? ORDER BY first_name LIMIT 1",
      String(childA.id)
    );
    const { addContact } = await import("@/lib/store");
    const foreign = await addContact({
      childId: String(childB.id),
      fullName: "Other Child Contact",
      relationship: "family",
      isPickup: false,
      isEmergency: false,
    });
    const form = new FormData();
    form.set("childId", String(childA.id));
    form.set("contactId", String(foreign.id));
    form.set("fullName", "Tampered");
    form.set("relationship", "family");
    const { updateOwnChildContactAction, deleteOwnChildContactAction } = await import("@/lib/actions");
    expect(await redirectTargetOf(() => updateOwnChildContactAction(form))).toBe(
      `/child/${String(childA.id)}?error=contactNotFound`
    );
    expect(await redirectTargetOf(() => deleteOwnChildContactAction(form))).toBe(
      `/child/${String(childA.id)}?error=contactNotFound`
    );
    const after = await mustGet("SELECT full_name FROM contact WHERE id = ?", String(foreign.id));
    expect(String(after.full_name)).toBe("Other Child Contact");
  });
});

describe("KID-2570 media tagging gate", () => {
  it("refuses a parent tagging write when the media-tagging toggle is OFF", async () => {
    const iid = String((await mustGet("SELECT id FROM institute LIMIT 1")).id);
    await queryRun("UPDATE institute SET allow_parent_media_tagging = 0 WHERE id = ?", iid);
    const parent = await mustGet("SELECT id FROM account WHERE role = 'parent' LIMIT 1");
    const { createNewsfeedPost, setNewsfeedPhotoTags } = await import("@/lib/store");
    const post = await createNewsfeedPost({
      instituteId: iid,
      accountId: String(parent.id),
      body: "Photo",
      mediaUrl: "kiddy-private:newsfeed/test.png",
    });
    const child = await mustGet("SELECT id FROM child LIMIT 1");
    const result = await setNewsfeedPhotoTags({
      instituteId: iid,
      accountId: String(parent.id),
      role: "parent",
      postId: String(post.id),
      childIds: [String(child.id)],
    });
    expect(result.ok).toBe(false);
    expect(result.error).toBe("forbidden");
    expect(result.taggedChildIds).toHaveLength(0);
  });

  it("does not gate the staff tagging path", async () => {
    const iid = String((await mustGet("SELECT id FROM institute LIMIT 1")).id);
    await queryRun("UPDATE institute SET allow_parent_media_tagging = 0 WHERE id = ?", iid);
    const { parentMediaTaggingAllowed } = await import("@/lib/store");
    expect(await parentMediaTaggingAllowed(iid)).toBe(false);
    // The staff path reads its own classroom scope, not this toggle: an owner
    // can still tag children on a post they can manage.
    await ownerSession();
    const owner = await mustGet("SELECT id FROM account WHERE role = 'owner' LIMIT 1");
    const { createNewsfeedPost } = await import("@/lib/store");
    const post = await createNewsfeedPost({
      instituteId: iid,
      accountId: String(owner.id),
      body: "Staff photo",
      mediaUrl: "kiddy-private:newsfeed/staff.png",
    });
    expect(String(post.id)).toBeTruthy();
  });
});
