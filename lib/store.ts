import { isPostgresMode, isUniqueViolation, queryAll, queryGet, queryRun, uid, withTransaction, type Row } from "./db";
import {
  CONSENT_BATCHES_SQL,
  CONSENT_BATCH_CREATORS_SQL,
  CONSENT_BATCH_ROOMS_SQL,
  attachConsentBatchCreators,
} from "./consent-batches";
import { normalizeCurrency } from "./currency";
import { normalizeSubdomainSlug } from "./subdomain";
import { hasOverdueInvoice, nextMonthStart, type BillingPlan } from "./billing";
// KID-2552: Demo hard caps are enforced here in the data layer so no action,
// API path or bulk import can bypass them (pricing plan v3, section 5 rule 5).
import {
  assertDemoBusAllowed,
  assertDemoChildAllowed,
  assertDemoRoomAllowed,
  demoBusTrackingAllowed,
} from "./plan-limits";
import {
  normalizeWorkingHours,
  encodeWorkingHours,
  checkInOpen,
  closeCutoff,
  endOfWorkingHoursCutoff,
  busAutoOffCutoff,
  type CheckInGate,
  type WorkingWeek,
} from "./working-hours";
import { localDayBoundsUtc, normalizeTimeZone, zonedDateKey, zonedParts } from "./timezone";
import { isIsoDate, shiftIsoDate } from "./report-dates";
import { closingCoversDate, closingDatesLabel, closingGateFor, type ClosingGate } from "./closing-days";
import { weekdayOf } from "./staff-schedule";
import { feedCopyFor, type FeedCopy } from "./i18n";
import { syncChatwootContactForAccount } from "./chatwoot-contacts";
import {
  serializeObservationAttachments,
  type ObservationAttachment,
} from "./observation-attachments";
import { withPerfTiming } from "./perf";
import { memo } from "./request-memo";
import { hotMemo, invalidateHotCache } from "./hot-cache";

// ---------- Institute / branding (white-label) ----------
export async function getInstitute(instituteId: string): Promise<Row | undefined> {
  // KID-2617: branding, locale timezone and working-hours gates all resolve the
  // same institute row several times per request. Cache it per request and for
  // a short isolate TTL; the institute write paths below invalidate both.
  return memo(`institute:${instituteId}`, () =>
    hotMemo(`institute:${instituteId}`, () =>
      queryGet("SELECT * FROM institute WHERE id = ?", instituteId)
    )
  );
}

export async function listInstitutes(): Promise<Row[]> {
  return queryAll("SELECT * FROM institute ORDER BY name");
}

// KID-199.3r: the first free variant of a slug under the unique
// `institute.subdomain` index — `sunshine-daycare`, then `sunshine-daycare-2`,
// and so on. `exceptInstituteId` keeps a row's own slug from counting as a
// clash when it is being edited.
async function nextFreeSubdomain(base: string, exceptInstituteId?: string): Promise<string> {
  for (let n = 1; n < 1000; n++) {
    const candidate = n === 1 ? base : `${base}-${n}`;
    const row = await queryGet("SELECT id FROM institute WHERE subdomain = ?", candidate);
    if (!row || (exceptInstituteId && String(row.id) === exceptInstituteId)) return candidate;
  }
  throw new Error("subdomain-exhausted");
}

export async function seedInstitute(data: {
  name: string;
  primaryColor?: string;
  accentColor?: string;
  font?: string;
  logoUrl?: string | null;
  openingHours?: Record<string, string>;
  closingDays?: string[];
  /** KID-199.3r: explicit subdomain (create-daycare form). Blank derives a
   *  slug from the name; a name with no usable slug leaves the column NULL. */
  subdomain?: string;
  /** KID-2436: the center's IANA timezone for working-hours rules. Invalid or
   *  missing values fall back to the platform default (Africa/Cairo). */
  timeZone?: string;
}): Promise<Row> {
  const id = uid();
  // KID-199.3r: the subdomain is normalized and de-duplicated at create time,
  // never trusted raw — the unique index (0024) is the enforcement backstop.
  const explicit = normalizeSubdomainSlug(String(data.subdomain ?? ""));
  const base = explicit || normalizeSubdomainSlug(data.name);
  const subdomain = base ? await nextFreeSubdomain(base) : null;
  await queryRun(
    `INSERT INTO institute (id, name, primary_color, accent_color, font, logo_url, opening_hours, closing_days, subdomain, timezone)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    data.name,
    data.primaryColor ?? "#3B82F6",
    data.accentColor ?? "#10B981",
    data.font ?? "Inter",
    data.logoUrl ?? null,
    JSON.stringify(data.openingHours ?? {}),
    // KID-2568: the legacy flat array column stays empty; the seed's closing
    // days land as real closing_day rows (daycare scope, single dates).
    JSON.stringify([]),
    subdomain,
    normalizeTimeZone(data.timeZone)
  );
  for (const day of [...new Set((data.closingDays ?? []).map(String).filter((d) => isIsoDate(d)))]) {
    await queryRun(
      "INSERT INTO closing_day (id, institute_id, scope, room_id, start_date, end_date) VALUES (?, ?, 'daycare', NULL, ?, ?)",
      uid(),
      id,
      day,
      day
    );
  }
  invalidateHotCache("subdomain:");
  invalidateHotCache("fallback-institute");
  return (await getInstitute(id))!;
}

/** KID-199.3r: the institute id owning a wildcard subdomain slug, or "" when
 *  no daycare claims it (unknown host — pages show the neutral error). */
export async function instituteIdBySubdomain(slug: string): Promise<string> {
  // KID-2617: every request on a daycare host (sunshine.kiddyapp.net) resolves
  // this slug in the root layout, metadata, tenant guard and locale helper.
  // Cache the mapping per request and for a short isolate TTL (negative hits
  // included, so unknown hosts do not query on every asset request).
  return memo(`subdomain:${slug}`, () =>
    hotMemo(`subdomain:${slug}`, async () => {
      const row = await queryGet("SELECT id FROM institute WHERE subdomain = ?", slug);
      return row ? String(row.id) : "";
    })
  );
}

/** KID-199.3r: set (or clear with "") a daycare's subdomain from the /platform
 *  edit field. Normalized like every other create path; throws the named
 *  errors the platform action surfaces as friendly messages. */
export async function setInstituteSubdomain(instituteId: string, raw: string): Promise<string> {
  const slug = normalizeSubdomainSlug(raw);
  if (!slug) throw new Error("subdomain-invalid");
  const clash = await queryGet("SELECT id FROM institute WHERE subdomain = ?", slug);
  if (clash && String(clash.id) !== String(instituteId)) throw new Error("subdomain-taken");
  await queryRun("UPDATE institute SET subdomain = ? WHERE id = ?", slug, instituteId);
  invalidateHotCache("subdomain:");
  invalidateHotCache(`institute:${instituteId}`);
  return slug;
}

/** KID-199.4r: one branch row per branch of a daycare ("Main" first, then the
 *  named extras). The branch table already existed (0001); the /platform
 *  create-daycare form is just its first writer. */
export async function createBranch(
  instituteId: string,
  name: string,
  address?: string | null
): Promise<Row> {
  const id = uid();
  await queryRun(
    "INSERT INTO branch (id, institute_id, name, address) VALUES (?, ?, ?, ?)",
    id,
    instituteId,
    name,
    address ?? null
  );
  // KID-2435 v3: every branch is its own subscription. Create its
  // branch_billing row in the same step (the group defaults seed it), and — if
  // the group already has the founding status and a slot is free — enroll the
  // new branch in its own 12-month founding term.
  const { ensureBranchBillingRows, enrollBranchInFounding } = await import("./billing");
  await ensureBranchBillingRows();
  await enrollBranchInFounding(id);
  return (await queryGet("SELECT * FROM branch WHERE id = ?", id))!;
}

export async function updateInstitute(instituteId: string, patch: Record<string, unknown>): Promise<void> {
  const fields = Object.keys(patch)
    .map((k) => `${k} = ?`)
    .join(", ");
  const values = Object.values(patch);
  values.push(instituteId);
  await queryRun(`UPDATE institute SET ${fields} WHERE id = ?`, ...values);
  invalidateHotCache(`institute:${instituteId}`);
  if ("subdomain" in patch) invalidateHotCache("subdomain:");
}

// ---------- Rooms ----------
export async function listRooms(instituteId: string): Promise<Row[]> {
  return queryAll("SELECT * FROM room WHERE institute_id = ? ORDER BY name", instituteId);
}

export async function getRoom(roomId: string): Promise<Row | undefined> {
  return queryGet("SELECT * FROM room WHERE id = ?", roomId);
}

export async function createRoom(
  instituteId: string,
  name: string,
  capacity?: number,
  colour?: string,
  // KID-2552: internal bypass for the demo seed only — never a user path.
  opts: { bypassLimits?: boolean } = {}
): Promise<Row> {
  await assertDemoRoomAllowed(instituteId, { bypass: opts.bypassLimits });
  const id = uid();
  await queryRun(
    "INSERT INTO room (id, institute_id, name, capacity, colour) VALUES (?, ?, ?, ?, ?)",
    id,
    instituteId,
    name,
    capacity ?? null,
    colour && /^#[0-9a-fA-F]{6}$/.test(colour) ? colour : "#3B82F6"
  );
  return (await getRoom(id))!;
}

export async function updateRoom(roomId: string, patch: { name?: string; capacity?: number | null; colour?: string; photoUrl?: string | null }): Promise<void> {
  const fields: string[] = [];
  const values: unknown[] = [];
  if (patch.name !== undefined) {
    fields.push("name = ?");
    values.push(patch.name);
  }
  if (patch.capacity !== undefined) {
    fields.push("capacity = ?");
    values.push(patch.capacity);
  }
  if (patch.colour !== undefined) {
    fields.push("colour = ?");
    values.push(/^#[0-9a-fA-F]{6}$/.test(patch.colour) ? patch.colour : "#3B82F6");
  }
  if (patch.photoUrl !== undefined) {
    fields.push("photo_url = ?");
    values.push(patch.photoUrl);
  }
  if (fields.length === 0) return;
  values.push(roomId);
  await queryRun(`UPDATE room SET ${fields.join(", ")} WHERE id = ?`, ...values);
}

// KID-2481: room photos use the same private-REF model as child/staff photos.
export async function updateRoomPhoto(roomId: string, photoUrl: string | null): Promise<void> {
  await queryRun("UPDATE room SET photo_url = ? WHERE id = ?", photoUrl, roomId);
}

export async function roomChildren(roomId: string): Promise<Row[]> {
  return queryAll(
    `SELECT c.id, c.first_name, c.last_name, c.dob FROM child c
     WHERE c.room_id = ? AND c.active = 1 ORDER BY c.first_name, c.last_name`,
    roomId
  );
}

// ---------- Staff ----------
export async function listStaff(instituteId: string): Promise<Row[]> {
  return queryAll("SELECT * FROM staff WHERE institute_id = ? ORDER BY full_name", instituteId);
}

export async function createStaff(data: {
  instituteId: string;
  fullName: string;
  role: string;
  roomIds?: string[];
}): Promise<Row> {
  const id = uid();
  await queryRun("INSERT INTO staff (id, institute_id, full_name, role) VALUES (?, ?, ?, ?)", id, data.instituteId, data.fullName, data.role);
  for (const roomId of data.roomIds ?? []) {
    await queryRun("INSERT INTO staff_room (staff_id, room_id) VALUES (?, ?) ON CONFLICT DO NOTHING", id, roomId);
  }
  return (await queryGet("SELECT * FROM staff WHERE id = ?", id))!;
}

export async function staffRooms(staffId: string): Promise<Row[]> {
  return queryAll(
    `SELECT r.* FROM room r JOIN staff_room sr ON sr.room_id = r.id WHERE sr.staff_id = ? ORDER BY r.name`,
    staffId
  );
}

// ---------- Children ----------
export async function createChild(data: {
  instituteId: string;
  firstName: string;
  lastName: string;
  dob?: string;
  roomId?: string;
  branchId?: string;
  allergies?: string;
  conditions?: string;
  healthNotes?: string;
  // KID-2552: internal bypass for the demo seed only — never a user path.
  bypassLimits?: boolean;
}): Promise<Row> {
  await assertDemoChildAllowed(data.instituteId, 1, { bypass: data.bypassLimits });
  const childId = uid();
  await queryRun(
    `INSERT INTO child (id, institute_id, branch_id, room_id, first_name, last_name, dob)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    childId,
    data.instituteId,
    data.branchId ?? null,
    data.roomId ?? null,
    data.firstName,
    data.lastName,
    data.dob ?? null
  );
  await queryRun("INSERT INTO enrollment (id, child_id) VALUES (?, ?)", uid(), childId);
  await queryRun(
    "INSERT INTO child_health (id, child_id, allergies, conditions, notes) VALUES (?, ?, ?, ?, ?)",
    uid(),
    childId,
    data.allergies ?? "",
    data.conditions ?? "",
    data.healthNotes ?? ""
  );
  return (await queryGet("SELECT * FROM child WHERE id = ?", childId))!;
}

export async function listChildren(
  instituteId: string,
  opts: { status?: string; roomId?: string; search?: string; accountId?: string } = {}
): Promise<Row[]> {
  const conditions = ["c.institute_id = ?"];
  const args: unknown[] = [instituteId];

  // KID-103: staff accounts only see children in their assigned classrooms.
  let allowedRoomIds: string[] | null = null;
  if (opts.accountId) {
    allowedRoomIds = await scopedRoomIds(instituteId, opts.accountId);
  }
  if (allowedRoomIds !== null) {
    if (allowedRoomIds.length === 0) return [];
    conditions.push(`c.room_id IN (${allowedRoomIds.map(() => "?").join(", ")})`);
    args.push(...allowedRoomIds);
  }

  if (opts.status && opts.status !== "all") {
    conditions.push("c.status = ?");
    args.push(opts.status);
  } else if (!opts.status) {
    // Default portal view hides withdrawn children unless explicitly filtered.
    conditions.push("c.status != 'withdrawn'");
  }
  if (opts.roomId) {
    conditions.push("c.room_id = ?");
    args.push(opts.roomId);
  }
  if (opts.search?.trim()) {
    conditions.push("(LOWER(c.first_name) LIKE ? OR LOWER(c.last_name) LIKE ?)");
    const like = `%${opts.search.trim().toLowerCase()}%`;
    args.push(like, like);
  }
  const where = conditions.join(" AND ");
  return queryAll(
    `SELECT c.*, r.name AS room_name, h.allergies, h.conditions, h.notes
     FROM child c
     LEFT JOIN room r ON r.id = c.room_id
     LEFT JOIN child_health h ON h.child_id = c.id
     WHERE ${where}
     ORDER BY c.first_name, c.last_name`,
    ...args
  );
}

export async function getChild(childId: string): Promise<Row | undefined> {
  return queryGet(
    `SELECT c.*, r.name AS room_name, r.photo_url AS room_photo_url,
            r.colour AS room_colour, h.allergies, h.conditions, h.notes
     FROM child c
     LEFT JOIN room r ON r.id = c.room_id
     LEFT JOIN child_health h ON h.child_id = c.id
     WHERE c.id = ?`,
    childId
  );
}

export async function addContact(data: {
  childId: string;
  fullName: string;
  relationship: string;
  phone?: string;
  email?: string;
  isPickup: boolean;
  isEmergency: boolean;
}): Promise<Row> {
  // KID-112: relationship is a required enum — no free text.
  // KID-143: same-email contacts/accounts should stay consistent — backfill
  // any missing fields from the earliest existing profile for this address.
  const backfill = await backfillContactFromSameEmail({
    email: data.email,
    fullName: data.fullName,
    phone: data.phone,
    relationship: data.relationship,
  });
  const relationship = await resolveContactRelationship(backfill.relationship);
  const id = uid();
  await queryRun(
    `INSERT INTO contact (id, child_id, full_name, relationship, phone, email, is_pickup, is_emergency)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    data.childId,
    backfill.fullName,
    relationship,
    backfill.phone ?? null,
    data.email ?? null,
    data.isPickup ? 1 : 0,
    data.isEmergency ? 1 : 0
  );
  // KID-142: a contact created with an email that already has a parent account
  // links that account to every child sharing the address, so the parent sees
  // all their children without a second invite.
  await autoLinkSiblingsForContact({ childId: data.childId, email: data.email });
  return (await queryGet("SELECT * FROM contact WHERE id = ?", id))!;
}

/** KID-142: update an existing contact. Editing the email is the edge case in
 *  the issue — a parent whose address is corrected here must gain access to
 *  every child already carrying that address, so the sibling auto-link runs
 *  after the write. A contact with no email is left unlinked.
 */
export async function updateContact(
  contactId: string,
  data: {
    fullName: string;
    relationship: string;
    phone?: string;
    email?: string;
    isPickup: boolean;
    isEmergency: boolean;
  }
): Promise<Row> {
  const existing = await queryGet("SELECT * FROM contact WHERE id = ?", String(contactId));
  if (!existing) throw new Error(`Contact ${String(contactId)} not found`);

  // KID-143: keep the same-email profile consistent on edit too. The row being
  // edited is excluded so an edit never copies itself, and only blank fields
  // are filled — a value the admin typed always wins.
  const backfill = await backfillContactFromSameEmail(
    {
      email: data.email,
      fullName: data.fullName,
      phone: data.phone,
      relationship: data.relationship,
    },
    { excludeContactId: String(contactId) }
  );
  const relationship = await resolveContactRelationship(backfill.relationship);

  await queryRun(
    `UPDATE contact
     SET full_name = ?, relationship = ?, phone = ?, email = ?, is_pickup = ?, is_emergency = ?
     WHERE id = ?`,
    backfill.fullName,
    relationship,
    backfill.phone ?? null,
    data.email ?? null,
    data.isPickup ? 1 : 0,
    data.isEmergency ? 1 : 0,
    String(contactId)
  );
  // KID-142: re-link on the (possibly new) email so an email change grants
  // access to every sibling carrying that address.
  await autoLinkSiblingsForContact({
    childId: String(existing.child_id),
    email: data.email,
  });
  return (await queryGet("SELECT * FROM contact WHERE id = ?", String(contactId)))!;
}

/** KID-2570: remove one contact row (parent-side "manage child contacts").
 *  Scoped callers verify the row belongs to the child they may manage before
 *  calling this. */
export async function deleteContact(contactId: string): Promise<void> {
  await queryRun("DELETE FROM contact WHERE id = ?", String(contactId));
}

/** KID-112: backfill helper — maps every legacy free-text relationship to the enum. */
export async function normalizeAllContactRelationships(): Promise<{ updated: number }> {
  const { normalizeLegacyRelationship, isContactRelationship } = await import("./contact-relationship");
  const rows = await queryAll("SELECT id, relationship FROM contact");
  let updated = 0;
  for (const row of rows) {
    const current = String(row.relationship ?? "");
    if (isContactRelationship(current)) continue;
    const next = normalizeLegacyRelationship(current);
    await queryRun("UPDATE contact SET relationship = ? WHERE id = ?", next, row.id);
    updated++;
  }
  const links = await queryAll("SELECT id, role FROM family_member");
  for (const link of links) {
    const current = String(link.role ?? "");
    if (isContactRelationship(current)) continue;
    const next = normalizeLegacyRelationship(current);
    await queryRun("UPDATE family_member SET role = ? WHERE id = ?", next, link.id);
    updated++;
  }
  return { updated };
}

export async function listContacts(childId: string): Promise<Row[]> {
  return queryAll("SELECT * FROM contact WHERE child_id = ? ORDER BY full_name", childId);
}

/** KID-143: the contact columns that may be copied from an earlier same-email
 *  parent profile when the new submission leaves them empty. `email`,
 *  `child_id`, `is_pickup` and `is_emergency` are deliberately NOT merged:
 *  they are per-child or per-submission facts, not personal profile data.
 *  Documented in docs/CONTACT_AND_ACCOUNTS.md.
 */
export const SAME_EMAIL_MERGED_FIELDS = ["fullName", "phone", "relationship"] as const;

export type SameEmailMergedField = (typeof SAME_EMAIL_MERGED_FIELDS)[number];

export type SameEmailBackfill = {
  fullName: string;
  phone?: string;
  relationship?: string;
  /** Where the copied values came from. `none` means nothing was copied. */
  source: "earliest-contact" | "account" | "none";
  sourceContactId?: string;
  /** Which fields were actually filled in (everything else was already set). */
  filled: SameEmailMergedField[];
};

/** KID-143: resolve a relationship value for a write. Valid enum values pass
 *  through; anything else goes through the KID-112 strict parser, which throws
 *  on invalid input rather than silently defaulting.
 */
async function resolveContactRelationship(raw: unknown): Promise<string> {
  const { isContactRelationship, parseContactRelationship } = await import("./contact-relationship");
  const value = String(raw ?? "").trim();
  if (isContactRelationship(value)) return value;
  return parseContactRelationship(value);
}

/** KID-143: fill the gaps in a newly added / edited contact from the parent
 *  profile that already exists for the same email address, so one parent is
 *  not represented four different ways across their children.
 *
 *  Rules (all four are acceptance criteria on KID-143):
 *  - Source = the **earliest** same-email `contact` row (`created_at ASC`), the
 *    one that was created first. A later correction to one child's contact
 *    must not become the profile every future submission copies.
 *  - Only *empty* incoming values are filled. A non-empty value is never
 *    overwritten.
 *  - Matching is case-insensitive and whitespace-trimmed on both sides, using
 *    the shared `normalizeParentEmail` key.
 *  - Nothing is written back to the source row; existing data is untouched.
 *
 *  When no contact exists yet the registered parent `account` full name is used
 *  as the only earlier profile. `excludeContactId` keeps the edit path from
 *  copying a row into itself.
 */
export async function backfillContactFromSameEmail(
  data: {
    email?: string | null;
    fullName?: string | null;
    phone?: string | null;
    relationship?: string | null;
  },
  opts: { excludeContactId?: string | null } = {}
): Promise<SameEmailBackfill> {
  const email = normalizeParentEmail(data.email);
  const givenName = String(data.fullName ?? "").trim();
  const givenPhone = String(data.phone ?? "").trim();
  const givenRelationship = String(data.relationship ?? "").trim();
  const filled: SameEmailMergedField[] = [];
  const noop = (): SameEmailBackfill => ({
    fullName: givenName,
    phone: givenPhone || undefined,
    relationship: givenRelationship || undefined,
    source: "none",
    filled,
  });

  // No address on the submission: nothing to match, so nothing to backfill.
  if (!email) return noop();

  const excludeId = String(opts.excludeContactId ?? "").trim();

  // The original profile for this address: the first contact ever stored with
  // it (excluding the row being edited, if any).
  const source = await queryGet(
    `SELECT id, full_name, phone, relationship
     FROM contact
     WHERE lower(trim(email)) = ? AND id <> ?
     ORDER BY created_at ASC, id ASC
     LIMIT 1`,
    email,
    excludeId
  );
  let sourceName = "";
  let sourcePhone = "";
  let sourceRelationship = "";
  let kind: SameEmailBackfill["source"] = "none";
  let sourceContactId: string | undefined;
  if (source) {
    kind = "earliest-contact";
    sourceContactId = String(source.id);
    sourceName = String(source.full_name ?? "").trim();
    sourcePhone = String(source.phone ?? "").trim();
    sourceRelationship = String(source.relationship ?? "").trim();
  }

  // The registered account is the other already-existing profile for an
  // address (a parent who activated an invite before this child was added).
  if (!sourceName) {
    const account = await queryGet("SELECT full_name FROM account WHERE lower(trim(email)) = ?", email);
    const accountName = String(account?.full_name ?? "").trim();
    if (accountName) {
      sourceName = accountName;
      if (kind === "none") kind = "account";
    }
  }

  const fullName = givenName || sourceName || "—";
  const phone = givenPhone || sourcePhone || undefined;
  const relationship = givenRelationship || sourceRelationship || undefined;
  if (!givenName && fullName !== "—") filled.push("fullName");
  if (!givenPhone && phone) filled.push("phone");
  if (!givenRelationship && relationship) filled.push("relationship");

  return {
    fullName,
    phone,
    relationship,
    source: filled.length > 0 ? kind : "none",
    sourceContactId,
    filled,
  };
}

// ---------- Parent linking / invites ----------
export async function createInvite(
  instituteId: string,
  childId: string | null,
  email: string,
  code: string,
  role: string = "parent"
): Promise<Row> {
  const { parseContactRelationship } = await import("./contact-relationship");
  const inviteRole = parseContactRelationship(String(role ?? "parent").trim() || "parent");
  const id = uid();
  // `invite.role` exists after the KID-112 migration; older databases fall
  // back to the original 5-column insert.
  try {
    await queryRun(
      "INSERT INTO invite (id, institute_id, child_id, email, code, role) VALUES (?, ?, ?, ?, ?, ?)",
      id,
      instituteId,
      childId,
      email.toLowerCase(),
      code,
      inviteRole
    );
  } catch {
    await queryRun(
      "INSERT INTO invite (id, institute_id, child_id, email, code) VALUES (?, ?, ?, ?, ?)",
      id,
      instituteId,
      childId,
      email.toLowerCase(),
      code
    );
  }
  return (await queryGet("SELECT * FROM invite WHERE id = ?", id))!;
}

export async function getInviteByCode(code: string): Promise<Row | undefined> {
  return queryGet("SELECT * FROM invite WHERE code = ?", code);
}

/** Link an account to a child. Idempotent: calling it repeatedly for the same
 *  pair keeps exactly one `family_member` row.
 *
 *  KID-142: the INSERT relies on the unique index added by
 *  supabase/migrations/0017_family_member_unique.sql (and its SQLite mirror).
 *  Before that index existed `ON CONFLICT DO NOTHING` never fired and every
 *  call inserted a duplicate row, so re-running the sibling auto-link fanned
 *  the parent's children list out with repeats. The explicit UPDATE keeps the
 *  stored role in sync when the link already exists.
 */
export async function linkFamily(accountId: string, childId: string, role: string = "parent"): Promise<void> {
  const { parseContactRelationship } = await import("./contact-relationship");
  const linkRole = parseContactRelationship(String(role ?? "parent").trim() || "parent");
  await queryRun(
    "INSERT INTO family_member (id, account_id, child_id, role) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING",
    uid(),
    accountId,
    childId,
    linkRole
  );
  // Keep the stored role in sync when the link already exists (upsert is a
  // no-op on conflict, so update explicitly).
  await queryRun("UPDATE family_member SET role = ? WHERE account_id = ? AND child_id = ?", linkRole, accountId, childId);
}

/** KID-112: all family-link roles for an account (drives access enforcement). */
export async function familyRolesForAccount(accountId: string): Promise<string[]> {
  return memo(`familyRoles:${accountId}`, async () => {
    const rows = await queryAll("SELECT role FROM family_member WHERE account_id = ?", accountId);
    return rows.map((r) => String(r.role ?? "parent"));
  });
}

/** KID-112: effective access across all linked children (most permissive wins). */
export async function familyAccessForAccount(accountId: string): Promise<"parent" | "family" | "pickup" | "no_access" | null> {
  return memo(`familyAccess:${accountId}`, async () => {
    const { effectiveAccess } = await import("./contact-relationship");
    return effectiveAccess(await familyRolesForAccount(accountId));
  });
}

/** KID-2570: the account's family-link role for ONE child. The account-wide
 *  helper above uses the most permissive role across every child, which is the
 *  wrong scope for "may this parent edit THIS child". */
export async function familyRoleForChild(accountId: string, childId: string): Promise<string | null> {
  const row = await queryGet(
    "SELECT role FROM family_member WHERE account_id = ? AND child_id = ? LIMIT 1",
    accountId,
    childId
  );
  return row ? String(row.role ?? "parent") : null;
}

export async function familiesForAccount(accountId: string): Promise<Row[]> {
  return queryAll(
    `SELECT c.*, r.name AS room_name, fm.role AS link_role
     FROM family_member fm
     JOIN child c ON c.id = fm.child_id
     LEFT JOIN room r ON r.id = c.room_id
     WHERE fm.account_id = ? AND c.active = 1`,
    accountId
  );
}

/** KID-152: the institutes an account belongs to.
 *
 *  `account` has no `institute_id` column — a parent may have children at more
 *  than one centre — so "the centre this account belongs to" has to be derived
 *  from first-class records. This is the single runtime definition of that
 *  derivation, and it is the same rule migration
 *  0018/0019_sibling_family_link_backfill* implements, so a link the backfill
 *  refuses is refused here too:
 *
 *    1. Invite rows addressed to the account's email. `registerAction` refuses
 *       to create a parent account without a valid invite code, and that row
 *       survives registration with its `institute_id` intact (registration only
 *       flips `status` to 'accepted'). So for every parent the daycare itself
 *       onboarded, the invite is that centre's own record of "this address is a
 *       parent here". Invite status is deliberately not filtered: the consumed
 *       invite is precisely the one that matters, and a pending invite is the
 *       daycare saying the same thing before the parent accepted.
 *    2. `family_member` links the account already holds. Access already granted
 *       is legitimate by definition, and it is what anchors a parent whose
 *       children were enrolled before the invite flow existed.
 *
 *  Nothing else counts. In particular a `contact` row does NOT: a contact can be
 *  typed at any centre for any address, so inferring tenancy from one is exactly
 *  the KID-152 defect. A contact is the *subject* of the link, never its
 *  evidence.
 *
 *  An account with neither source belongs to no centre and gets no links. That
 *  is deliberate and recoverable: the account starts linking the moment the
 *  daycare issues an invite or a family link is made for it, and both are the
 *  daycare's own action rather than a guess made from an email address.
 */
export async function instituteIdsForAccount(accountId: string): Promise<string[]> {
  return memo(`instituteIds:${accountId}`, async () => {
    const rows = await queryAll(
      `SELECT institute_id FROM (
         SELECT c.institute_id AS institute_id
         FROM family_member fm
         JOIN child c ON c.id = fm.child_id
         WHERE fm.account_id = ?
         UNION
         SELECT i.institute_id AS institute_id
         FROM account a
         JOIN invite i ON lower(trim(i.email)) = lower(trim(a.email))
         WHERE a.id = ?
       ) owned
       WHERE institute_id IS NOT NULL`,
      accountId,
      accountId
    );
    return rows.map((r) => String(r.institute_id));
  });
}

/** KID-199.3: the staff row an account is linked to implies its institute —
 *  the staff half of tenancy (`instituteIdsForAccount` returns only the
 *  parent/invite/family-derived set and must stay untouched: it is the KID-152
 *  gate's own definition).
 */
export async function staffInstituteIdForAccount(accountId: string): Promise<string | undefined> {
  return memo(`staffInstitute:${accountId}`, async () => {
    const row = await queryGet(
      "SELECT s.institute_id FROM account a JOIN staff s ON s.id = a.staff_id WHERE a.id = ?",
      accountId
    );
    return row?.institute_id ? String(row.institute_id) : undefined;
  });
}

/** KID-199.3: the institutes the account is that daycare's own record of —
 *  staff membership (staff row) plus the parent-derived set above. Ordered by
 *  institute `created_at` so a multi-centre parent resolves deterministically
 *  to their earliest centre, the same rule the old "first institute" code
 *  accidentally used for everyone.
 *
 *  An institute referenced by tenancy but missing from `institute` is dropped
 *  rather than crashing every portal page.
 */
export async function tenancyInstitutesForAccount(accountId: string): Promise<Row[]> {
  return memo(`tenancy:${accountId}`, async () => {
    const ids = new Set<string>();
    const staffIid = await staffInstituteIdForAccount(accountId);
    if (staffIid) ids.add(staffIid);
    for (const iid of await instituteIdsForAccount(accountId)) ids.add(iid);
    if (ids.size === 0) return [];
    const placeholders = [...ids].map(() => "?").join(", ");
    const rows = await queryAll(
      `SELECT * FROM institute WHERE id IN (${placeholders}) ORDER BY created_at`,
      ...[...ids]
    );
    return rows;
  });
}

/** KID-199.3: session-aware tenant primary. Staff resolve to their own
 *  daycare's institute; parents to their earliest matching one; anything else
 *  (owner without a staff link, platform operator) falls back to the legacy
 *  "first institute" ordering so single-tenant deployments and seeded demos
 *  keep working exactly as before.
 */
export async function primaryInstituteIdForAccount(accountId: string): Promise<string> {
  return memo(`primaryInstitute:${accountId}`, async () => {
    const insts = await tenancyInstitutesForAccount(accountId);
    if (insts.length > 0) return String(insts[0].id);
    const row = await queryGet("SELECT id FROM institute ORDER BY created_at LIMIT 1");
    return String(row?.id ?? "");
  });
}

/** KID-199.3: true when every institute the account belongs to is disabled.
 *  This is the active-flag gate shared by login and portal/parent entry. A
 *  platform operator (no tenancy rows) and an account with no tenancy at all are
 *  never "disabled" by this check — they are handled by their own paths.
 */
export async function isTenancyDisabled(accountId: string): Promise<boolean> {
  return memo(`tenancyDisabled:${accountId}`, async () => {
    const insts = await tenancyInstitutesForAccount(accountId);
    return insts.length > 0 && insts.every((i) => Number(i.active ?? 1) === 0);
  });
}

/** KID-245: true when the account's whole tenancy is disabled BECAUSE OF
 *  BILLING — at least one of its (all-disabled) institutes carries an unpaid
 *  overdue invoice. This is what lets the login gate show the "temporarily
 *  blocked, contact us" billing message instead of the generic manual-disable
 *  message; lib/actions.ts tenancyDisabledError and lib/require.ts both use
 *  it. An institute disabled by hand (no overdue invoice) reads false. */
export async function isTenancyBillingBlocked(accountId: string): Promise<boolean> {
  return memo(`tenancyBillingBlocked:${accountId}`, async () => {
    const insts = await tenancyInstitutesForAccount(accountId);
    if (insts.length === 0 || !insts.every((i) => Number(i.active ?? 1) === 0)) return false;
    for (const inst of insts) {
      if (await hasOverdueInvoice(String(inst.id))) return true;
    }
    return false;
  });
}

/** KID-199.4: every daycare for the /platform surface — subscription flag plus
 *  owner/staff counts resolved in one grouped query (no per-tenant fan-out). covers any staff record at the daycare; owner accounts are the
 *  logins (`role = 'owner'`) linked through `account.staff_id` — the seeded
 *  owner login sits on an `admin`-role staff row, so the login role is the one
 *  that describes ownership.
 */
export async function listInstitutesForPlatform(): Promise<Row[]> {
  return queryAll(
    `SELECT i.*,
            COUNT(DISTINCT s.id) AS staff_count,
            COUNT(DISTINCT CASE WHEN a.role = 'owner' THEN a.id END) AS owner_count
     FROM institute i
     LEFT JOIN staff s ON s.institute_id = i.id
     LEFT JOIN account a ON a.staff_id = s.id
     GROUP BY i.id
     ORDER BY i.created_at`
  );
}

/** KID-199.4: create a brand-new daycare from the /platform surface: the
 *  institute plus its first owner, mirroring the seed.ts convention that every
 *  login carries the `account.staff_id` of the staff row it belongs to. That
 *  link is what tenant resolution (lib/tenant.ts) reads — without it the new
 *  owner would silently fall back to the legacy "first institute" rule and see
 *  the wrong daycare's data, so it is created here, not left to follow-up.
 *  Throws when the owner email already has an account (the /platform action
 *  surfaces that as a field error, not a digest page).
 */
export async function createDaycare(data: {
  name: string;
  primaryColor?: string;
  accentColor?: string;
  font?: string;
  logoUrl?: string | null;
  /** KID-199.4r: number of branch rows to create — "Main" first, then
   *  "Branch 2".."Branch N". Defaults to 1; clamped to 1..20. */
  branches?: number;
  /** KID-199.3r: explicit subdomain (sunshine.<apex> → "sunshine"). Blank
   *  derives a slug from the name; collisions get -2/-3 suffixes. */
  subdomain?: string;
  /** KID-2436: the center's IANA timezone (working-hours rules). Defaults to
   *  the platform's operating timezone; the owner can change it in settings. */
  timeZone?: string;
  /** KID-244: the subscription the operator picked at creation — the billing
   *  row is written in the same logical step, so a daycare never exists
   *  without one. KID-2435 v3 removed the annual product: demo or monthly. */
  billing?: {
    plan?: BillingPlan;
    bandKey?: string;
    monthlyRateEgp?: number;
    perChildRateEgp?: number;
    freeChildThreshold?: number;
  };
  ownerEmail: string;
  ownerPassword: string;
  ownerFullName: string;
}): Promise<{ instituteId: string; branchIds: string[]; ownerStaffId: string; ownerAccountId: string }> {
  const name = data.name.trim();
  if (!name) throw new Error("daycare-name-required");
  const ownerEmail = data.ownerEmail.trim().toLowerCase();
  if (!ownerEmail || !data.ownerPassword) throw new Error("owner-credentials-required");
  const { createAccount, findAccountByEmail } = await import("./auth");
  if (await findAccountByEmail(ownerEmail)) throw new Error("owner-email-in-use");

  const institute = await seedInstitute({
    name,
    primaryColor: data.primaryColor,
    accentColor: data.accentColor,
    font: data.font,
    logoUrl: data.logoUrl ?? null,
    subdomain: data.subdomain ?? "",
    timeZone: data.timeZone,
  });
  const instituteId = String(institute.id);
  // KID-199.4r: the board's "number of branches" field — one branch row per
  // branch, "Main" named first. Clamped so a bad form value can't fan out.
  const branchCount = Number.isFinite(Number(data.branches))
    ? Math.min(Math.max(Math.round(Number(data.branches)), 1), 20)
    : 1;
  const branchIds: string[] = [];
  for (let i = 0; i < branchCount; i++) {
    const branch = await createBranch(instituteId, i === 0 ? "Main" : `Branch ${i + 1}`);
    branchIds.push(String(branch.id));
  }
  const ownerStaff = await createStaff({
    instituteId,
    fullName: data.ownerFullName.trim() || name,
    role: "owner",
  });
  const ownerAccount = await createAccount({
    email: ownerEmail,
    password: data.ownerPassword,
    fullName: data.ownerFullName.trim() || name,
    role: "owner",
  });
  await queryRun(
    "UPDATE account SET staff_id = ? WHERE id = ?",
    String(ownerStaff.id),
    String(ownerAccount.id)
  );
  await syncChatwootContactForAccount(String(ownerAccount.id));
  // KID-244: write the billing row in the same logical step. firstCycleStart
  // is the 1st of the month AFTER the institute's own created_at (signup
  // month free) — read back from the row, never from "now" at write time, so
  // a delayed write still bills from the day the daycare actually signed up.
  const { updateDaycareBilling } = await import("./billing");
  const createdAt = institute.created_at ? new Date(String(institute.created_at)) : new Date();
  await updateDaycareBilling(instituteId, {
    plan: data.billing?.plan ?? "demo",
    bandKey: data.billing?.bandKey,
    monthlyRateEgp: data.billing?.monthlyRateEgp,
    perChildRateEgp: data.billing?.perChildRateEgp,
    freeChildThreshold: data.billing?.freeChildThreshold,
    firstCycleStart: Number.isNaN(createdAt.getTime())
      ? undefined
      : nextMonthStart(createdAt),
  });
  return {
    instituteId,
    branchIds,
    ownerStaffId: String(ownerStaff.id),
    ownerAccountId: String(ownerAccount.id),
  };
}

/** KID-199.3: enable/disable a daycare (platform operator action, KID-199.4 UI).
 *  KID-2435 v3: a disable records WHY. Only a manual disable blocks login now;
 *  billing produces read-only access instead (lib/billing isInstituteReadOnly). */
export async function setInstituteActive(
  instituteId: string,
  active: boolean,
  reason: "manual" | "billing" | null = active ? null : "manual"
): Promise<void> {
  await queryRun(
    "UPDATE institute SET active = ?, disabled_reason = ? WHERE id = ?",
    active ? 1 : 0,
    active ? null : reason,
    instituteId
  );
  invalidateHotCache(`institute:${instituteId}`);
}

/** KID-152: read-only tenant check for the deploy gate — the measurement QA
 *  asked for instead of an assumption about whether existing cross-institute
 *  rows need a cleanup migration.
 *
 *  A row is reported when the account has no tenancy evidence at the child's
 *  institute **other than that row itself**. Two details make the measurement
 *  trustworthy:
 *
 *  - The account's *own* other links are excluded from its evidence
 *    (`fm2.id <> fm.id`). Including them would make the check self-referential:
 *    a leaked row is itself a `family_member` row, so a leaked account would
 *    justify its own leak and the count would read 0 on a database that is
 *    leaking. A measurement that cannot see the defect is worse than none.
 *  - `has_other_justification` reports whether the account is evidenced
 *    *anywhere* else — another link, or any invite addressed to it. This is the
 *    guard the repair DELETE needs: a row is safe to remove only when the
 *    account has some other justification, so a legitimate lone link (a parent
 *    enrolled before the invite flow, one child, no invite) is never deleted as
 *    a false positive. Those rows still appear here, flagged
 *    `has_other_justification: false`, because the gate should see them and
 *    decide, not have them silently excluded.
 *
 *  Never writes. `ensureSchema()` is not called, so this is safe to run against
 *  production: it must not trigger a migration.
 */
export async function crossInstituteFamilyMemberRows(): Promise<
  {
    family_member_id: string;
    account_id: string;
    child_id: string;
    institute_id: string;
    email: string;
    has_other_justification: boolean;
  }[]
> {
  const rows = await queryAll(
    `SELECT fm.id AS family_member_id, fm.account_id AS account_id, fm.child_id AS child_id,
            c.institute_id AS institute_id, a.email AS email,
            CASE WHEN (
              EXISTS (SELECT 1 FROM family_member fm3
                      WHERE fm3.account_id = fm.account_id AND fm3.id <> fm.id)
              OR EXISTS (SELECT 1 FROM account a3
                         JOIN invite i3 ON lower(trim(i3.email)) = lower(trim(a3.email))
                         WHERE a3.id = fm.account_id)
            ) THEN 1 ELSE 0 END AS has_other_justification
     FROM family_member fm
     JOIN child c ON c.id = fm.child_id
     JOIN account a ON a.id = fm.account_id
     WHERE NOT EXISTS (
       SELECT 1 FROM (
         SELECT c2.institute_id AS institute_id
         FROM family_member fm2
         JOIN child c2 ON c2.id = fm2.child_id
         WHERE fm2.account_id = fm.account_id AND fm2.id <> fm.id
         UNION
         SELECT i.institute_id AS institute_id
         FROM account a2
         JOIN invite i ON lower(trim(i.email)) = lower(trim(a2.email))
         WHERE a2.id = fm.account_id
       ) owned
       WHERE owned.institute_id = c.institute_id
     )
     ORDER BY c.institute_id, a.email`
  );
  return rows.map((r) => ({
    family_member_id: String(r.family_member_id),
    account_id: String(r.account_id),
    child_id: String(r.child_id),
    institute_id: String(r.institute_id),
    email: String(r.email ?? ""),
    has_other_justification: Number(r.has_other_justification) === 1
  }));
}

/** KID-142: grant a parent account access to every child in the same institute
 *  whose contact record shares that email address. Uses the contact
 *  relationship as the family-link access role (KID-112). Idempotent:
 *  linkFamily upserts on (account_id, child_id), so re-running this is safe.
 *
 *  Email matching is case-insensitive and trimmed on both sides.
 *
 *  KID-152: `instituteId` narrows the search but does not authorise it. Before
 *  this fix the only institute predicate was `WHERE c.institute_id = ?`, and the
 *  caller derives that value from the *contact's own child*
 *  (`autoLinkSiblingsForContact`) — so the check was trivially satisfied: it
 *  confirmed the child sits at the same centre as the contact being added, which
 *  says nothing about which centres the account belongs to. One `addContact` at
 *  a second centre therefore handed a parent at centre A access to centre B's
 *  child. The tenant boundary is now the account's own institute set
 *  (`instituteIdsForAccount`), and a child at a centre the account has no
 *  association with is never a candidate. A genuinely multi-centre account is
 *  still linked at each centre it is on file at.
 */
export async function linkSiblingsByParentEmail(
  accountId: string,
  email: string,
  instituteId: string,
  excludeChildId?: string | null
): Promise<{ linkedChildIds: string[] }> {
  const { isContactRelationship, parseContactRelationship } = await import("./contact-relationship");
  const normalizedEmail = normalizeParentEmail(email);
  if (!normalizedEmail || !instituteId) return { linkedChildIds: [] };

  // KID-152: the tenant gate. Refuse before touching a single child rather than
  // filtering afterwards, so no code path can link a cross-institute child.
  const ownedInstituteIds = await instituteIdsForAccount(accountId);
  if (!ownedInstituteIds.includes(instituteId)) {
    console.warn(
      `KID-152 linkSiblingsByParentEmail: account ${accountId} has no association with institute ${instituteId} — sibling auto-link refused`
    );
    return { linkedChildIds: [] };
  }

  const rows = await queryAll(
    `SELECT DISTINCT c.id AS child_id, co.relationship
     FROM contact co
     JOIN child c ON c.id = co.child_id
     WHERE c.institute_id = ? AND lower(trim(co.email)) = ?`,
    instituteId,
    normalizedEmail
  );

  const linkedChildIds: string[] = [];
  for (const row of rows) {
    const childId = String(row.child_id);
    if (excludeChildId && childId === excludeChildId) continue;
    const role = isContactRelationship(String(row.relationship))
      ? String(row.relationship)
      : parseContactRelationship(String(row.relationship ?? "parent"));
    await linkFamily(accountId, childId, role);
    linkedChildIds.push(childId);
  }
  return { linkedChildIds };
}

/** KID-142: case-insensitive, trimmed parent-email key used for sibling
 *  matching. One definition so create, update, and the register path can never
 *  drift apart on how an address is normalized.
 */
export function normalizeParentEmail(email: unknown): string {
  return String(email ?? "").trim().toLowerCase();
}

/** KID-142: a contact was just created or updated for `childId` with `email`.
 *  Any parent account that already owns that address now gets access to every
 *  child in the institute carrying the same parent email — this is the
 *  "create a second child with the same parent email" path from the issue.
 *
 *  KID-152: the institute below is the *contact's* centre, so it is a narrowing
 *  scope only. `linkSiblingsByParentEmail` gates the grant on the account's own
 *  institute set, which is what keeps a contact typed at one centre from linking
 *  a parent who belongs to another. Resolving the account by email here is safe
 *  precisely because the tenant decision is made downstream, not here.
 *
 *  Returns the accounts that gained a child and the children they gained, so
 *  callers can log/report the outcome. An account that matched by email but was
 *  refused at the tenant boundary is not reported as linked. Never throws: a
 *  failed auto-link must not roll back the contact write the staff member just
 *  made.
 */
export async function autoLinkSiblingsForContact(input: {
  childId: string;
  email?: string | null;
  instituteId?: string | null;
}): Promise<{ linkedAccountIds: string[]; linkedChildIds: string[] }> {
  try {
    const email = normalizeParentEmail(input.email);
    if (!email) return { linkedAccountIds: [], linkedChildIds: [] };

    const instituteId =
      String(input.instituteId ?? "").trim() ||
      String(
        (
          await queryGet("SELECT institute_id FROM child WHERE id = ?", String(input.childId))
        )?.institute_id ?? ""
      ).trim();
    if (!instituteId) return { linkedAccountIds: [], linkedChildIds: [] };

    // Only parent-role accounts are auto-linked. Staff/admin accounts must
    // never gain family access as a side effect of a contact edit.
    const accounts = await queryAll(
      "SELECT id FROM account WHERE lower(trim(email)) = ? AND role = 'parent'",
      email
    );
    if (accounts.length === 0) return { linkedAccountIds: [], linkedChildIds: [] };

    const linkedAccountIds: string[] = [];
    const linkedChildIds = new Set<string>();
    for (const account of accounts) {
      const accountId = String(account.id);
      // Include the contact's own child: the account may not be linked to it
      // yet, and that is exactly the access the issue asks for.
      const result = await linkSiblingsByParentEmail(accountId, email, instituteId);
      if (result.linkedChildIds.length === 0) continue;
      linkedAccountIds.push(accountId);
      for (const childId of result.linkedChildIds) linkedChildIds.add(childId);
    }
    return { linkedAccountIds, linkedChildIds: [...linkedChildIds] };
  } catch (err) {
    console.error(
      `KID-142 autoLinkSiblingsForContact failed for child ${String(input.childId)}:`,
      err instanceof Error ? err.message : err
    );
    return { linkedAccountIds: [], linkedChildIds: [] };
  }
}

// ---------- Check-in / attendance (daily loop) ----------
export async function checkChildInOut(data: {
  childId: string;
  accountId: string;
  type: "in" | "out";
  isEdit?: boolean;
}): Promise<Row> {
  const id = uid();
  await queryRun("INSERT INTO check_in (id, child_id, account_id, type, is_edit) VALUES (?, ?, ?, ?, ?)", id, data.childId, data.accountId, data.type, data.isEdit ? 1 : 0);
  return (await queryGet("SELECT * FROM check_in WHERE id = ?", id))!;
}

// KID-1371: the user-facing check-in/pickup-time write. Same rules as
// checkChildInOut plus two pickup-loop guarantees:
//   1. the recorded moment is the validated decision's timestamp (`at`,
//      default "now") — the callers validate it with lib/pickup-policy.ts
//      BEFORE writing, so a past/cross-day/blob value can never reach here,
//   2. one entry per child per day: a redundant same-type re-registration
//      (double tap, mobile retry, deliberate "set it again") collapses into
//      an UPDATE of today's pending entry instead of stacking a duplicate
//      row. The UPDATE only fires when this type IS the child's latest
//      ledger event today — alternating in→out→in stays a fresh arrival row
//      so real history (arrival at 08:00, pickup at 15:00, canceled pickup
//      at 15:20 → back in) is never overwritten with the "cancel today's
//      entry" transition.
export async function registerCheckInOut(data: {
  childId: string;
  accountId: string;
  type: "in" | "out";
  at?: Date;
  /** KID-2503: geofence audit data. Coordinates are optional (center fence
   *  off, or an admin override); the server action already validated them. */
  lat?: number;
  lng?: number;
  accuracyM?: number | null;
  override?: boolean;
}): Promise<{ row: Row; wasUpdate: boolean }> {
  const at = data.at ?? new Date();
  const iso = at.toISOString();
  const lat = data.lat ?? null;
  const lng = data.lng ?? null;
  const accuracy = data.accuracyM ?? null;
  const override = data.override ? 1 : 0;
  // KID-2504 (extends KID-2437): "today" for the one-entry-per-day dedupe is
  // the CENTER-LOCAL day, exactly the day todayStatus/attendanceOn read. A
  // UTC `date(recorded_at)` lookup drifts near midnight and could miss the
  // child's earlier pair, stacking a duplicate or updating the wrong entry.
  const child = await queryGet(
    "SELECT institute_id, first_name, last_name FROM child WHERE id = ?",
    data.childId
  );
  const instituteId = String(child?.institute_id ?? "");
  const childName = `${child?.first_name ?? ""} ${child?.last_name ?? ""}`.trim();
  const timeZone = instituteId
    ? (await getCenterSchedule(instituteId)).timeZone
    : normalizeTimeZone(undefined);
  const day = zonedDateKey(at, timeZone);
  const range = centerDayRange("recorded_at", day, timeZone);
  const lastToday = await queryGet(
    `SELECT id, type FROM check_in WHERE child_id = ? AND ${range.sql} ORDER BY recorded_at DESC, id DESC LIMIT 1`,
    data.childId,
    ...range.args
  );
  const priorSameType =
    lastToday && String(lastToday.type) === data.type
      ? lastToday
      : undefined;
  if (priorSameType) {
    await queryRun(
      "UPDATE check_in SET recorded_at = ?, is_edit = 1, lat = ?, lng = ?, accuracy_m = ?, geofence_override = ? WHERE id = ?",
      iso,
      lat,
      lng,
      accuracy,
      override,
      String(priorSameType.id)
    );
    if (data.type === "out") {
      // The in-place update IS the pickup-time change — the same minute
      // dedupes on the shared ref, a moved time emits fresh.
      await notifyTeachersPickupTime(data.childId, at);
    }
    // KID-2640: manual check-in/out notifies the child's parents (in-app +
    // push) on every user-facing registration, including an in-place update.
    await notifyParentsManualAttendance({
      childId: data.childId,
      childName,
      instituteId,
      timeZone,
      type: data.type,
      at,
    });
    return {
      row: {
        ...(priorSameType as Row),
        recorded_at: iso,
        is_edit: 1,
        lat,
        lng,
        accuracy_m: accuracy,
        geofence_override: override,
      },
      wasUpdate: true,
    };
  }
  const id = uid();
  await queryRun(
    "INSERT INTO check_in (id, child_id, account_id, type, is_edit, recorded_at, lat, lng, accuracy_m, geofence_override) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?)",
    id,
    data.childId,
    data.accountId,
    data.type,
    iso,
    lat,
    lng,
    accuracy,
    override
  );
  const row = (await queryGet("SELECT * FROM check_in WHERE id = ?", id))!;
  if (data.type === "out") await notifyTeachersPickupTime(data.childId, at);
  // KID-2640 (founder decision 2026-12-29): manual check-in and check-out
  // send the child's parents a durable notification + push. Bus arrivals and
  // the end-of-day sweep have their own notifications; this covers every
  // manual path (web parent/staff action + mobile route) because both call
  // registerCheckInOut.
  await notifyParentsManualAttendance({
    childId: data.childId,
    childName,
    instituteId,
    timeZone,
    type: data.type,
    at,
  });
  return { row, wasUpdate: false };
}

// KID-2640: parent notification for a manual child check-in / check-out.
// Recipients are the child's linked parent accounts (`parentAccountIdsForChild`
// — the same audience bus transitions notify). The ref pins the child, type,
// center-local day and minute, so a double-tap retry dedupes while a changed
// time or a new day emits fresh. Failures stay best-effort: logged, never
// thrown into the attendance write.
async function notifyParentsManualAttendance(data: {
  childId: string;
  childName: string;
  instituteId: string;
  timeZone: string;
  type: "in" | "out";
  at: Date;
}): Promise<void> {
  try {
    const parents = await parentAccountIdsForChild(data.childId);
    if (parents.length === 0) return;
    const parts = zonedParts(data.at, data.timeZone);
    const minute = `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
    const day = zonedDateKey(data.at, data.timeZone);
    const iso = data.at.toISOString();
    const action = data.type === "in" ? "checkin" : "checkout";
    await emitNotifications({
      instituteId: data.instituteId || null,
      accountIds: parents,
      activity: "attendance",
      kind: data.type === "in" ? "check_in" : "check_out",
      payload: {
        childId: data.childId,
        childName: data.childName,
        at: iso,
        source: "manual",
      },
      ref: `manual-${action}-${data.childId}-${day}-${minute}`,
      createdAt: iso,
    });
  } catch (err) {
    console.error(
      `KID-2640 manual ${data.type} parent notification failed (child=${data.childId}):`,
      err
    );
  }
}

// KID-1385: a pickup time (the check-in ledger's 'out' event, written by the
// user-facing loop through registerCheckInOut) must notify the TEACHERS
// ASSIGNED TO THE CHILD'S CLASSROOM — the KID-215 spec item KID-1372 retests.
// Durable in-app rows land through the shared KID-474/KID-480 emitNotifications
// pipeline (so the account's existing notification/push prefs gate every
// channel; no separate push call is added). Recipient scoping:
//
//   - classroom-assigned staff accounts only (account.role staff with a
//     linked active staff row whose staff_room assignment contains the child's
//     room) — owners/admins are unscoped managers, not classroom teachers, and
//     NEVER notified,
//   - family/pickup links (parent-role accounts) are never recipients,
//   - dedup rides (account_id, ref): the ref pins child + ledger day + minute
//     (the picker's granularity), so a change of the time re-emits under a new
//     ref while a SAME-VALUE retry (double tap, network retry) inserts
//     nothing — one notification per (child, day, pickup time).
//
// The dated minute ref also re-emits on a NEW day: pickup-<childId>-<date>-
// <HH:MM>. Failures stay best-effort like every other emission site: logged,
// never thrown into the write path.
async function notifyTeachersPickupTime(childId: string, at: Date): Promise<void> {
  try {
    const child = await queryGet(
      "SELECT id, institute_id, room_id, first_name, last_name FROM child WHERE id = ?",
      childId
    );
    if (!child) return;
    const roomId = String(child.room_id ?? "");
    if (!roomId) return;
    const teachers = await queryAll(
      `SELECT DISTINCT a.id FROM account a
       JOIN staff s ON s.id = a.staff_id
       JOIN staff_room sr ON sr.staff_id = s.id
       WHERE s.institute_id = ? AND sr.room_id = ? AND s.active = 1
         AND a.role = 'staff'`,
      String(child.institute_id ?? ""),
      roomId
    );
    if (teachers.length === 0) return;
    const stampIso = at.toISOString();
    const day = stampIso.slice(0, 10);
    const minute = stampIso.slice(11, 16);
    await emitNotifications({
      instituteId: String(child.institute_id ?? ""),
      accountIds: teachers.map((t) => String(t.id)),
      activity: "attendance",
      kind: "pickup_time",
      payload: {
        childId: String(childId),
        childName: `${child.first_name ?? ""} ${child.last_name ?? ""}`.trim(),
        pickupTime: minute,
        pickupDate: day,
      },
      ref: `pickup-${String(childId)}-${day}-${minute}`,
    });
  } catch (err) {
    console.error(`KID-1385 pickup-time teacher notification failed (child=${childId}):`, err);
  }
}

// KID-2437: one UTC half-open range for a CENTER-LOCAL calendar day. The
// ledger stores UTC instants, so attendance reads must not use the server's
// `date(recorded_at)` (that is the UTC day). SQLite needs datetime() around
// both sides because seeded rows can use its space-separated default format.
// KID-2644: exported so the reminder sweeps read the same UTC day window as
// the attendance surfaces instead of hand-rolling a second day-range helper.
export function centerDayRange(
  column: string,
  day: string,
  timeZone: string
): { sql: string; args: unknown[] } {
  const { start, end } = localDayBoundsUtc(day, timeZone);
  const bounds = [start.toISOString(), end.toISOString()];
  return isPostgresMode()
    ? { sql: `${column} >= ? AND ${column} < ?`, args: bounds }
    : {
        sql: `datetime(${column}) >= datetime(?) AND datetime(${column}) < datetime(?)`,
        args: bounds,
      };
}

/** The center-local calendar day (YYYY-MM-DD) at `now`. */
export async function centerToday(instituteId: string, now = new Date()): Promise<string> {
  const { timeZone } = await getCenterSchedule(instituteId);
  return zonedDateKey(now, timeZone);
}

export async function todayStatus(
  childId: string,
  now = new Date()
): Promise<{
  checkedIn?: Row;
  checkedOut?: Row;
  lastEvent?: Row;
  /** KID-2504: the CURRENT attendance state, derived from the last event of
   *  the center-local day. `checkedIn`/`checkedOut` stay the latest row of
   *  each type for timestamp history, so "in -> out -> in" must not read as
   *  checked out just because an earlier 'out' row exists. */
  isCheckedIn: boolean;
}> {
  const child = await getChild(childId);
  const instituteId = String(child?.institute_id ?? "");
  const timeZone = instituteId ? (await getCenterSchedule(instituteId)).timeZone : undefined;
  const today = timeZone ? zonedDateKey(now, timeZone) : now.toISOString().slice(0, 10);
  const range = timeZone
    ? centerDayRange("recorded_at", today, timeZone)
    : { sql: "date(recorded_at) = ?", args: [today] };
  // KID-2504: the day can hold several check-in/out pairs; read enough rows to
  // find the latest event of each type, not just the first pair.
  const latest = await queryAll(
    `SELECT * FROM check_in WHERE child_id = ? AND ${range.sql}
     ORDER BY recorded_at DESC, id DESC LIMIT 50`,
    childId,
    ...range.args
  );
  const last = latest[0];
  return {
    checkedIn: latest.find((c) => c.type === "in"),
    checkedOut: latest.find((c) => c.type === "out"),
    lastEvent: last,
    isCheckedIn: last ? String(last.type) === "in" : false,
  };
}

export async function attendanceOn(
  instituteId: string,
  day: string,
  opts: { accountId?: string; roomId?: string; search?: string } = {}
): Promise<Row[]> {
  const conditions = ["c.institute_id = ?", "c.active = 1"];
  const args: unknown[] = [instituteId];

  // Staff members only see children in their assigned classrooms.
  let allowedRoomIds: string[] | null = null;
  if (opts.accountId) {
    allowedRoomIds = await scopedRoomIds(instituteId, opts.accountId);
  }
  if (allowedRoomIds !== null) {
    if (allowedRoomIds.length === 0) return [];
    conditions.push(`c.room_id IN (${allowedRoomIds.map(() => "?").join(", ")})`);
    args.push(...allowedRoomIds);
  }

  if (opts.roomId) {
    conditions.push("c.room_id = ?");
    args.push(opts.roomId);
  }
  if (opts.search?.trim()) {
    conditions.push("(LOWER(c.first_name) LIKE ? OR LOWER(c.last_name) LIKE ?)");
    const like = `%${opts.search.trim().toLowerCase()}%`;
    args.push(like, like);
  }

  const where = conditions.join(" AND ");
  // KID-2437: `day` is the center-local calendar day; translate it to the UTC
  // range that day occupies in the center's zone before reading the ledger.
  const { timeZone } = await getCenterSchedule(instituteId);
  const range = centerDayRange("check_in.recorded_at", day, timeZone);
  return queryAll(
    `SELECT c.id, c.first_name, c.last_name, r.name AS room_name,
            (SELECT type FROM check_in WHERE child_id = c.id AND ${range.sql} ORDER BY recorded_at DESC, id DESC LIMIT 1) AS last_event,
            -- KID-2504: the latest event's instant lets the roster compare it
            -- with the bus ledger and suppress a stale "On bus" badge.
            (SELECT recorded_at FROM check_in WHERE child_id = c.id AND ${range.sql} ORDER BY recorded_at DESC, id DESC LIMIT 1) AS last_event_at,
            (SELECT recorded_at FROM check_in WHERE child_id = c.id AND ${range.sql} AND type='in' ORDER BY recorded_at DESC, id DESC LIMIT 1) AS checked_in_at,
            (SELECT source FROM check_in WHERE child_id = c.id AND ${range.sql} AND type='in' ORDER BY recorded_at DESC, id DESC LIMIT 1) AS checked_in_source,
            (SELECT recorded_at FROM check_in WHERE child_id = c.id AND ${range.sql} AND type='out' ORDER BY recorded_at DESC, id DESC LIMIT 1) AS checked_out_at,
            -- KID-2447 + KID-2448: the source column marks a system-written
            -- row ('auto_end_of_day' or 'bus'); attendance history/exports use
            -- it only as a display marker.
            (SELECT source FROM check_in WHERE child_id = c.id AND ${range.sql} AND type='out' ORDER BY recorded_at DESC, id DESC LIMIT 1) AS checked_out_source,
            -- KID-2503: the latest event's override marker and the admin name
            -- that wrote it, so an override is visible on the roster.
            (SELECT geofence_override FROM check_in WHERE child_id = c.id AND ${range.sql} ORDER BY recorded_at DESC, id DESC LIMIT 1) AS last_event_override,
            (SELECT a.full_name FROM account a WHERE a.id = (
              SELECT account_id FROM check_in WHERE child_id = c.id AND ${range.sql} ORDER BY recorded_at DESC, id DESC LIMIT 1
            )) AS last_event_by
     FROM child c
     LEFT JOIN room r ON r.id = c.room_id
     WHERE ${where}
     ORDER BY r.name, c.first_name`,
    ...range.args,
    ...range.args,
    ...range.args,
    ...range.args,
    ...range.args,
    ...range.args,
    ...range.args,
    ...range.args,
    ...args
  );
}

// KID-2550: the per-child event log reads a center-local date range, capped at
// 30 days so a crafted query cannot walk the whole ledger.
export const ATTENDANCE_HISTORY_MAX_DAYS = 30;

/** Normalizes a requested attendance-history window against the center-local
 *  today: malformed values fall back to `today`, an inverted window collapses
 *  to its end day, and the start is clamped to the last 30 days. */
export function normalizeAttendanceHistoryRange(
  from: unknown,
  to: unknown,
  today: string
): { from: string; to: string } {
  const end = isIsoDate(to) ? String(to) : today;
  const requestedStart = isIsoDate(from) ? String(from) : end;
  const earliest = shiftIsoDate(end, -(ATTENDANCE_HISTORY_MAX_DAYS - 1));
  if (requestedStart > end) return { from: end, to: end };
  return { from: requestedStart < earliest ? earliest : requestedStart, to: end };
}

/** KID-2550: the raw check_in events for one child over a center-local window,
 *  newest first, with the writing account's name and the bus/manual/auto
 *  source marker. Read-only; callers own the child-scope check. */
export async function attendanceHistoryForChild(
  childId: string,
  opts: { from?: string; to?: string; limit?: number } = {}
): Promise<Row[]> {
  const child = await getChild(childId);
  const instituteId = String(child?.institute_id ?? "");
  if (!instituteId) return [];
  const { timeZone } = await getCenterSchedule(instituteId);
  const today = zonedDateKey(new Date(), timeZone);
  const { from, to } = normalizeAttendanceHistoryRange(opts.from, opts.to, today);
  const start = localDayBoundsUtc(from, timeZone).start.toISOString();
  const end = localDayBoundsUtc(to, timeZone).end.toISOString();
  const limit = Math.min(Math.max(opts.limit ?? 200, 1), 500);
  const range = isPostgresMode()
    ? { sql: "ci.recorded_at >= ? AND ci.recorded_at < ?", args: [start, end] }
    : {
        sql: "datetime(ci.recorded_at) >= datetime(?) AND datetime(ci.recorded_at) < datetime(?)",
        args: [start, end],
      };
  return queryAll(
    `SELECT ci.id, ci.type, ci.source, ci.is_edit, ci.recorded_at, ci.account_id,
            a.full_name AS recorded_by_name
     FROM check_in ci
     LEFT JOIN account a ON a.id = ci.account_id
     WHERE ci.child_id = ? AND ${range.sql}
     ORDER BY ci.recorded_at DESC, ci.id DESC
     LIMIT ?`,
    childId,
    ...range.args,
    limit
  );
}

// ---------- Working hours + auto check-out (KID-55 item 3 / KID-58) ----------
export async function saveWorkingHours(instituteId: string, week: WorkingWeek): Promise<void> {
  await updateInstitute(instituteId, { opening_hours: encodeWorkingHours(week) });
}

export async function getWorkingHours(instituteId: string): Promise<WorkingWeek> {
  const inst = await getInstitute(instituteId);
  return normalizeWorkingHours(inst?.opening_hours);
}

/** KID-2436: one read for both halves of the working-hours config — the
 *  per-day open/close table AND the center's IANA timezone every comparison
 *  must be evaluated in. */
export async function getCenterSchedule(instituteId: string): Promise<{
  week: WorkingWeek;
  timeZone: string;
}> {
  return memo(`schedule:${instituteId}`, async () => {
    const inst = await getInstitute(instituteId);
    return {
      week: normalizeWorkingHours(inst?.opening_hours),
      timeZone: normalizeTimeZone(inst?.timezone),
    };
  });
}

// Early check-in gate used by both the child and the staff attendance flows.
// KID-2436: evaluated in the CENTER's timezone, never the server's.
export async function checkInAllowed(instituteId: string, now = new Date()): Promise<CheckInGate> {
  const { week, timeZone } = await getCenterSchedule(instituteId);
  return checkInOpen(week, now, timeZone);
}

// KID-1329: the center's "Allow parents to check in/out" toggle
// (institute.allow_parent_check_inout, defaulted ON by the 0042 migration).
// Anything but an explicit 0 counts as allowed, so rows that predate the
// column (and a missing parseable value) keep the historical open behavior.
export async function parentCheckInOutAllowed(instituteId: string): Promise<boolean> {
  if (!instituteId) return true;
  const inst = await getInstitute(instituteId);
  return parentToggleValue(inst?.allow_parent_check_inout);
}

/** KID-2570: one reader for the four Parents settings toggles. Missing or
 *  unparseable values stay ON so legacy rows keep the historical behavior. */
export type ParentPermissions = {
  checkInOut: boolean;
  mediaTagging: boolean;
  childData: boolean;
  childContacts: boolean;
};

function parentToggleValue(raw: unknown): boolean {
  if (raw === undefined || raw === null || raw === "") return true;
  const n = Number(raw);
  return Number.isFinite(n) ? n !== 0 : true;
}

export async function parentPermissionsForInstitute(instituteId: string): Promise<ParentPermissions> {
  if (!instituteId) {
    return { checkInOut: true, mediaTagging: true, childData: true, childContacts: true };
  }
  const inst = await getInstitute(instituteId);
  return {
    checkInOut: parentToggleValue(inst?.allow_parent_check_inout),
    mediaTagging: parentToggleValue(inst?.allow_parent_media_tagging),
    childData: parentToggleValue(inst?.allow_parent_child_data),
    childContacts: parentToggleValue(inst?.allow_parent_child_contacts),
  };
}

/** KID-2570: parents may tag their own children in newsfeed media. */
export async function parentMediaTaggingAllowed(instituteId: string): Promise<boolean> {
  if (!instituteId) return true;
  const inst = await getInstitute(instituteId);
  return parentToggleValue(inst?.allow_parent_media_tagging);
}

/** KID-2570: parents may edit their own child's profile/health fields. */
export async function parentChildDataAllowed(instituteId: string): Promise<boolean> {
  if (!instituteId) return true;
  const inst = await getInstitute(instituteId);
  return parentToggleValue(inst?.allow_parent_child_data);
}

/** KID-2570: parents may manage their own child's contacts. */
export async function parentChildContactsAllowed(instituteId: string): Promise<boolean> {
  if (!instituteId) return true;
  const inst = await getInstitute(instituteId);
  return parentToggleValue(inst?.allow_parent_child_contacts);
}


// ---------- Closing days (KID-2568) ----------
// KID-2568: one-time absorption of the legacy `institute.closing_days` seed
// format (a flat JSON array of dates) into real closing_day rows. Runs on the
// first registry read that finds the column non-empty; afterwards the column
// is cleared and no code reads it again.
async function absorbLegacyClosingDays(instituteId: string, inst: Row | undefined): Promise<void> {
  const raw = inst?.closing_days;
  if (!raw) return;
  let dates: string[] = [];
  try {
    const parsed = JSON.parse(String(raw));
    if (Array.isArray(parsed)) {
      dates = [...new Set(parsed.map((d) => String(d)).filter((d) => isIsoDate(d)))];
    }
  } catch {
    return;
  }
  if (dates.length === 0) return;
  for (const day of dates) {
    await queryRun(
      "INSERT INTO closing_day (id, institute_id, scope, room_id, start_date, end_date) VALUES (?, ?, 'daycare', NULL, ?, ?)",
      uid(),
      instituteId,
      day,
      day
    );
  }
  await updateInstitute(instituteId, { closing_days: "[]" });
}

export async function listClosingDays(instituteId: string): Promise<Row[]> {
  await absorbLegacyClosingDays(instituteId, await getInstitute(instituteId));
  return queryAll(
    `SELECT cd.*, r.name AS room_name
     FROM closing_day cd
     LEFT JOIN room r ON r.id = cd.room_id
     WHERE cd.institute_id = ?
     ORDER BY cd.start_date, cd.end_date, cd.created_at`,
    instituteId
  );
}

export async function getClosingDay(instituteId: string, id: string): Promise<Row | undefined> {
  return queryGet(
    "SELECT cd.*, r.name AS room_name FROM closing_day cd LEFT JOIN room r ON r.id = cd.room_id WHERE cd.institute_id = ? AND cd.id = ?",
    instituteId,
    id
  );
}

export async function createClosingDay(data: {
  instituteId: string;
  scope: "daycare" | "classroom";
  roomId?: string | null;
  startDate: string;
  endDate: string;
  title?: string | null;
  note?: string | null;
  createdBy?: string | null;
}): Promise<Row> {
  const id = uid();
  await queryRun(
    `INSERT INTO closing_day (id, institute_id, scope, room_id, start_date, end_date, title, note, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    data.instituteId,
    data.scope,
    data.scope === "classroom" ? data.roomId ?? null : null,
    data.startDate,
    data.endDate,
    data.title ?? null,
    data.note ?? null,
    data.createdBy ?? null
  );
  return (await getClosingDay(data.instituteId, id))!;
}

export async function updateClosingDay(
  instituteId: string,
  id: string,
  patch: {
    scope: "daycare" | "classroom";
    roomId?: string | null;
    startDate: string;
    endDate: string;
    title?: string | null;
    note?: string | null;
  }
): Promise<void> {
  await queryRun(
    `UPDATE closing_day SET scope = ?, room_id = ?, start_date = ?, end_date = ?, title = ?, note = ?
     WHERE institute_id = ? AND id = ?`,
    patch.scope,
    patch.scope === "classroom" ? patch.roomId ?? null : null,
    patch.startDate,
    patch.endDate,
    patch.title ?? null,
    patch.note ?? null,
    instituteId,
    id
  );
}

export async function deleteClosingDay(instituteId: string, id: string): Promise<void> {
  await queryRun("DELETE FROM closing_day WHERE institute_id = ? AND id = ?", instituteId, id);
}

// The single check-in gate every path shares (web child action, staff status
// action, mobile route, bus morning off-bus side effect). The date is the
// center-local calendar day of `now`; a daycare-scope closing affects every
// child and the daycare closure gate, a classroom-scope closing only the
// children assigned to that room.
export async function closingDayGateForChild(
  instituteId: string,
  childRoomId: string | null | undefined,
  now = new Date()
): Promise<ClosingGate> {
  if (!instituteId) return { closed: false };
  const inst = await getInstitute(instituteId);
  await absorbLegacyClosingDays(instituteId, inst);
  const rows = await queryAll(
    "SELECT scope, room_id, start_date, end_date, title FROM closing_day WHERE institute_id = ?",
    instituteId
  );
  const timeZone = normalizeTimeZone(inst?.timezone);
  const gate = closingGateFor(
    rows.map((r) => ({
      scope: String(r.scope),
      roomId: r.room_id ? String(r.room_id) : null,
      startDate: String(r.start_date),
      endDate: String(r.end_date),
    })),
    childRoomId,
    zonedDateKey(now, timeZone)
  );
  if (!gate.closed) return gate;
  return {
    ...gate,
    daycareName: String(inst?.name ?? "") || null,
    roomName: gate.roomId ? String((await getRoom(gate.roomId))?.name ?? "") || null : null,
  };
}

// KID-2568: data for the shared home-surface closure banner — today's closings
// visible to a viewer whose visible rooms are `roomIds` (an empty/missing room
// never matches a classroom closing), plus the center name for daycare scope.
// Pages await this helper; the banner component itself stays synchronous so
// static render (kid1329) never suspends.
export async function closingBannerFor(
  instituteId: string,
  roomIds: (string | null | undefined)[],
  now = new Date()
): Promise<{
  instituteName: string;
  today: string;
  closings: { scope: string; roomName: string | null; startDate: string; endDate: string }[];
}> {
  if (!instituteId) return { instituteName: "", today: "", closings: [] };
  const inst = await getInstitute(instituteId);
  await absorbLegacyClosingDays(instituteId, inst);
  const rows = await queryAll(
    `SELECT cd.scope, cd.start_date, cd.end_date, cd.room_id, r.name AS room_name
     FROM closing_day cd
     LEFT JOIN room r ON r.id = cd.room_id
     WHERE cd.institute_id = ?`,
    instituteId
  );
  const today = zonedDateKey(now, normalizeTimeZone(inst?.timezone));
  const viewerRooms = new Set(roomIds.map((r) => (r == null ? "" : String(r))));
  const closings = rows
    .map((r) => ({
      scope: String(r.scope),
      roomId: r.room_id ? String(r.room_id) : null,
      roomName: r.room_name ? String(r.room_name) : null,
      startDate: String(r.start_date),
      endDate: String(r.end_date),
    }))
    .filter(
      (c) =>
        closingCoversDate({ scope: c.scope, startDate: c.startDate, endDate: c.endDate }, today) &&
        (c.scope === "daycare" ||
          (c.scope === "classroom" && c.roomId != null && viewerRooms.has(c.roomId)))
    )
    .map(({ scope, roomName, startDate, endDate }) => ({ scope, roomName, startDate, endDate }));
  return { instituteName: String(inst?.name ?? ""), today, closings };
}

// The staff check-in variant: only a daycare-wide closure blocks staff
// check-in; a classroom closing never does (staff are not room children).
export async function closingDayGateForDaycare(instituteId: string, now = new Date()): Promise<ClosingGate> {
  if (!instituteId) return { closed: false };
  const inst = await getInstitute(instituteId);
  await absorbLegacyClosingDays(instituteId, inst);
  const rows = await queryAll(
    "SELECT scope, room_id, start_date, end_date, title FROM closing_day WHERE institute_id = ?",
    instituteId
  );
  const timeZone = normalizeTimeZone(inst?.timezone);
  const gate = closingGateFor(
    rows
      .map((r) => ({
        scope: String(r.scope),
        roomId: r.room_id ? String(r.room_id) : null,
        startDate: String(r.start_date),
        endDate: String(r.end_date),
      }))
      .filter((r) => r.scope === "daycare"),
    null,
    zonedDateKey(now, timeZone)
  );
  if (!gate.closed) return gate;
  return { ...gate, daycareName: String(inst?.name ?? "") || null };
}

// KID-2568: fan-out a closing-day notice to ALL parents + ALL staff of the
// institute through the shared KID-474/KID-480 pipeline. The payload stays
// locale-independent (scope name, ISO dates); the view copies per account
// locale. Created/updated/cancelled each carry their own ref, so an edit is a
// real re-notice while a replayed create stays deduped.
export async function notifyClosingDay(
  instituteId: string,
  closing: Row,
  action: "created" | "updated" | "cancelled"
): Promise<void> {
  try {
    const [parents, staff] = await Promise.all([
      queryAll(
        `SELECT DISTINCT fm.account_id FROM family_member fm
         JOIN child c ON c.id = fm.child_id
         JOIN account a ON a.id = fm.account_id
         WHERE c.institute_id = ? AND a.role = 'parent'`,
        instituteId
      ),
      queryAll(
        `SELECT DISTINCT a.id FROM account a
         JOIN staff s ON s.id = a.staff_id
         WHERE s.institute_id = ? AND s.active = 1`,
        instituteId
      ),
    ]);
    const roomId = closing.room_id ? String(closing.room_id) : null;
    const roomName = roomId ? String((await getRoom(roomId))?.name ?? "") || null : null;
    await emitNotifications({
      instituteId,
      accountIds: [
        ...parents.map((r) => String(r.account_id)),
        ...staff.map((r) => String(r.id)),
      ],
      activity: "attendance",
      kind: `closing_${action}`,
      payload: {
        scope: String(closing.scope),
        roomName,
        daycareName: String((await getInstitute(instituteId))?.name ?? ""),
        title: closing.title ? String(closing.title) : "",
        note: closing.note ? String(closing.note) : "",
        startDate: String(closing.start_date),
        endDate: String(closing.end_date),
        dates: closingDatesLabel(String(closing.start_date), String(closing.end_date)),
      },
      ref:
        action === "updated"
          ? `closing-updated-${String(closing.id)}-${String(closing.start_date)}-${String(closing.end_date)}`
          : `closing-${action}-${String(closing.id)}`,
    });
  } catch (err) {
    console.error(`KID-2568 closing-day notification failed (closing=${closing?.id}):`, err);
  }
}

// The "system" actor for unattended mutations (auto check-outs). A hidden
// account so every check_in/staff_status row keeps a real actor reference.
// Always verified against the DB (no module cache) so rows stay valid even if
// the account table is re-seeded under the process.
export async function systemAccountId(): Promise<string> {
  const existing = await queryGet("SELECT id FROM account WHERE email = 'system@kiddy.local'");
  if (existing?.id) {
    return String(existing.id);
  }
  const { createAccount } = await import("./auth");
  const acc = await createAccount({
    email: "system@kiddy.local",
    password: "system-account-disabled",
    fullName: "System",
    role: "system",
  });
  return String(acc.id);
}

// KID-2447: `source` records WHY the row was written without a pickup person.
// NULL stays a normal manual/staff/parent checkout; the end-of-day sweep
// writes AUTO_CHECKOUT_SOURCE so attendance history and dashboards can label
// it as automatic instead of a real pickup.
export const AUTO_CHECKOUT_SOURCE = "auto_end_of_day";

export async function autoCheckoutChild(
  childId: string,
  at: Date,
  actorAccountId: string,
  source: string | null = null
): Promise<Row> {
  const id = uid();
  await queryRun(
    `INSERT INTO check_in (id, child_id, account_id, type, is_edit, recorded_at, source)
     VALUES (?, ?, ?, 'out', 0, ?, ?)`,
    id,
    childId,
    actorAccountId,
    at.toISOString(),
    source
  );
  return (await queryGet("SELECT * FROM check_in WHERE id = ?", id))!;
}

export async function autoCheckoutStaff(
  staffId: string,
  at: Date,
  actorAccountId: string
): Promise<Row> {
  const id = uid();
  const iso = at.toISOString();
  await queryRun(
    `INSERT INTO staff_status (id, staff_id, kind, note, created_by_account_id, created_at)
     VALUES (?, ?, 'out', 'Auto check-out after working hours (+3h)', ?, ?)`,
    id,
    staffId,
    actorAccountId,
    iso
  );
  await queryRun(
    "UPDATE staff SET status = 'out', status_note = 'Auto check-out after working hours', status_at = ? WHERE id = ?",
    iso,
    staffId
  );
  return (await queryGet("SELECT * FROM staff_status WHERE id = ?", id))!;
}

// KID-2447: tell the center's admins/owners and the assigned classroom
// teachers which children the end-of-day sweep checked out. One durable row
// per recipient (activity `attendance`), with a per-center/day ref so a
// repeated sweep never re-notifies. Best-effort: a notification failure is
// logged and never rolls back the checkouts.
async function notifyAutoCheckout(
  instituteId: string,
  children: Row[],
  at: Date,
  day: string
): Promise<void> {
  try {
    if (children.length === 0) return;
    const childIds = children.map((c) => String(c.id));
    const placeholders = childIds.map(() => "?").join(", ");
    const [admins, teachers] = await Promise.all([
      queryAll(
        `SELECT DISTINCT a.id FROM account a
         JOIN staff s ON s.id = a.staff_id
         WHERE s.institute_id = ? AND s.active = 1 AND a.role IN ('admin', 'owner')`,
        instituteId
      ),
      queryAll(
        `SELECT DISTINCT a.id FROM account a
         JOIN staff s ON s.id = a.staff_id
         JOIN staff_room sr ON sr.staff_id = s.id
         JOIN child c ON c.room_id = sr.room_id
         WHERE s.institute_id = ? AND s.active = 1
           AND a.role = 'staff'
           AND c.id IN (${placeholders})`,
        instituteId,
        ...childIds
      ),
    ]);
    const names = children
      .map((c) => `${c.first_name ?? ""} ${c.last_name ?? ""}`.trim())
      .filter(Boolean);
    await emitNotifications({
      instituteId,
      accountIds: [...admins, ...teachers].map((r) => String(r.id)),
      activity: "attendance",
      kind: "auto_checkout",
      payload: {
        childNames: names,
        count: names.length,
        checkoutDate: day,
        autoSource: AUTO_CHECKOUT_SOURCE,
      },
      ref: `auto-checkout-${instituteId}-${day}`,
      createdAt: at.toISOString(),
    });
  } catch (err) {
    console.error(`KID-2447 auto-checkout notification failed (institute=${instituteId}):`, err);
  }
}

// The auto check-out sweep. KID-2447: children still checked-in when today's
// working hours END are checked out with actor=system and the distinct
// `auto_end_of_day` source. Staff keep the historical +3h grace cutoff. The
// center's config is read here, at run time, so a mid-day hours change takes
// effect on the next sweep. Runs on every attendance surface load and from
// the scheduled /api/attendance/sweep route.
export async function runAutoCheckoutSweep(
  instituteId: string,
  now = new Date()
): Promise<{ children: Row[]; staff: Row[]; busOff: Row[]; at: string; reason: string | null; cutoff: string | null }> {
  const { week, timeZone } = await getCenterSchedule(instituteId);
  // KID-2447: the child cutoff is the end of working hours (no grace).
  const childCutoff = endOfWorkingHoursCutoff(week, now, timeZone);
  // Staff keep the legacy close + 3h cutoff.
  const staffCutoff = closeCutoff(week, now, timeZone);
  const stamp = now.toISOString();
  if (!childCutoff && !staffCutoff) {
    return {
      children: [],
      staff: [],
      busOff: [],
      at: stamp,
      reason: "no working hours configured for today",
      cutoff: null,
    };
  }
  const childDue = !!childCutoff && now >= childCutoff;
  const staffDue = !!staffCutoff && now >= staffCutoff;
  if (!childDue && !staffDue) {
    return {
      children: [],
      staff: [],
      busOff: [],
      at: stamp,
      reason: "before cutoff",
      cutoff: (childCutoff ?? staffCutoff)?.toISOString() ?? null,
    };
  }
  const actor = await systemAccountId();
  // KID-2437: the attendance day is the center-local one, not the UTC date.
  const today = zonedDateKey(now, timeZone);
  const range = centerDayRange("check_in.recorded_at", today, timeZone);
  const childrenOut: Row[] = [];
  if (childDue) {
    const dueChildren = await queryAll(
      `SELECT c.id, c.first_name, c.last_name,
              (SELECT recorded_at FROM check_in WHERE child_id = c.id AND ${range.sql} AND type='in' ORDER BY recorded_at DESC, id DESC LIMIT 1) AS checked_in_at
       FROM child c
       WHERE c.institute_id = ? AND c.active = 1
         AND (SELECT type FROM check_in WHERE child_id = c.id AND ${range.sql} ORDER BY recorded_at DESC, id DESC LIMIT 1) = 'in'`,
      ...range.args,
      instituteId,
      ...range.args
    );
    // KID-2448: a child whose latest bus transition is "on" is riding the bus,
    // not on the premises. The morning on-bus state is not checked in anyway;
    // the afternoon on-bus state is still checked in, so the end-of-day sweep
    // must not close it (the child's own off-bus writes the check-out).
    const busToday = await busStatusByChild(instituteId, today);
    for (const child of dueChildren) {
      if (String(busToday[String(child.id)]?.type ?? "") === "on") continue;
      if (!child.checked_in_at) continue;
      // KID-2447: after the end-of-day cutoff every child whose latest event
      // today is still 'in' is due, even one checked in after closing. The
      // idempotent guard is the ledger state itself: once the sweep writes the
      // 'out' row, the same child is no longer 'in' on the next run.
      await autoCheckoutChild(String(child.id), now, actor, AUTO_CHECKOUT_SOURCE);
      childrenOut.push(child);
    }
    await notifyAutoCheckout(instituteId, childrenOut, now, today);
  }
  const staffOut: Row[] = [];
  if (staffDue && staffCutoff) {
    const dueStaff = await queryAll(
      "SELECT id, full_name, status_at FROM staff WHERE institute_id = ? AND active = 1 AND status = 'checkin'",
      instituteId
    );
    for (const staff of dueStaff) {
      if (!staff.status_at || new Date(String(staff.status_at)) > staffCutoff) continue;
      await autoCheckoutStaff(String(staff.id), now, actor);
      staffOut.push(staff);
    }
  }
  return {
    children: childrenOut,
    staff: staffOut,
    // KID-494: the close+2h bus safety net rides the same sweep so every
    // existing call site (attendance surfaces + the cron route) runs both.
    busOff: (await runBusAutoOffSweep(instituteId, now)).children,
    at: stamp,
    reason: childDue ? "end of working hours reached" : "close + 3h reached",
    cutoff: childCutoff?.toISOString() ?? staffCutoff?.toISOString() ?? null,
  };
}

// Live "who is checked in right now": children whose latest event today is a
// check-in (checked out afterwards flips them back out of the list).
// KID-103: scoped to the account's assigned classrooms when accountId is given.
export async function checkedInNow(
  instituteId: string,
  accountId?: string,
  now = new Date()
): Promise<Row[]> {
  const { timeZone } = await getCenterSchedule(instituteId);
  const today = zonedDateKey(now, timeZone);
  const range = centerDayRange("check_in.recorded_at", today, timeZone);
  const allowedRoomIds = accountId ? await scopedRoomIds(instituteId, accountId) : null;
  if (allowedRoomIds !== null && allowedRoomIds.length === 0) return [];
  const roomFilter =
    allowedRoomIds === null
      ? ""
      : `AND c.room_id IN (${allowedRoomIds.map(() => "?").join(", ")})`;
  const args: unknown[] = [...range.args, instituteId, ...range.args];
  if (allowedRoomIds?.length) args.push(...allowedRoomIds);
  return queryAll(
    `SELECT c.id, c.first_name, c.last_name, r.name AS room_name,
            (SELECT recorded_at FROM check_in WHERE child_id = c.id AND ${range.sql} AND type='in' ORDER BY recorded_at DESC, id DESC LIMIT 1) AS checked_in_at
     FROM child c
     LEFT JOIN room r ON r.id = c.room_id
     WHERE c.institute_id = ? AND c.active = 1
       AND (SELECT type FROM check_in WHERE child_id = c.id AND ${range.sql} ORDER BY recorded_at DESC, id DESC LIMIT 1) = 'in'
       ${roomFilter}
     ORDER BY r.name, c.first_name`,
    ...args
  );
}

// KID-489 item 5 (KID-494), extended by KID-2448: the child bus cycle. The
// state lives as an append-only ledger (`bus_event`, migration 0035) — today's
// cycle position is always derived from the ordered events of the day, never
// from a mutable column.
//
// A daycare day has at most one morning pair and one afternoon pair:
//
//   morning_on  On bus, picked up from home   -> no attendance write
//   morning_off Off bus, arrived at daycare    -> auto CHECK-IN  (source 'bus')
//   afternoon_on  On bus, leaving for home     -> no attendance write
//   afternoon_off Off bus, dropped off home    -> auto CHECK-OUT (source 'bus')
//
// The sequence is strict: only the next expected action is accepted, so an
// off-bus without a prior on-bus is rejected and each pair runs once per day.
// Every inserted transition emits exactly one durable guardian notification
// (dedupe rides emitNotifications' (account_id, ref) uniqueness).

export const BUS_SOURCE = "bus";

export type BusPhase = "morning_on" | "morning_off" | "afternoon_on" | "afternoon_off";

export type BusCycleErrorCode = "off_without_on" | "on_before_off" | "cycle_complete";

/** A rejected bus transition. The action layer turns the code into localized
 *  copy instead of leaking a generic server-action error. */
export class BusCycleError extends Error {
  code: BusCycleErrorCode;
  constructor(code: BusCycleErrorCode) {
    super(`bus cycle: ${code}`);
    this.name = "BusCycleError";
    this.code = code;
  }
}

/** Phase of a completed bus event count (1..4); null for 0 or an invalid 5+. */
export function busPhaseForCount(count: number): BusPhase | null {
  switch (count) {
    case 1:
      return "morning_on";
    case 2:
      return "morning_off";
    case 3:
      return "afternoon_on";
    case 4:
      return "afternoon_off";
    default:
      return null;
  }
}

/** The only action the next press may send, or null when the day is done. */
export function busNextAction(count: number): "on" | "off" | null {
  if (count >= 4) return null;
  return count % 2 === 0 ? "on" : "off";
}

/** Parse a stored ledger instant for comparison. App writes are ISO ("…Z");
 *  seeded/SQLite-default rows can be space-separated UTC ("YYYY-MM-DD HH:MM:SS"). */
function ledgerInstantMs(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) return value.getTime();
  let raw = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(raw)) raw = raw.replace(" ", "T");
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(raw)) raw += "Z";
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? null : ms;
}

/** KID-2504: is the bus ledger's phase stale as a CURRENT-state badge?
 *
 *  The bus badge describes where the child is travelling right now. A real
 *  attendance write that lands AFTER the latest bus event (a manual check-out,
 *  a re-check-in, the end-of-day sweep) supersedes the ledger, so the phase
 *  must not render as the current state — the fix is display-only and never
 *  mutates the append-only bus ledger (KID-2448 alternation stays intact).
 *
 *  Bus side-effect rows share the transition's `recorded_at`, so they are not
 *  "later" and a genuine on/off-bus phase still shows. */
export function busBadgeIsStale(
  busRecordedAt: unknown,
  lastAttendanceAt: unknown
): boolean {
  const busMs = ledgerInstantMs(busRecordedAt);
  const attendanceMs = ledgerInstantMs(lastAttendanceAt);
  if (busMs === null || attendanceMs === null) return false;
  return attendanceMs > busMs;
}

async function centerTimeZoneForChild(childId: string): Promise<string> {
  const child = await queryGet("SELECT institute_id FROM child WHERE id = ?", childId);
  const instituteId = String(child?.institute_id ?? "");
  if (!instituteId) return normalizeTimeZone(undefined);
  const acc = await getCenterSchedule(instituteId);
  return acc.timeZone;
}

/** Latest bus event for the child on `day` (YYYY-MM-DD, center-local), if any.
 *  `day_count` is the number of transitions that day, so callers can derive
 *  the phase with busPhaseForCount. */
export async function latestBusEvent(childId: string, day: string): Promise<Row | undefined> {
  const timeZone = await centerTimeZoneForChild(childId);
  const range = centerDayRange("be.recorded_at", day, timeZone);
  const countRange = centerDayRange("b2.recorded_at", day, timeZone);
  return queryGet(
    `SELECT be.*, a.full_name AS recorded_by_name,
            (SELECT COUNT(*) FROM bus_event b2 WHERE b2.child_id = be.child_id AND ${countRange.sql}) AS day_count
     FROM bus_event be LEFT JOIN account a ON a.id = be.account_id
     WHERE be.child_id = ? AND ${range.sql}
     ORDER BY be.recorded_at DESC, be.id DESC LIMIT 1`,
    ...countRange.args,
    childId,
    ...range.args
  );
}

/** Latest bus event per child for the staff roster — one indexed query, no
 *  N+1, restricted to the institute's children for the day shown. `day_count`
 *  carries the phase. */
export async function busStatusByChild(
  instituteId: string,
  day: string
): Promise<Record<string, Row>> {
  const { timeZone } = await getCenterSchedule(instituteId);
  const range = centerDayRange("be.recorded_at", day, timeZone);
  const countRange = centerDayRange("b2.recorded_at", day, timeZone);
  const rows = await queryAll(
    `SELECT be.child_id, be.id, be.type, be.auto, be.recorded_at,
            (SELECT COUNT(*) FROM bus_event b2 WHERE b2.child_id = be.child_id AND ${countRange.sql}) AS day_count
     FROM bus_event be
     JOIN child c ON c.id = be.child_id
     WHERE c.institute_id = ? AND ${range.sql}
     ORDER BY be.recorded_at DESC, be.id DESC`,
    ...countRange.args,
    instituteId,
    ...range.args
  );
  const map: Record<string, Row> = {};
  for (const row of rows) {
    const childId = String(row.child_id);
    if (!map[childId]) map[childId] = row;
  }
  return map;
}

/** Parent audience — the family accounts linked through family_member.
 *  KID-2644: exported so the reminder sweeps address the same audience the
 *  KID-684 invoice-created notification does (role='parent' links only). */
export async function parentAccountIdsForChild(childId: string): Promise<string[]> {
  const rows = await queryAll(
    `SELECT fm.account_id FROM family_member fm
     JOIN account a ON a.id = fm.account_id
     WHERE fm.child_id = ? AND a.role = 'parent'`,
    childId
  );
  return rows.map((r) => String(r.account_id));
}

/** KID-2608: parent audience for an activity — a classroom's linked parents,
 *  or every parent of the daycare when the activity is center-wide. */
async function parentAccountIdsForAudience(
  instituteId: string,
  classroomId?: string | null
): Promise<string[]> {
  const rows = classroomId
    ? await queryAll(
        `SELECT DISTINCT fm.account_id FROM family_member fm
         JOIN child c ON c.id = fm.child_id
         JOIN account a ON a.id = fm.account_id
         WHERE c.institute_id = ? AND c.room_id = ? AND a.role = 'parent'`,
        instituteId,
        classroomId
      )
    : await queryAll(
        `SELECT DISTINCT fm.account_id FROM family_member fm
         JOIN child c ON c.id = fm.child_id
         JOIN account a ON a.id = fm.account_id
         WHERE c.institute_id = ? AND a.role = 'parent'`,
        instituteId
      );
  return rows.map((r) => String(r.account_id));
}

/** Records one bus cycle transition (staff button or the close+2h sweep).
 *
 *  Guards (KID-2448): the day's events must alternate on, off, on, off. An
 *  off-bus without a prior on-bus throws `off_without_on`; an on-bus while the
 *  child is already on throws `on_before_off`; a fifth event throws
 *  `cycle_complete`. A repeat of the LATEST type is an idempotent no-op so a
 *  double click or a repeated sweep never duplicates.
 *
 *  Side effects (exactly the issue spec):
 *    - morning_off -> auto check-in row marked source 'bus'
 *    - afternoon_off -> auto check-out row marked source 'bus'
 *    - the two on-bus transitions change no attendance row (the child is en
 *      route; the off-bus that arrives is the attendance event)
 *    - one durable guardian notification per inserted transition
 *
 *  The side-effect rows are plain `check_in` writes: todayStatus,
 *  attendanceOn, the end-of-day sweep and the reports read them unchanged. */
export async function setBusStatus(data: {
  childId: string;
  accountId: string;
  type: "on" | "off";
  auto?: boolean;
  recordedAt?: string;
  /** Stable dedupe ref for system (sweep) emissions — keeps "notify once" */
  /** across repeated sweeps even if two land near-simultaneously. */
  notificationRef?: string;
}): Promise<{
  event: Row;
  inserted: boolean;
  sideEffect: "check_out" | "check_in" | null;
  phase: BusPhase | null;
  next: "on" | "off" | null;
  dayCount: number;
}> {
  const child = await queryGet("SELECT id, institute_id, first_name, last_name, room_id FROM child WHERE id = ?", data.childId);
  if (!child) throw new Error(`setBusStatus: child ${data.childId} not found`);
  const recordedAt = data.recordedAt ?? new Date().toISOString();
  const instituteId = String(child.institute_id ?? "");
  // KID-2552: bus tracking is excluded from Demo (pricing plan v3, section 5
  // rule 10). The gate lives here so no action or API path can bypass it.
  await assertDemoBusAllowed(instituteId);
  const timeZone = instituteId ? (await getCenterSchedule(instituteId)).timeZone : normalizeTimeZone(undefined);
  const day = zonedDateKey(new Date(recordedAt), timeZone);
  const range = centerDayRange("be.recorded_at", day, timeZone);

  const events = await queryAll(
    `SELECT type FROM bus_event be WHERE be.child_id = ? AND ${range.sql}
     ORDER BY be.recorded_at, be.id`,
    data.childId,
    ...range.args
  );
  const count = events.length;
  const latestType = count > 0 ? String(events[count - 1].type) : undefined;
  const latest = count > 0 ? await latestBusEvent(data.childId, day) : undefined;

  // Idempotent repeat of the latest transition (double click / repeated sweep).
  if (latestType === data.type) {
    return {
      event: latest!,
      inserted: false,
      sideEffect: null,
      phase: busPhaseForCount(count),
      next: busNextAction(count),
      dayCount: count,
    };
  }

  // Strict alternating sequence: on, off, on, off.
  if (count >= 4) throw new BusCycleError("cycle_complete");
  const expected = busNextAction(count);
  if (data.type === "off" && expected !== "off") throw new BusCycleError("off_without_on");
  if (data.type === "on" && expected !== "on") throw new BusCycleError("on_before_off");

  const id = uid();
  await queryRun(
    `INSERT INTO bus_event (id, child_id, account_id, type, auto, recorded_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    id,
    data.childId,
    data.accountId,
    data.type,
    data.auto ? 1 : 0,
    recordedAt
  );
  const event = (await queryGet("SELECT * FROM bus_event WHERE id = ?", id))!;
  const phase = busPhaseForCount(count + 1)!;

  // Attendance side effect. The comparison reads the check_in ledger for THE
  // BUS EVENT'S center-local day, so a pinned recordedAt stays consistent.
  const checkRange = centerDayRange("recorded_at", day, timeZone);
  const lastEvent = await queryGet(
    `SELECT type FROM check_in WHERE child_id = ? AND ${checkRange.sql}
     ORDER BY recorded_at DESC, id DESC LIMIT 1`,
    data.childId,
    ...checkRange.args
  );
  const lastType = lastEvent ? String(lastEvent.type) : undefined;
  let sideEffect: "check_out" | "check_in" | null = null;
  if (phase === "morning_off" && lastType !== "in") {
    // KID-2568: the bus arrival rides the SAME closing-day gate as the
    // manual check-in paths — on a closing day (daycare or the child's own
    // classroom) the auto check-in row is skipped while the bus event itself
    // stays recorded.
    const closing = await closingDayGateForChild(
      instituteId,
      child.room_id ? String(child.room_id) : null,
      new Date(recordedAt)
    );
    if (!closing.closed) {
      // Direct check-in row: the bus gate records arrival regardless of the
      // center's opening time — the bus IS the arrival, and the auto-off sweep
      // fires after closing when "not open yet" would always block.
      await queryRun(
        "INSERT INTO check_in (id, child_id, account_id, type, is_edit, recorded_at, source) VALUES (?, ?, ?, 'in', 0, ?, ?)",
        uid(),
        data.childId,
        data.accountId,
        recordedAt,
        BUS_SOURCE
      );
      sideEffect = "check_in";
    }
  }
  if (phase === "afternoon_off" && lastType === "in") {
    await queryRun(
      "INSERT INTO check_in (id, child_id, account_id, type, is_edit, recorded_at, source) VALUES (?, ?, ?, 'out', 0, ?, ?)",
      uid(),
      data.childId,
      data.accountId,
      recordedAt,
      BUS_SOURCE
    );
    sideEffect = "check_out";
  }

  // One durable guardian notification per transition. The manual ref is the
  // event id (never re-emitted); the sweep ref pins child+day so repeated
  // sweeps or a race emit exactly once via the (account_id, ref) unique key.
  const ref = data.notificationRef ?? `bus-${id}`;
  try {
    const parents = await parentAccountIdsForChild(data.childId);
    await emitNotifications({
      instituteId,
      accountIds: parents,
      activity: "attendance",
      kind: data.type === "on" ? "bus_on" : "bus_off",
      payload: {
        childId: String(data.childId),
        childName: `${child.first_name ?? ""} ${child.last_name ?? ""}`.trim(),
        auto: data.auto ? 1 : 0,
        sideEffect: sideEffect ?? "",
        phase,
      },
      ref,
      createdAt: recordedAt,
    });
  } catch (err) {
    console.error(`KID-2448 bus notification emission failed (child=${data.childId}, event=${id}):`, err);
  }
  return { event, inserted: true, sideEffect, phase, next: busNextAction(count + 1), dayCount: count + 1 };
}

/** The bus safety net: everyone still "on bus" 2 hours after today's closing
 *  time is set off-bus by the system. Idempotent — setBusStatus's
 *  latest-event check makes a second sweep a no-op, and pinned
 *  `bus-auto-off-<child>-<day>` refs keep the parent notification single. */
export async function runBusAutoOffSweep(
  instituteId: string,
  now = new Date()
): Promise<{ children: Row[]; cutoff: string | null; reason: string }> {
  const { week, timeZone } = await getCenterSchedule(instituteId);
  const cutoff = busAutoOffCutoff(week, now, timeZone);
  const stamp = now.toISOString();
  if (!cutoff || now < cutoff) {
    return {
      children: [],
      cutoff: cutoff ? cutoff.toISOString() : null,
      reason: cutoff ? "before bus cutoff" : "no working hours configured for today",
    };
  }
  // KID-2552: a Demo center without bus tracking never gets system bus
  // events — skip the sweep instead of throwing past the caller.
  if (!(await demoBusTrackingAllowed(instituteId))) {
    return { children: [], cutoff: cutoff.toISOString(), reason: "bus tracking disabled for this plan" };
  }
  const actor = await systemAccountId();
  const today = zonedDateKey(now, timeZone);
  const range = centerDayRange("bus_event.recorded_at", today, timeZone);
  const due = await queryAll(
    `SELECT c.id, c.first_name, c.last_name
     FROM child c
     WHERE c.institute_id = ? AND c.active = 1
       AND (SELECT type FROM bus_event WHERE child_id = c.id AND ${range.sql} ORDER BY recorded_at DESC, id DESC LIMIT 1) = 'on'`,
    instituteId,
    ...range.args
  );
  const off: Row[] = [];
  for (const child of due) {
    const res = await setBusStatus({
      childId: String(child.id),
      accountId: actor,
      type: "off",
      auto: true,
      recordedAt: stamp,
      notificationRef: `bus-auto-off-${String(child.id)}-${today}`,
    });
    if (res.inserted) off.push(child);
  }
  return { children: off, cutoff: cutoff.toISOString(), reason: "close + 2h reached" };
}

// ---------- Child status log (mood/diaper/sleep/sick; timestamped, multi-entry) ----------
// KID-2454: status logging is deliberately append-only (multiple diaper/mood
// entries per day are by design), but a double-tap must not create a second
// identical entry, and sleep cannot restart without a wake-up in between.
// The chip quick-forms submit sleep labels in the staff member's language, so
// the guard recognizes the canonical tokens plus the shipped en/ar labels that
// historical rows already contain.
const CHILD_STATUS_FELL_ASLEEP = ["fellAsleep", "Fell asleep", "خلد إلى النوم"];
const CHILD_STATUS_WOKE_UP = ["wokeUp", "Woke up", "استيقظ"];
const CHILD_STATUS_DUPLICATE_WINDOW_MS = 60_000;

export type ChildStatusGuardReason =
  | "sleep-state"
  | "no-sleep"
  | "duplicate"
  | "not-checked-in"
  | "checked-out";

export class ChildStatusGuardError extends Error {
  readonly reason: ChildStatusGuardReason;

  constructor(reason: ChildStatusGuardReason) {
    super(reason);
    this.name = "ChildStatusGuardError";
    this.reason = reason;
  }
}

export async function logChildStatus(data: {
  childId: string;
  kind: string;
  value: string;
  note?: string;
  accountId?: string;
  recordedAt?: string;
}): Promise<Row> {
  const recordedAt = data.recordedAt ? new Date(data.recordedAt) : new Date();
  const recordedAtIso = recordedAt.toISOString();

  // Guard 0 (KID-2454 scope addition, KID-2549 reversal): a status entry only
  // makes sense for a child who is currently checked in. A day with no
  // check-in at all is refused, and so is a day whose latest check_in event is
  // 'out' — once the child is checked out the log closes until a fresh
  // check-in. (KID-2454 previously allowed late notes after checkout; the
  // founder reversed that rule in KID-215.)
  const child = await getChild(data.childId);
  const instituteId = String(child?.institute_id ?? "");
  const timeZone = instituteId ? (await getCenterSchedule(instituteId)).timeZone : undefined;
  const day = timeZone ? zonedDateKey(recordedAt, timeZone) : recordedAtIso.slice(0, 10);
  const dayRange = timeZone
    ? centerDayRange("recorded_at", day, timeZone)
    : { sql: "date(recorded_at) = ?", args: [day] };
  const attendance = await queryGet(
    `SELECT type FROM check_in
      WHERE child_id = ? AND ${dayRange.sql}
      ORDER BY recorded_at DESC, id DESC LIMIT 1`,
    data.childId,
    ...dayRange.args
  );
  if (!attendance) throw new ChildStatusGuardError("not-checked-in");
  if (String(attendance.type) === "out") throw new ChildStatusGuardError("checked-out");

  // Guard 1 — sleep state: sleep entries must alternate. A second "fell
  // asleep" with no wake-up in between is a duplicate, and "woke up" needs a
  // registered sleep first (founder sign-off, KID-2454: no waking a child who
  // was never marked asleep).
  if (data.kind === "sleep") {
    const isFellAsleep = CHILD_STATUS_FELL_ASLEEP.includes(data.value);
    const isWokeUp = CHILD_STATUS_WOKE_UP.includes(data.value);
    if (isFellAsleep || isWokeUp) {
      const sleepValues = [...CHILD_STATUS_FELL_ASLEEP, ...CHILD_STATUS_WOKE_UP];
      const latestSleep = await queryGet(
        `SELECT value FROM child_status
          WHERE child_id = ? AND kind = 'sleep' AND ${dayRange.sql}
            AND value IN (${sleepValues.map(() => "?").join(", ")})
          ORDER BY recorded_at DESC, id DESC LIMIT 1`,
        data.childId,
        ...dayRange.args,
        ...sleepValues
      );
      const asleep =
        !!latestSleep && CHILD_STATUS_FELL_ASLEEP.includes(String(latestSleep.value));
      if (isFellAsleep && asleep) throw new ChildStatusGuardError("sleep-state");
      if (isWokeUp && !asleep) throw new ChildStatusGuardError("no-sleep");
    }
  }

  // Guard 2 — identical-entry debounce: the same child/kind/value as the most
  // recent entry, within 60 seconds, is an accidental re-submit. The note is
  // intentionally ignored so adding/removing a note cannot bypass the guard.
  const latestEntry = await queryGet(
    `SELECT kind, value, recorded_at FROM child_status
      WHERE child_id = ?
      ORDER BY recorded_at DESC, id DESC LIMIT 1`,
    data.childId
  );
  if (
    latestEntry &&
    String(latestEntry.kind) === data.kind &&
    String(latestEntry.value) === data.value
  ) {
    const lastAt = new Date(latestEntry.recorded_at as string | Date).getTime();
    const attemptedAt = recordedAt.getTime();
    if (
      Number.isFinite(lastAt) &&
      attemptedAt >= lastAt &&
      attemptedAt - lastAt < CHILD_STATUS_DUPLICATE_WINDOW_MS
    ) {
      throw new ChildStatusGuardError("duplicate");
    }
  }

  const id = uid();
  await queryRun(
    `INSERT INTO child_status (id, child_id, kind, value, note, recorded_by_account_id, recorded_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id,
    data.childId,
    data.kind,
    data.value,
    data.note ?? null,
    data.accountId ?? null,
    recordedAtIso
  );
  return (await queryGet("SELECT * FROM child_status WHERE id = ?", id))!;
}

export async function statusesForChild(
  childId: string,
  day?: string,
  limit = 30,
  timeZone?: string
): Promise<Row[]> {
  if (day) {
    // KID-2553: the selected day is a center-local calendar day, so translate
    // it to the UTC half-open range the center's clock occupies before reading
    // the ledger. The caller may pass the already-resolved zone; otherwise fall
    // back to the child's own center. `date(recorded_at)` is the UTC day and
    // would shift entries near midnight out of the selected day.
    let zone = timeZone;
    if (!zone) {
      const child = await queryGet("SELECT institute_id FROM child WHERE id = ?", childId);
      const instituteId = String(child?.institute_id ?? "");
      if (instituteId) zone = (await getCenterSchedule(instituteId)).timeZone;
    }
    if (zone) {
      const range = centerDayRange("cs.recorded_at", day, zone);
      return queryAll(
        `SELECT cs.*, a.full_name AS recorded_by_name
         FROM child_status cs
         LEFT JOIN account a ON a.id = cs.recorded_by_account_id
         WHERE cs.child_id = ? AND ${range.sql}
         ORDER BY cs.recorded_at DESC, cs.id DESC LIMIT ?`,
        childId,
        ...range.args,
        limit
      );
    }
    return queryAll(
      `SELECT cs.*, a.full_name AS recorded_by_name
       FROM child_status cs
       LEFT JOIN account a ON a.id = cs.recorded_by_account_id
       WHERE cs.child_id = ? AND date(cs.recorded_at) = ?
       ORDER BY cs.recorded_at DESC, cs.id DESC LIMIT ?`,
      childId,
      day,
      limit
    );
  }
  return queryAll(
    `SELECT cs.*, a.full_name AS recorded_by_name
     FROM child_status cs
     LEFT JOIN account a ON a.id = cs.recorded_by_account_id
     WHERE cs.child_id = ?
     ORDER BY cs.recorded_at DESC, cs.id DESC LIMIT ?`,
    childId,
    limit
  );
}

// ---------- Daily report ----------
export async function upsertDailyReport(data: {
  childId: string;
  reportDate: string;
  summary?: string;
  observation?: string;
  mood?: string;
  meal?: string;
  sleep?: string;
  diaper?: string;
  sick?: boolean;
  note?: string;
  accountId?: string;
}): Promise<Row> {
  const existing = await queryGet(
    "SELECT * FROM daily_report WHERE child_id = ? AND report_date = ?",
    data.childId,
    data.reportDate
  );
  if (existing) {
    // KID-477: edits used to overwrite the row in place with no updated_at /
    // actor trail — stamp it as part of the UPDATE.
    await queryRun(
      `UPDATE daily_report SET summary=?, observation=?, mood=?, meal=?, sleep=?, diaper=?, sick=?, note=?,
        updated_at=(CURRENT_TIMESTAMP), updated_by_account_id=?
       WHERE id = ?`,
      data.summary ?? "",
      data.observation ?? "",
      data.mood ?? "",
      data.meal ?? "",
      data.sleep ?? "",
      data.diaper ?? "",
      data.sick ? 1 : 0,
      data.note ?? "",
      data.accountId ?? null,
      existing.id
    );
    return (await queryGet("SELECT * FROM daily_report WHERE id = ?", existing.id))!;
  }
  const id = uid();
  await queryRun(
    `INSERT INTO daily_report (id, child_id, report_date, summary, observation, mood, meal, sleep, diaper, sick, note, created_by_account_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    data.childId,
    data.reportDate,
    data.summary ?? "",
    data.observation ?? "",
    data.mood ?? "",
    data.meal ?? "",
    data.sleep ?? "",
    data.diaper ?? "",
    data.sick ? 1 : 0,
    data.note ?? "",
    data.accountId ?? null
  );
  // KID-474: a NEW daily report notifies the child's parent audience (the
  // family accounts linked through family_member) with an unread item; the
  // stable child+date ref never emits a second row for an update pass.
  try {
    const child = await queryGet(
      "SELECT first_name, last_name, institute_id FROM child WHERE id = ?",
      data.childId
    );
    if (child) {
      const parents = await queryAll(
        `SELECT fm.account_id FROM family_member fm
         JOIN account a ON a.id = fm.account_id
         WHERE fm.child_id = ? AND a.role = 'parent'`,
        data.childId
      );
      await emitNotifications({
        instituteId: String(child.institute_id ?? ""),
        accountIds: parents.map((p) => String(p.account_id)),
        activity: "daily_report",
        kind: "daily_report",
        payload: {
          childId: String(data.childId),
          childName: `${child.first_name ?? ""} ${child.last_name ?? ""}`.trim(),
          reportDate: data.reportDate,
          body: String(data.summary ?? "").slice(0, 160),
        },
        ref: `report-${data.childId}-${data.reportDate}`,
      });
    }
  } catch (err) {
    console.error(`KID-474 daily report notification emission failed (child=${data.childId}):`, err);
  }
  return (await queryGet("SELECT * FROM daily_report WHERE id = ?", id))!;
}

export async function reportFor(childId: string, reportDate: string): Promise<Row | undefined> {
  // KID-55 #4: attribute the report — who saved it and when.
  // KID-477: also carry the edit trail (updated_by name + updated_at) and
  // the coalesced "last saved by" for the editor header.
  return queryGet(
    `SELECT dr.*,
            a.full_name AS created_by_name,
            u.full_name AS updated_by_name,
            COALESCE(u.full_name, a.full_name) AS saved_by_name,
            COALESCE(dr.updated_at, dr.created_at) AS saved_at
     FROM daily_report dr
     LEFT JOIN account a ON a.id = dr.created_by_account_id
     LEFT JOIN account u ON u.id = dr.updated_by_account_id
     WHERE dr.child_id = ? AND dr.report_date = ?`,
    childId,
    reportDate
  );
}

// KID-103: scoped to the account's assigned classrooms when accountId is given.
export async function recentReports(instituteId: string, limit = 50, accountId?: string): Promise<Row[]> {
  const allowedRoomIds = accountId ? await scopedRoomIds(instituteId, accountId) : null;
  if (allowedRoomIds !== null && allowedRoomIds.length === 0) return [];
  const roomFilter =
    allowedRoomIds === null
      ? ""
      : `AND c.room_id IN (${allowedRoomIds.map(() => "?").join(", ")})`;
  const args: unknown[] = [instituteId];
  if (allowedRoomIds?.length) args.push(...allowedRoomIds);
  args.push(limit);
  return queryAll(
    `SELECT dr.*, c.first_name, c.last_name FROM daily_report dr
     JOIN child c ON c.id = dr.child_id
     WHERE c.institute_id = ? ${roomFilter}
     ORDER BY dr.report_date DESC, dr.created_at DESC LIMIT ?`,
    ...args
  );
}

// ---------- Newsfeed ----------
// KID-2569: the center default for a new post, read fresh at creation so a
// switch change applies to the next post without any cache.
async function newsfeedCommentsDefault(instituteId: string): Promise<boolean> {
  const row = await queryGet(
    "SELECT newsfeed_comments_enabled FROM institute WHERE id = ?",
    instituteId
  );
  return Number(row?.newsfeed_comments_enabled ?? 1) !== 0;
}

export async function createNewsfeedPost(data: {
  instituteId: string;
  accountId: string;
  body: string;
  mediaUrl?: string;
  tagChildIds?: string[];
  /** KID-2569: per-post comments override. Omitted = center default. */
  allowComments?: boolean;
}): Promise<Row> {
  const id = uid();
  // KID-2569: the per-post flag is defaulted from the center's switch at
  // creation, so a poster who does not override follows the center setting.
  let allowComments = data.allowComments;
  if (allowComments === undefined) {
    allowComments = await newsfeedCommentsDefault(data.instituteId);
  }
  await queryRun(
    "INSERT INTO newsfeed_post (id, institute_id, account_id, body, media_url, allow_comments) VALUES (?, ?, ?, ?, ?, ?)",
    id,
    data.instituteId,
    data.accountId,
    data.body,
    data.mediaUrl ?? null,
    allowComments ? 1 : 0
  );
  for (const cid of data.tagChildIds ?? []) {
    await queryRun("INSERT INTO newsfeed_tag (post_id, child_id) VALUES (?, ?) ON CONFLICT DO NOTHING", id, cid);
  }
  // KID-480: announcements push. The in-app row rides the same
  // emitNotifications path so the fan-out keeps one copy pipeline: the
  // audience is the tagged children's family accounts, or every parent of
  // the daycare when a post has no tags (a center-wide announcement).
  try {
    const author = await queryGet("SELECT full_name FROM account WHERE id = ?", data.accountId);
    const tagged = data.tagChildIds?.length
      ? await queryAll(
          `SELECT DISTINCT fm.account_id FROM family_member fm
           JOIN account ac ON ac.id = fm.account_id
           WHERE fm.child_id IN (${(data.tagChildIds ?? []).map(() => "?").join(", ")})
             AND ac.role = 'parent'`,
          ...(data.tagChildIds ?? [])
        )
      : await queryAll(
          `SELECT DISTINCT fm.account_id FROM family_member fm
           JOIN child c ON c.id = fm.child_id
           JOIN account ac ON ac.id = fm.account_id
           WHERE c.institute_id = ? AND ac.role = 'parent'`,
          data.instituteId
        );
    await emitNotifications({
      instituteId: data.instituteId,
      accountIds: tagged.map((r) => String(r.account_id)),
      activity: "newsfeed",
      kind: "announcement",
      payload: {
        authorName: String(author?.full_name ?? ""),
        // Locale-independent: the raw post text; view copies localize only
        // the title around it.
        body: String(data.body ?? "").slice(0, 160),
        postId: id,
      },
      ref: `post-${id}`,
    });
  } catch (err) {
    console.error(`KID-480 announcement notification emission failed (post=${id}):`, err);
  }
  return (await queryGet("SELECT * FROM newsfeed_post WHERE id = ?", id))!;
}

// KID-2619: activities (events) are no longer posted to the newsfeed. Legacy
// activity rows written before this change carry the generated "Activity: "
// body prefix; every newsfeed read hides them while leaving the backing rows
// untouched, so notifications and audit history keep resolving.
const NEWSFEED_ACTIVITY_PREFIX_PATTERN = 'Activity: %';

// KID-103: when forAccountId is a scoped staff account, only posts that tag at
// least one child in an assigned classroom are returned. Owners/admins/parents
// remain unscoped.
// KID-472: optional server timing log behind KIDDY_PERF_LOG=1 (no-op unset).
export async function listNewsfeed(instituteId: string, forAccountId?: string): Promise<Row[]> {
  return withPerfTiming("listNewsfeed", () => listNewsfeedImpl(instituteId, forAccountId));
}

async function listNewsfeedImpl(instituteId: string, forAccountId?: string): Promise<Row[]> {
  const allowedRoomIds = forAccountId ? await scopedRoomIds(instituteId, forAccountId) : null;
  const scopeFilter =
    allowedRoomIds === null
      ? ""
      : allowedRoomIds.length === 0
        ? "AND 1=0"
        : `AND EXISTS (SELECT 1 FROM newsfeed_tag t2 JOIN child c2 ON c2.id = t2.child_id WHERE t2.post_id = p.id AND c2.room_id IN (${allowedRoomIds.map(() => "?").join(", ")}))`;
  const args: unknown[] = [forAccountId ?? "", instituteId];
  if (allowedRoomIds?.length) args.push(...allowedRoomIds);
  const rows = await queryAll(
    `SELECT p.*, a.full_name AS author_name, a.role AS author_role,
            (SELECT COUNT(*) FROM newsfeed_like l WHERE l.post_id = p.id) AS like_count,
            CASE WHEN p.allow_comments = 0 THEN 0
                 ELSE (SELECT COUNT(*) FROM newsfeed_comment c WHERE c.post_id = p.id)
            END AS comment_count,
            EXISTS(SELECT 1 FROM newsfeed_like l WHERE l.post_id = p.id AND l.account_id = ?) AS liked
     FROM newsfeed_post p
     JOIN account a ON a.id = p.account_id
     WHERE p.institute_id = ? AND p.body NOT LIKE '${NEWSFEED_ACTIVITY_PREFIX_PATTERN}' ${scopeFilter}
     ORDER BY p.created_at DESC`,
    ...args
  );
  // KID-472/KID-2487: batch tags, comments, likers and photo child links in
  // fixed queries instead of N+1 per-post lookups, so query count no longer
  // scales with post count.
  const results: Row[] = rows.map((row) => ({
    ...row,
    tags: [],
    comments: [],
    likers: [],
    mediaTags: [],
  }));
  if (rows.length > 0) {
    const byId = new Map<string, Row>(rows.map((row, i) => [String(row.id), results[i]]));
    const postIds = rows.map((row) => String(row.id));
    const placeholders = postIds.map(() => "?").join(", ");
    const [tagRows, commentRows, likeRows, mediaRows] = await Promise.all([
      queryAll(
        `SELECT t.post_id, c.id, c.first_name, c.last_name
         FROM newsfeed_tag t JOIN child c ON c.id = t.child_id
         WHERE t.post_id IN (${placeholders})`,
        ...postIds
      ),
      queryAll(
        `SELECT c.*, a.full_name
         FROM newsfeed_comment c JOIN account a ON a.id = c.account_id
         WHERE c.post_id IN (${placeholders})
         ORDER BY c.created_at ASC`,
        ...postIds
      ),
      queryAll(
        `SELECT l.post_id, a.id, a.full_name, a.role
         FROM newsfeed_like l JOIN account a ON a.id = l.account_id
         WHERE l.post_id IN (${placeholders})
         ORDER BY lower(a.full_name) ASC, a.id ASC`,
        ...postIds
      ),
      queryAll(
        `SELECT m.post_id, c.id, c.first_name, c.last_name
         FROM media m JOIN child c ON c.id = m.child_id
         WHERE m.post_id IN (${placeholders})
         ORDER BY c.first_name ASC, c.last_name ASC`,
        ...postIds
      ),
    ]);
    for (const tagRow of tagRows as Array<Row & { post_id: string }>) {
      const post = byId.get(String(tagRow.post_id));
      if (post) (post.tags as unknown[]).push({ id: tagRow.id, first_name: tagRow.first_name, last_name: tagRow.last_name });
    }
    for (const commentRow of commentRows as Array<Row & { post_id: string }>) {
      const post = byId.get(String(commentRow.post_id));
      // KID-2569: comments on a post whose comments are off stay in the table
      // but are hidden from every feed read — the UI never receives them.
      if (post && Number(post.allow_comments ?? 1) !== 0) (post.comments as unknown[]).push(commentRow);
    }
    for (const likeRow of likeRows as Array<Row & { post_id: string }>) {
      const post = byId.get(String(likeRow.post_id));
      if (post) {
        (post.likers as unknown[]).push({
          id: likeRow.id,
          full_name: likeRow.full_name,
          role: likeRow.role,
        });
      }
    }
    for (const mediaRow of mediaRows as Array<Row & { post_id: string }>) {
      const post = byId.get(String(mediaRow.post_id));
      if (post) {
        (post.mediaTags as unknown[]).push({
          id: mediaRow.id,
          first_name: mediaRow.first_name,
          last_name: mediaRow.last_name,
        });
      }
    }
  }
  return results;
}

export async function newsfeedForChild(childId: string, forAccountId?: string): Promise<Row[]> {
  const rows = await queryAll(
    `SELECT p.*, a.full_name AS author_name,
            (SELECT COUNT(*) FROM newsfeed_like l WHERE l.post_id = p.id) AS like_count,
            CASE WHEN p.allow_comments = 0 THEN 0
                 ELSE (SELECT COUNT(*) FROM newsfeed_comment c WHERE c.post_id = p.id)
            END AS comment_count,
            EXISTS(SELECT 1 FROM newsfeed_like l WHERE l.post_id = p.id AND l.account_id = ?) AS liked
     FROM newsfeed_post p
     JOIN newsfeed_tag t ON t.post_id = p.id
     JOIN account a ON a.id = p.account_id
     WHERE t.child_id = ? AND p.body NOT LIKE '${NEWSFEED_ACTIVITY_PREFIX_PATTERN}'
     ORDER BY p.created_at DESC, p.id DESC`,
    forAccountId ?? "",
    childId
  );
  const results: Row[] = rows.map((row) => ({ ...row, likers: [], comments: [] }));
  if (rows.length > 0) {
    const byId = new Map<string, Row>(rows.map((row, i) => [String(row.id), results[i]]));
    const postIds = rows.map((row) => String(row.id));
    const placeholders = postIds.map(() => "?").join(", ");
    const [likeRows, commentRows] = await Promise.all([
      queryAll(
        `SELECT l.post_id, a.id, a.full_name, a.role
         FROM newsfeed_like l JOIN account a ON a.id = l.account_id
         WHERE l.post_id IN (${placeholders})
         ORDER BY lower(a.full_name) ASC, a.id ASC`,
        ...postIds
      ),
      queryAll(
        `SELECT c.*, a.full_name
         FROM newsfeed_comment c JOIN account a ON a.id = c.account_id
         WHERE c.post_id IN (${placeholders})
         ORDER BY c.created_at ASC`,
        ...postIds
      ),
    ]);
    for (const likeRow of likeRows as Array<Row & { post_id: string }>) {
      const post = byId.get(String(likeRow.post_id));
      if (post) {
        (post.likers as unknown[]).push({
          id: likeRow.id,
          full_name: likeRow.full_name,
          role: likeRow.role,
        });
      }
    }
    for (const commentRow of commentRows as Array<Row & { post_id: string }>) {
      const post = byId.get(String(commentRow.post_id));
      // KID-2569/KID-2590 fix: comments-off posts hide their comments from
      // every feed read, including the child profile feed.
      if (post && Number(post.allow_comments ?? 1) !== 0) {
        (post.comments as unknown[]).push(commentRow);
      }
    }
  }
  return results;
}

// KID-2487: who liked a post. The caller has already authorized the viewer, and
// only audience members can reach the like action, so the list stays inside
// the post's audience by construction.
export async function listPostLikers(postId: string): Promise<Row[]> {
  return queryAll(
    `SELECT a.id, a.full_name, a.role
     FROM newsfeed_like l JOIN account a ON a.id = l.account_id
     WHERE l.post_id = ?
     ORDER BY lower(a.full_name) ASC, a.id ASC`,
    postId
  );
}

// KID-2487: photos are tagged by linking each child to the post's existing
// stored object. The URL/REF is shared, so one physical file backs every link.
function newsfeedPhotoKind(url: string): "image" | "video" {
  const stored = String(url ?? "");
  if (stored.startsWith("data:video/")) return "video";
  if (stored.startsWith("data:image/")) return "image";
  const ext = stored.split("?")[0].split("#")[0].split(".").pop()?.toLowerCase() ?? "";
  return ["mp4", "mov", "webm", "m4v", "3gp", "ogv"].includes(ext) ? "video" : "image";
}

// KID-2480/KID-2487: staff room scope for managing a post photo. Owners and
// admins are unscoped (null); teachers/caregivers get only their assigned
// rooms, and an unlinked staff account gets [] rather than an accidental
// whole-center scope.
async function newsfeedManageableRoomIds(
  instituteId: string,
  accountId: string,
  role: string
): Promise<string[] | null> {
  if (role === "owner" || role === "admin") return null;
  const acct = await queryGet("SELECT staff_id FROM account WHERE id = ?", accountId);
  const staffId = acct?.staff_id ? String(acct.staff_id) : null;
  if (!staffId) return [];
  const rooms = await queryAll(
    `SELECT r.id FROM room r JOIN staff_room sr ON sr.room_id = r.id
     JOIN staff s ON s.id = sr.staff_id
     WHERE s.institute_id = ? AND sr.staff_id = ? ORDER BY r.name`,
    instituteId,
    staffId
  );
  return rooms.map((r) => String(r.id));
}

// KID-2487: mirrors listNewsfeed's single-post visibility for staff. An
// untagged post is center-wide only for owners/admins; a scoped teacher sees a
// post only when one of its tags belongs to an assigned classroom.
export async function newsfeedPostVisibleToStaff(
  instituteId: string,
  accountId: string,
  role: string,
  postId: string
): Promise<boolean> {
  const post = await queryGet(
    "SELECT institute_id, body FROM newsfeed_post WHERE id = ?",
    postId
  );
  if (!post || String(post.institute_id) !== instituteId) return false;
  if (String(post.body ?? "").startsWith("Activity: ")) return false;
  const roomIds = await newsfeedManageableRoomIds(instituteId, accountId, role);
  if (roomIds === null) return true;
  if (roomIds.length === 0) return false;
  const row = await queryGet(
    `SELECT 1 AS ok FROM newsfeed_tag t JOIN child c ON c.id = t.child_id
     WHERE t.post_id = ? AND c.room_id IN (${roomIds.map(() => "?").join(", ")})`,
    postId,
    ...roomIds
  );
  return !!row;
}

// KID-2487: tagging a child adds the photo to that child's media section, so
// every parent account linked to the child becomes an audience of the photo.
// A post whose tags restrict its audience must already reach all of those
// parents; otherwise the tag would expose the photo to an audience smaller
// than the child's own parents and is refused.
export async function newsfeedTagAudienceAllowsChild(postId: string, childId: string): Promise<boolean> {
  const tagged = await queryAll("SELECT child_id FROM newsfeed_tag WHERE post_id = ?", postId);
  if (tagged.length === 0) return true;
  const taggedIds = tagged.map((r) => String(r.child_id));
  if (taggedIds.includes(childId)) return true;
  const candidateParents = await queryAll(
    `SELECT DISTINCT fm.account_id FROM family_member fm
     JOIN account a ON a.id = fm.account_id
     WHERE fm.child_id = ? AND a.role = 'parent'`,
    childId
  );
  const candidateIds = candidateParents.map((r) => String(r.account_id));
  if (candidateIds.length === 0) return true;
  const audience = await queryAll(
    `SELECT DISTINCT fm.account_id FROM family_member fm
     JOIN account a ON a.id = fm.account_id
     WHERE fm.child_id IN (${taggedIds.map(() => "?").join(", ")}) AND a.role = 'parent'`,
    ...taggedIds
  );
  const allowed = new Set(audience.map((r) => String(r.account_id)));
  return candidateIds.every((id) => allowed.has(id));
}

export type NewsfeedPhotoTagResult = {
  ok: boolean;
  error?: "post_not_found" | "no_media" | "forbidden" | "audience";
  blockedChildIds: string[];
  taggedChildIds: string[];
};

// KID-2487: replace the photo's child tags with `childIds`, atomically.
// - Untagging deletes only the link row; the post photo object is untouched.
// - Links outside the actor's room scope are preserved, so one teacher cannot
//   remove another classroom's tag.
// - Children outside the actor's scope or the post's audience are refused and
//   reported, while the allowed children still save.
export async function setNewsfeedPhotoTags(data: {
  instituteId: string;
  accountId: string;
  role: string;
  postId: string;
  childIds: string[];
}): Promise<NewsfeedPhotoTagResult> {
  const post = await queryGet(
    "SELECT * FROM newsfeed_post WHERE id = ? AND institute_id = ?",
    data.postId,
    data.instituteId
  );
  if (!post) {
    return { ok: false, error: "post_not_found", blockedChildIds: [], taggedChildIds: [] };
  }
  if (!post.media_url) {
    return { ok: false, error: "no_media", blockedChildIds: [], taggedChildIds: [] };
  }
  // KID-2570: defense in depth — the Parents toggle is re-read at the data
  // layer so a future parent tagging surface cannot skip the action guard.
  if (data.role === "parent" && !(await parentMediaTaggingAllowed(data.instituteId))) {
    return { ok: false, error: "forbidden", blockedChildIds: [], taggedChildIds: [] };
  }
  if (!(await newsfeedPostVisibleToStaff(data.instituteId, data.accountId, data.role, data.postId))) {
    return { ok: false, error: "forbidden", blockedChildIds: [], taggedChildIds: [] };
  }

  const allowedRoomIds = await newsfeedManageableRoomIds(data.instituteId, data.accountId, data.role);
  const children = await queryAll("SELECT id, room_id FROM child WHERE institute_id = ?", data.instituteId);
  const childRoom = new Map<string, string>();
  for (const child of children) childRoom.set(String(child.id), String(child.room_id ?? ""));

  // An existing link is kept as-is when it is still checked. This lets an
  // editor open a photo that another classroom already tagged and save without
  // a spurious refusal, and it never removes a link they do not manage.
  const existingLinks = await queryAll(
    "SELECT child_id FROM media WHERE post_id = ? AND child_id IS NOT NULL",
    data.postId
  );
  const existingLinkIds = new Set(existingLinks.map((r) => String(r.child_id)));
  const wanted = Array.from(new Set(data.childIds.map((id) => String(id)).filter(Boolean)));
  const allowed: string[] = [];
  const blocked: string[] = [];
  for (const childId of wanted) {
    if (existingLinkIds.has(childId)) {
      allowed.push(childId);
      continue;
    }
    if (!childRoom.has(childId)) {
      blocked.push(childId);
      continue;
    }
    if (allowedRoomIds !== null && !allowedRoomIds.includes(childRoom.get(childId) ?? "")) {
      blocked.push(childId);
      continue;
    }
    if (!(await newsfeedTagAudienceAllowsChild(data.postId, childId))) {
      blocked.push(childId);
      continue;
    }
    allowed.push(childId);
  }

  const url = String(post.media_url);
  const kind = newsfeedPhotoKind(url);
  await withTransaction(async (tx) => {
    const existing = await tx.queryAll(
      `SELECT m.child_id, c.room_id FROM media m
       JOIN child c ON c.id = m.child_id
       WHERE m.post_id = ? AND m.child_id IS NOT NULL`,
      data.postId
    );
    const existingIds = new Set(existing.map((r) => String(r.child_id)));
    const removable: string[] = [];
    for (const row of existing) {
      const childId = String(row.child_id);
      // Leave another classroom's link alone.
      if (allowedRoomIds !== null && !allowedRoomIds.includes(String(row.room_id ?? ""))) continue;
      if (!allowed.includes(childId)) removable.push(childId);
    }
    for (const childId of removable) {
      await tx.queryRun("DELETE FROM media WHERE post_id = ? AND child_id = ?", data.postId, childId);
    }
    for (const childId of allowed) {
      if (existingIds.has(childId)) continue;
      await tx.queryRun(
        `INSERT INTO media (id, institute_id, url, kind, caption, child_id, account_id, post_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        uid(),
        data.instituteId,
        url,
        kind,
        null,
        childId,
        data.accountId,
        data.postId
      );
    }
  });

  const linked = await queryAll(
    "SELECT child_id FROM media WHERE post_id = ? AND child_id IS NOT NULL",
    data.postId
  );
  return {
    ok: blocked.length === 0,
    error: blocked.length > 0 ? "audience" : undefined,
    blockedChildIds: blocked,
    taggedChildIds: linked.map((r) => String(r.child_id)),
  };
}

// KID-2535/F-03: the one visibility rule the like/comment WRITES use. It
// mirrors the read surfaces: owners/admins see every post in the tenant,
// scoped staff see a post only through a tag in an assigned classroom (the
// same filter listNewsfeed applies), and a parent/family account sees a post
// only when it tags a child they are linked to in this tenant. The post must
// belong to the request tenant in every case.
export async function newsfeedPostVisibleToAccount(
  instituteId: string,
  accountId: string,
  role: string,
  postId: string
): Promise<boolean> {
  if (!instituteId || !postId) return false;
  const post = await queryGet(
    "SELECT institute_id, body FROM newsfeed_post WHERE id = ? LIMIT 1",
    postId
  );
  if (!post || String(post.institute_id ?? "") !== instituteId) return false;
  if (String(post.body ?? "").startsWith("Activity: ")) return false;

  if (role === "parent") {
    const linked = await queryGet(
      `SELECT 1 AS ok FROM newsfeed_tag t
       JOIN family_member fm ON fm.child_id = t.child_id
       JOIN child c ON c.id = t.child_id
       WHERE t.post_id = ? AND fm.account_id = ? AND fm.role != 'no_access'
         AND c.institute_id = ?
       LIMIT 1`,
      postId,
      accountId,
      instituteId
    );
    return !!linked;
  }

  const roomIds = await scopedRoomIds(instituteId, accountId);
  if (roomIds === null) return true;
  if (roomIds.length === 0) return false;
  const row = await queryGet(
    `SELECT 1 AS ok FROM newsfeed_tag t
     JOIN child c ON c.id = t.child_id
     WHERE t.post_id = ? AND c.institute_id = ?
       AND c.room_id IN (${roomIds.map(() => "?").join(", ")})
     LIMIT 1`,
    postId,
    instituteId,
    ...roomIds
  );
  return !!row;
}

export async function toggleLike(
  postId: string,
  accountId: string,
  instituteId?: string
): Promise<{ liked: boolean }> {
  // KID-2535/F-03: when a tenant is supplied, a like can never be written for
  // a post outside it (defense in depth behind the action's visibility check).
  if (instituteId) {
    const post = await queryGet(
      "SELECT id FROM newsfeed_post WHERE id = ? AND institute_id = ? LIMIT 1",
      postId,
      instituteId
    );
    if (!post) return { liked: false };
  }
  const existing = await queryGet("SELECT * FROM newsfeed_like WHERE post_id = ? AND account_id = ?", postId, accountId);
  if (existing) {
    await queryRun("DELETE FROM newsfeed_like WHERE post_id = ? AND account_id = ?", postId, accountId);
    return { liked: false };
  }
  await queryRun("INSERT INTO newsfeed_like (post_id, account_id) VALUES (?, ?) ON CONFLICT DO NOTHING", postId, accountId);
  return { liked: true };
}

export async function addComment(
  postId: string,
  accountId: string,
  body: string,
  instituteId?: string
): Promise<Row | null> {
  // KID-2535/F-03: same tenant constraint on the comment write.
  // KID-2569: a post with comments off refuses the write server-side, so a
  // tampered client cannot add a comment the UI would then hide.
  const post = await queryGet(
    `SELECT id, allow_comments FROM newsfeed_post
     WHERE id = ?${instituteId ? " AND institute_id = ?" : ""} LIMIT 1`,
    ...(instituteId ? [postId, instituteId] : [postId])
  );
  if (!post) return null;
  if (Number(post.allow_comments ?? 1) === 0) return null;
  const id = uid();
  await queryRun("INSERT INTO newsfeed_comment (id, post_id, account_id, body) VALUES (?, ?, ?, ?)", id, postId, accountId, body);
  return (await queryGet("SELECT * FROM newsfeed_comment WHERE id = ?", id))!;
}

// ---------- Messaging ----------
export async function sendMessage(data: {
  instituteId: string;
  senderAccountId: string;
  recipientAccountId: string;
  body: string;
  threadId?: string | null;
  attachmentUrl?: string | null;
  attachmentName?: string | null;
}): Promise<Row> {
  const id = uid();
  await queryRun(
    "INSERT INTO message (id, institute_id, sender_account_id, recipient_account_id, body, thread_id, attachment_url, attachment_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    id,
    data.instituteId,
    data.senderAccountId,
    data.recipientAccountId,
    data.body,
    data.threadId ?? null,
    data.attachmentUrl ?? null,
    data.attachmentName ?? null
  );
  // KID-2455: a new message wakes an archived thread for its recipient. The
  // archive is view organization only — it never blocks delivery.
  if (data.threadId) {
    await queryRun(
      "UPDATE message_thread_participant SET archived_at = NULL WHERE thread_id = ? AND account_id = ?",
      data.threadId,
      data.recipientAccountId
    );
  }
  // KID-474: the durable in-app notification rides the same write — the
  // recipient (any role) gets a row for their unread badge and center, and
  // message rows never duplicate thanks to the stable per-message ref.
  // KID-1329: a family or pickup link can never view messages, so its
  // notification paths must stay dark too — the emission is skipped for
  // parent-role recipients whose most-permissive family link is not "parent".
  // Staff recipients are unaffected (an account role is not a family link).
  try {
    const recipient = await queryGet("SELECT role FROM account WHERE id = ?", data.recipientAccountId);
    let suppress = false;
    if (String(recipient?.role ?? "") === "parent") {
      // Same-module helper (also consumed by the actions gate).
      const access = (await familyAccessForAccount(data.recipientAccountId)) ?? "parent";
      // family/pickup links both have views of messages that fail closed, so
      // neither gets a messages notification row.
      suppress = access === "family" || access === "pickup";
    }
    if (!suppress) {
      const sender = await queryGet("SELECT full_name FROM account WHERE id = ?", data.senderAccountId);
      await emitNotifications({
        instituteId: data.instituteId,
        accountIds: [data.recipientAccountId],
        activity: "messages",
        kind: "message",
        payload: {
          senderName: String(sender?.full_name ?? ""),
          body: String(data.body).slice(0, 280),
          threadId: data.threadId ?? null,
        },
        ref: `msg-${id}`,
      });
    }
  } catch (err) {
    console.error(`KID-474 message notification emission failed (message=${id}):`, err);
  }
  return (await queryGet("SELECT * FROM message WHERE id = ?", id))!;
}

export async function conversation(a: string, b: string): Promise<Row[]> {
  return queryAll(
    `SELECT m.*, ac.full_name AS from_name, sc.full_name AS to_name
     FROM message m
     JOIN account ac ON ac.id = m.sender_account_id
     JOIN account sc ON sc.id = m.recipient_account_id
     WHERE (m.sender_account_id = ? AND m.recipient_account_id = ?)
        OR (m.sender_account_id = ? AND m.recipient_account_id = ?)
     ORDER BY m.created_at ASC`,
    a,
    b,
    b,
    a
  );
}

export async function markRead(otherAccountId: string, me: string): Promise<void> {
  await queryRun("UPDATE message SET read = 1 WHERE sender_account_id = ? AND recipient_account_id = ?", otherAccountId, me);
  // KID-474: bridge the durable badge — reading the conversation clears the
  // matching unread notification rows for that sender's messages.
  try {
    await queryRun(
      `UPDATE notification SET read_at = ?
       WHERE account_id = ? AND activity = 'messages' AND read_at IS NULL
         AND ref IN (SELECT 'msg-' || id FROM message
                     WHERE sender_account_id = ? AND recipient_account_id = ? AND read = 1)`,
      new Date().toISOString(),
      me,
      otherAccountId,
      me
    );
  } catch (err) {
    console.error("KID-474 badge bridge failed in markRead:", err);
  }
}

export async function markThreadRead(threadId: string, me: string): Promise<void> {
  await queryRun("UPDATE message SET read = 1 WHERE thread_id = ? AND recipient_account_id = ?", threadId, me);
  // KID-474: same badge bridge, scoped to the thread that was read.
  try {
    await queryRun(
      `UPDATE notification SET read_at = ?
       WHERE account_id = ? AND activity = 'messages' AND read_at IS NULL
         AND ref IN (SELECT 'msg-' || id FROM message WHERE thread_id = ? AND recipient_account_id = ? AND read = 1)`,
      new Date().toISOString(),
      me,
      threadId,
      me
    );
  } catch (err) {
    console.error("KID-474 badge bridge failed in markThreadRead:", err);
  }
}

// KID-56: unread counts drive badges + row highlighting.
export async function unreadCountForAccount(accountId: string): Promise<number> {
  const row = await queryGet(
    "SELECT COUNT(*) c FROM message WHERE recipient_account_id = ? AND read = 0",
    accountId
  );
  return Number(row?.c ?? 0);
}

// KID-56 / KID-103: rooms (classrooms) a staff account is assigned to.
// Owners and admins are never scoped; staff linked to a staff record are scoped
// to their assigned rooms. An unlinked account (parent / legacy) is unscoped.
export async function scopedRoomIds(instituteId: string, accountId: string): Promise<string[] | null> {
  const acct = await queryGet("SELECT staff_id, role FROM account WHERE id = ?", accountId);
  const role = String(acct?.role ?? "");
  if (role === "owner" || role === "admin") return null;
  const staffId = acct?.staff_id ? String(acct.staff_id) : null;
  if (!staffId) return null;
  const rooms = await queryAll(
    `SELECT r.id FROM room r JOIN staff_room sr ON sr.room_id = r.id
     JOIN staff s ON s.id = sr.staff_id
     WHERE s.institute_id = ? AND sr.staff_id = ? ORDER BY r.name`,
    instituteId,
    staffId
  );
  return rooms.map((r) => String(r.id));
}

// KID-207: the room scope for the message composer (recipient lists, class
// channels, and the send gate). A parent has no staff row, and that absence
// used to read as "unscoped admin-like": every room and every parent of
// whatever institute the page happened to be pinned to. The parent scope is
// now derived from the parent's own records instead — `family_member → child`
// filtered to the page's institute, so a wrong pin (stale invite tenancy, the
// pre-KID-199.3 indexer, anything) can only ever fail closed, never leak
// another centre. A parent with no family links in the pin scopes to []
// (empty composer), NEVER to null. Staff/owner semantics stay the
// `scopedRoomIds` ones above.
export async function messagingRoomIds(instituteId: string, accountId: string): Promise<string[] | null> {
  const acct = await queryGet("SELECT role FROM account WHERE id = ?", accountId);
  if (String(acct?.role ?? "") === "parent") {
    const rooms = await queryAll(
      `SELECT DISTINCT c.room_id AS room_id FROM family_member fm
       JOIN child c ON c.id = fm.child_id
       WHERE fm.account_id = ? AND c.institute_id = ? AND c.room_id IS NOT NULL
       ORDER BY c.room_id`,
      accountId,
      instituteId
    );
    return rooms.map((r) => String(r.room_id));
  }
  return scopedRoomIds(instituteId, accountId);
}

// KID-103: returns true when the child is in one of the account's assigned
// classrooms. Owners/admins always pass.
// KID-1328: the child must belong to the requested institute BEFORE the
// admin/owner bypass — the early `roomIds === null → true` used to fire
// first, so an owner/admin of another tenant could authorize any child id
// (portal child pages + every assertChildInScope write guard). The institute
// match now mirrors isChildVisibleToAccount's kid372 rule; a missing row or
// a foreign-tenant child always fails closed, and same-tenant roles are
// unchanged (owner/admin unscoped, staff classroom-scoped).
export async function isChildInScope(instituteId: string, accountId: string, childId: string): Promise<boolean> {
  if (!instituteId) return false;
  const child = await queryGet("SELECT room_id FROM child WHERE id = ? AND institute_id = ?", childId, instituteId);
  if (!child) return false;
  const roomIds = await scopedRoomIds(instituteId, accountId);
  if (roomIds === null) return true;
  if (roomIds.length === 0) return false;
  return roomIds.includes(String(child.room_id ?? ""));
}

// KID-372: the /child parent surface authorizes by raw child id (the portal
// twin keeps its own KID-103 check). A family-linked account (parent,
// relative contact, carer) passes ONLY through its own family_member row —
// a forged id can never borrow the child's tenancy — and staff of the same
// centre keep the KID-103 classroom rule. The child must belong to the given
// institute first: the legacy first-institute fallback can never authorize a
// child that is not in the request tenant (fail closed, empty institute too).
export async function isChildVisibleToAccount(
  instituteId: string,
  accountId: string,
  childId: string
): Promise<boolean> {
  if (!instituteId) return false;
  const child = await queryGet("SELECT institute_id FROM child WHERE id = ? LIMIT 1", childId);
  if (!child || String(child.institute_id ?? "") !== instituteId) return false;
  const family = await queryGet(
    "SELECT 1 AS ok FROM family_member WHERE account_id = ? AND child_id = ? LIMIT 1",
    accountId,
    childId
  );
  if (family) return true;
  const { isAdminRole } = await import("./role");
  const acct = await queryGet("SELECT staff_id, role FROM account WHERE id = ? LIMIT 1", accountId);
  const staffId = acct?.staff_id ? String(acct.staff_id) : null;
  if (!staffId && !isAdminRole(String(acct?.role ?? ""))) return false;
  return isChildInScope(instituteId, accountId, childId);
}

// KID-103: rooms visible to the account (all for admins/owners, assigned only
// for staff).
export async function listRoomsScoped(instituteId: string, accountId: string): Promise<Row[]> {
  const roomIds = await scopedRoomIds(instituteId, accountId);
  if (roomIds === null) return listRooms(instituteId);
  if (roomIds.length === 0) return [];
  const placeholders = roomIds.map(() => "?").join(", ");
  return queryAll(
    `SELECT * FROM room WHERE institute_id = ? AND id IN (${placeholders}) ORDER BY name`,
    instituteId,
    ...roomIds
  );
}

// KID-56: staff see only parents in their assigned classrooms; owners/admins
// see the full parent list. KID-207: parents see the parents of the rooms
// THEIR OWN children attend (family-derived scope, see `messagingRoomIds`).
// Recipient rows carry the parent's own name (a child can have several
// parents — staff message a specific parent); the viewer's own account is
// never a recipient row.
export async function parentAccountsScoped(instituteId: string, accountId: string): Promise<Row[]> {
  const roomIds = await messagingRoomIds(instituteId, accountId);
  if (roomIds === null) return (await parentAccounts(instituteId)).filter((p) => String(p.id) !== String(accountId));
  if (roomIds.length === 0) return [];
  const placeholders = roomIds.map(() => "?").join(", ");
  return queryAll(
    `SELECT DISTINCT a.id, a.email, a.full_name
     FROM account a
     JOIN family_member fm ON fm.account_id = a.id
     JOIN child c ON c.id = fm.child_id
     WHERE c.institute_id = ? AND a.role = 'parent' AND c.room_id IN (${placeholders})
       AND a.id <> ?
     ORDER BY a.full_name`,
    instituteId,
    ...roomIds,
    accountId
  );
}

// KID-56: pre-defined class channels (one per room in scope) with the number
// of parents and staff reachable through each channel. KID-207: parent scope
// is family-derived (see messagingRoomIds).
export async function roomChannelsForAccount(instituteId: string, accountId: string): Promise<Row[]> {
  const roomIds = await messagingRoomIds(instituteId, accountId);
  const rooms =
    roomIds === null
      ? await queryAll("SELECT * FROM room WHERE institute_id = ? ORDER BY name", instituteId)
      : roomIds.length === 0
        ? []
        : await queryAll(
            `SELECT * FROM room WHERE institute_id = ? AND id IN (${roomIds.map(() => "?").join(", ")}) ORDER BY name`,
            instituteId,
            ...roomIds
          );
  const out: Row[] = [];
  for (const r of rooms) {
    const [parents, staff] = await Promise.all([
      roomParentIds(instituteId, String(r.id)),
      roomStaffIds(instituteId, String(r.id)),
    ]);
    out.push({ ...r, parent_count: parents.length, staff_count: staff.length });
  }
  return out;
}

// KID-182: store a composer attachment on the thread itself so it renders in
// the staff and parent thread views. Data-URL path: url + original file name.
export async function setThreadAttachment(threadId: string, url: string, name: string): Promise<void> {
  await queryRun(
    "UPDATE message_thread SET attachment_url = ?, attachment_name = ? WHERE id = ?",
    url,
    name,
    threadId
  );
}

// KID-182: accounts of role staff/admin/owner attached to the given room
// via staff_room. Unlinked admins resolve to nothing here by design — a channel
// only reaches staff records actually assigned to the classroom.
export async function roomStaffIds(instituteId: string, roomId: string): Promise<string[]> {
  const rows = await queryAll(
    `SELECT DISTINCT a.id
     FROM account a
     JOIN staff s ON s.id = a.staff_id
     JOIN staff_room sr ON sr.staff_id = s.id
     WHERE s.institute_id = ? AND sr.room_id = ? AND a.role IN ('staff','admin','owner')`,
    instituteId,
    roomId
  );
  return rows.map((r) => String(r.id));
}

export async function roomParentIds(instituteId: string, roomId: string): Promise<string[]> {
  const rows = await queryAll(
    `SELECT DISTINCT a.id FROM account a
     JOIN family_member fm ON fm.account_id = a.id
     JOIN child c ON c.id = fm.child_id
     WHERE c.institute_id = ? AND a.role = 'parent' AND c.room_id = ?`,
    instituteId,
    roomId
  );
  return rows.map((r) => String(r.id));
}

// KID-56: threads (group or private-multi). Fan-out rows share thread_id so
// every participant's reply lands in the same thread when group mode is on.
export async function createMessageThread(data: {
  instituteId: string;
  title?: string;
  isGroup: boolean;
  createdBy: string;
  participantIds: string[];
  attachmentUrl?: string;
  attachmentName?: string;
}): Promise<Row> {
  const id = uid();
  await queryRun(
    "INSERT INTO message_thread (id, institute_id, title, is_group, created_by_account_id, attachment_url, attachment_name) VALUES (?, ?, ?, ?, ?, ?, ?)",
    id,
    data.instituteId,
    data.title ?? null,
    data.isGroup ? 1 : 0,
    data.createdBy,
    data.attachmentUrl ?? null,
    data.attachmentName ?? null
  );
  const unique = Array.from(new Set([data.createdBy, ...data.participantIds]));
  for (const pid of unique) {
    await queryRun(
      "INSERT INTO message_thread_participant (thread_id, account_id) VALUES (?, ?)",
      id,
      pid
    );
  }
  return (await queryGet("SELECT * FROM message_thread WHERE id = ?", id))!;
}

export async function threadParticipantIds(threadId: string): Promise<string[]> {
  const rows = await queryAll("SELECT account_id FROM message_thread_participant WHERE thread_id = ?", threadId);
  return rows.map((r) => String(r.account_id));
}

export async function threadForViewer(threadId: string, viewerId: string): Promise<Row | undefined> {
  // KID-2449: the creator's role tells the reply guard whether the parent may
  // reply regardless of room assignment (staff/admin-initiated threads).
  // KID-2455: the viewer's own archive flag travels with the thread so the
  // open-thread view can offer the matching archive/unarchive control.
  const thread = await queryGet(
    `SELECT t.*,
            (SELECT role FROM account WHERE id = t.created_by_account_id) AS creator_role,
            (SELECT archived_at FROM message_thread_participant
              WHERE thread_id = t.id AND account_id = ?) AS archived_at
     FROM message_thread t WHERE t.id = ?`,
    viewerId,
    threadId
  );
  if (!thread) return undefined;
  const participants = await threadParticipantIds(threadId);
  if (!participants.includes(viewerId)) return undefined;
  return { ...thread, participant_ids: participants };
}

export async function threadMessages(threadId: string): Promise<Row[]> {
  return queryAll(
    `SELECT m.*, ac.full_name AS from_name, sc.full_name AS to_name
     FROM message m
     JOIN account ac ON ac.id = m.sender_account_id
     JOIN account sc ON sc.id = m.recipient_account_id
     WHERE m.thread_id = ? ORDER BY m.created_at ASC`,
    threadId
  );
}

// ---------- KID-2569: messaging policy + monitoring ----------

/** Roles of every participant of a thread (one row per participant account). */
export async function threadParticipantRoles(threadId: string): Promise<string[]> {
  const rows = await queryAll(
    `SELECT a.role FROM message_thread_participant p
     JOIN account a ON a.id = p.account_id
     WHERE p.thread_id = ?`,
    threadId
  );
  return rows.map((r) => String(r.role ?? ""));
}

/**
 * Staff <-> parent threads available to the owner/admin monitoring surface.
 * Only threads that mix at least one parent account with at least one
 * staff-side account qualify; names travel with the row for the list.
 */
export async function listStaffParentThreads(instituteId: string): Promise<Row[]> {
  const threads = await queryAll(
    `SELECT t.*, t.title AS thread_title,
            (SELECT body FROM message WHERE thread_id = t.id ORDER BY created_at DESC LIMIT 1) AS last_message,
            (SELECT created_at FROM message WHERE thread_id = t.id ORDER BY created_at DESC LIMIT 1) AS last_at
     FROM message_thread t
     WHERE t.institute_id = ?
       AND EXISTS (SELECT 1 FROM message_thread_participant p
                   JOIN account a ON a.id = p.account_id
                   WHERE p.thread_id = t.id AND a.role = 'parent')
       AND EXISTS (SELECT 1 FROM message_thread_participant p
                   JOIN account a ON a.id = p.account_id
                   WHERE p.thread_id = t.id AND a.role IN ('staff','admin','owner'))
     ORDER BY last_at DESC`,
    instituteId
  );
  if (threads.length === 0) return [];
  const ids = threads.map((t) => String(t.id));
  const participantRows = await queryAll(
    `SELECT p.thread_id, a.full_name, a.role
     FROM message_thread_participant p
     JOIN account a ON a.id = p.account_id
     WHERE p.thread_id IN (${ids.map(() => "?").join(", ")})
     ORDER BY a.full_name ASC`,
    ...ids
  );
  const namesByThread = new Map<string, string[]>();
  const rolesByThread = new Map<string, string[]>();
  for (const row of participantRows) {
    const key = String(row.thread_id);
    const name = String(row.full_name ?? "").trim();
    if (name) namesByThread.set(key, [...(namesByThread.get(key) ?? []), name]);
    rolesByThread.set(key, [...(rolesByThread.get(key) ?? []), String(row.role ?? "")]);
  }
  for (const thread of threads) {
    const key = String(thread.id);
    thread.participant_names = namesByThread.get(key) ?? [];
    thread.participant_roles = rolesByThread.get(key) ?? [];
  }
  return threads;
}

/**
 * A single staff <-> parent thread for the monitoring surface, tenant-scoped.
 * Returns undefined for a foreign/invisible thread, a thread with no parent
 * participant, or a staff-only thread — monitoring never reaches those.
 */
export async function threadForMonitor(
  threadId: string,
  instituteId: string
): Promise<Row | undefined> {
  const thread = await queryGet(
    `SELECT t.*,
            (SELECT role FROM account WHERE id = t.created_by_account_id) AS creator_role
     FROM message_thread t
     WHERE t.id = ? AND t.institute_id = ?`,
    threadId,
    instituteId
  );
  if (!thread) return undefined;
  const participants = await queryAll(
    `SELECT p.account_id, a.full_name, a.role
     FROM message_thread_participant p
     JOIN account a ON a.id = p.account_id
     WHERE p.thread_id = ?`,
    threadId
  );
  const roles = participants.map((r) => String(r.role ?? ""));
  const { threadMessagingKind } = await import("./messaging-policy");
  if (threadMessagingKind(roles) !== "staff-parent") return undefined;
  const nameById: Record<string, string> = {};
  for (const row of participants) nameById[String(row.account_id)] = String(row.full_name ?? "?");
  return {
    ...thread,
    participant_ids: participants.map((r) => String(r.account_id)),
    participant_roles: roles,
    participant_names: nameById,
  };
}

/** Append one monitoring audit row (who viewed which thread, when). */
export async function recordThreadView(input: {
  instituteId: string;
  threadId: string;
  viewerAccountId: string;
  viewerName?: string | null;
}): Promise<void> {
  await queryRun(
    `INSERT INTO message_thread_view_log
      (id, institute_id, thread_id, viewer_account_id, viewer_name)
     VALUES (?, ?, ?, ?, ?)`,
    uid(),
    input.instituteId,
    input.threadId,
    input.viewerAccountId,
    input.viewerName ?? null
  );
}

/** Recent monitoring reads, newest first, for the settings page. */
export async function listThreadViewLog(instituteId: string, limit = 25): Promise<Row[]> {
  return queryAll(
    `SELECT l.*, t.title AS thread_title
     FROM message_thread_view_log l
     LEFT JOIN message_thread t ON t.id = l.thread_id
     WHERE l.institute_id = ?
     ORDER BY l.viewed_at DESC
     LIMIT ?`,
    instituteId,
    limit
  );
}

export async function threadsForAccount(
  accountId: string,
  opts?: { archived?: boolean }
): Promise<Row[]> {
  // KID-2455: the Active/Archived toggle filters on the viewer's participant
  // row. `archived` omitted keeps every thread (callers that need the whole
  // list, such as the scoping policy, still get it).
  const archivedFilter =
    opts?.archived === true
      ? "AND p.archived_at IS NOT NULL"
      : opts?.archived === false
        ? "AND p.archived_at IS NULL"
        : "";
  const threads = await queryAll(
    `SELECT t.*, t.title AS thread_title,
            (SELECT role FROM account WHERE id = t.created_by_account_id) AS creator_role,
            p.archived_at AS archived_at,
            (SELECT body FROM message WHERE thread_id = t.id ORDER BY created_at DESC LIMIT 1) AS last_message,
            (SELECT created_at FROM message WHERE thread_id = t.id ORDER BY created_at DESC LIMIT 1) AS last_at,
            (SELECT COUNT(*) FROM message WHERE thread_id = t.id AND recipient_account_id = ? AND read = 0) AS unread_count
     FROM message_thread t
     JOIN message_thread_participant p ON p.thread_id = t.id
     WHERE p.account_id = ? ${archivedFilter}
     ORDER BY last_at DESC`,
    accountId,
    accountId
  );
  // KID-2455: the conversation row names the other participants. One batched
  // read serves every thread on the page (no per-thread query), and the viewer
  // is left out because they already know who they are.
  if (threads.length > 0) {
    const ids = threads.map((t) => String(t.id));
    const participantRows = await queryAll(
      `SELECT p.thread_id, a.full_name
       FROM message_thread_participant p
       JOIN account a ON a.id = p.account_id
       WHERE p.thread_id IN (${ids.map(() => "?").join(", ")})
         AND p.account_id <> ?
       ORDER BY a.full_name ASC`,
      ...ids,
      accountId
    );
    const namesByThread = new Map<string, string[]>();
    for (const row of participantRows) {
      const name = String(row.full_name ?? "").trim();
      if (!name) continue;
      const key = String(row.thread_id);
      const list = namesByThread.get(key) ?? [];
      list.push(name);
      namesByThread.set(key, list);
    }
    for (const thread of threads) {
      thread.participant_names = namesByThread.get(String(thread.id)) ?? [];
    }
  }
  return threads;
}

/** KID-2455: per-viewer archive. The participant row is the scope check, so a
 *  caller can only change their own archive state for a thread they belong to. */
export async function setThreadArchived(
  threadId: string,
  accountId: string,
  archived: boolean
): Promise<void> {
  await queryRun(
    "UPDATE message_thread_participant SET archived_at = ? WHERE thread_id = ? AND account_id = ?",
    archived ? new Date().toISOString() : null,
    threadId,
    accountId
  );
}

/** KID-144 / KID-2449: threads a parent may continue. Parent-initiated
 *  threads keep the room rule (every other participant is classroom-assigned
 *  staff); staff/admin-initiated threads are always visible and replyable, so a
 *  conversation the centre opened with the parent cannot trap the reply.
 */
export async function threadsForAccountScoped(
  accountId: string,
  opts?: { archived?: boolean; staffParentMessagingEnabled?: boolean }
): Promise<Row[]> {
  const threads = await threadsForAccount(accountId, opts);
  const staff = await classroomStaffForParent(accountId);
  const allowedIds = new Set(staff.map((s) => String(s.id)));
  const { parentMayUseThread } = await import("./parent-thread-policy");
  const out: Row[] = [];
  for (const th of threads) {
    const participants = await threadParticipantIds(String(th.id));
    if (
      parentMayUseThread({
        viewerId: accountId,
        participantIds: participants,
        creatorRole: th.creator_role,
        allowedStaffIds: allowedIds,
        // KID-2569: the center's staff <-> parent switch also gates the list.
        staffParentMessagingEnabled: opts?.staffParentMessagingEnabled,
      })
    ) {
      out.push(th);
    }
  }
  return out;
}

// KID-56: most recent private/group thread shared by a 1:1 pair, so a plain
// 1:1 reply re-attaches to its private thread instead of orphaning.
export async function latestPairThread(a: string, b: string): Promise<string | null> {
  const row = await queryGet(
    `SELECT thread_id FROM message
     WHERE thread_id IS NOT NULL
       AND ((sender_account_id = ? AND recipient_account_id = ?)
         OR (sender_account_id = ? AND recipient_account_id = ?))
     ORDER BY created_at DESC LIMIT 1`,
    a,
    b,
    b,
    a
  );
  return row?.thread_id ? String(row.thread_id) : null;
}

// ---------- Media ----------
export async function addMedia(data: {
  instituteId: string;
  url: string;
  kind?: string;
  caption?: string;
  childId?: string;
  accountId?: string;
}): Promise<Row> {
  const id = uid();
  await queryRun(
    "INSERT INTO media (id, institute_id, url, kind, caption, child_id, account_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
    id,
    data.instituteId,
    data.url,
    data.kind ?? "image",
    data.caption ?? null,
    data.childId ?? null,
    data.accountId ?? null
  );
  return (await queryGet("SELECT * FROM media WHERE id = ?", id))!;
}

export async function listMedia(instituteId: string, childId?: string): Promise<Row[]> {
  if (childId) {
    return queryAll("SELECT * FROM media WHERE institute_id = ? AND child_id = ? ORDER BY created_at DESC", instituteId, childId);
  }
  return queryAll("SELECT * FROM media WHERE institute_id = ? ORDER BY created_at DESC", instituteId);
}

// ---------- Consents ----------
// KID-2608: a newly sent consent reaches the child's parents in-app and by
// web push (the shared KID-474/KID-480 pipeline). Best-effort: the consent
// row always stands and a missing child (legacy general row) has no audience.
async function emitConsentCreatedNotification(data: {
  instituteId: string;
  consent: Row;
  batchId?: string;
  title: string;
}): Promise<void> {
  const childId = data.consent.child_id ? String(data.consent.child_id) : "";
  if (!childId) return;
  try {
    const parents = await parentAccountIdsForChild(childId);
    if (parents.length === 0) return;
    const child = await queryGet(
      "SELECT first_name, last_name FROM child WHERE id = ?",
      childId
    );
    await emitNotifications({
      instituteId: data.instituteId,
      accountIds: parents,
      activity: "consents",
      kind: "consent",
      payload: {
        consentId: String(data.consent.id),
        batchId: data.batchId ?? String(data.consent.batch_id ?? data.consent.id),
        childId,
        childName: child
          ? `${String(child.first_name ?? "")} ${String(child.last_name ?? "")}`.trim()
          : "",
        title: data.title,
      },
      ref: `consent-created-${String(data.consent.id)}`,
      createdAt: data.consent.created_at ? String(data.consent.created_at) : undefined,
    });
  } catch (err) {
    console.error(
      `KID-2608 consent-created notification failed (consent=${String(data.consent.id)}, child=${childId}):`,
      err
    );
  }
}

export async function createConsent(data: {
  instituteId: string;
  title: string;
  body?: string;
  childId?: string;
}): Promise<Row> {
  const id = uid();
  await queryRun(
    "INSERT INTO consent_request (id, institute_id, title, body, child_id, batch_id) VALUES (?, ?, ?, ?, ?, ?)",
    id,
    data.instituteId,
    data.title,
    data.body ?? "",
    data.childId ?? null,
    id
  );
  const row = (await queryGet("SELECT * FROM consent_request WHERE id = ?", id))!;
  await emitConsentCreatedNotification({
    instituteId: data.instituteId,
    consent: row,
    batchId: id,
    title: data.title,
  });
  return row;
}

// KID-2494: a consent sent to classrooms (or All / general) creates one
// consent_request per child, so every parent answers for their own child and
// the portal can show who responded / is pending per child. One batch_id ties
// the rows of a single send together for the recipient list. The whole batch
// is atomic: a failure halfway cannot leave only part of a classroom notified.
// An empty target list keeps the legacy "All / general" behaviour (one row
// with a null child_id) for a centre that has no children yet.
export async function createConsents(data: {
  instituteId: string;
  title: string;
  body?: string;
  childIds?: string[];
}): Promise<Row[]> {
  const childIds = Array.from(new Set((data.childIds ?? []).filter(Boolean)));
  const targets: (string | null)[] = childIds.length > 0 ? childIds : [null];
  const batchId = uid();
  const rows = await withTransaction(async (tx) => {
    const created: Row[] = [];
    for (const childId of targets) {
      const id = uid();
      await tx.queryRun(
        "INSERT INTO consent_request (id, institute_id, title, body, child_id, batch_id) VALUES (?, ?, ?, ?, ?, ?)",
        id,
        data.instituteId,
        data.title,
        data.body ?? "",
        childId,
        batchId
      );
      created.push((await tx.queryGet("SELECT * FROM consent_request WHERE id = ?", id))!);
    }
    return created;
  });
  // KID-2608: every per-child consent notifies that child's parents (in-app
  // and push). Best-effort after the atomic batch write.
  for (const row of rows) {
    await emitConsentCreatedNotification({
      instituteId: data.instituteId,
      consent: row,
      batchId,
      title: data.title,
    });
  }
  return rows;
}

// KID-2494: record WHO answered and WHEN. The recipient list needs both, and
// a re-answer (a parent changing a decision) overwrites the snapshot.
export async function respondConsent(
  id: string,
  status: "approved" | "denied",
  accountId?: string
): Promise<void> {
  await queryRun(
    "UPDATE consent_request SET status = ?, responded_at = ?, responded_by_account_id = ? WHERE id = ?",
    status,
    new Date().toISOString(),
    accountId ?? null,
    id
  );
}

// KID-2534 (F-01): the responder-scoped write. The raw consent id alone is
// never authorization: the row must still belong to the request tenant AND to
// the child the caller was authorized for. Returns false when nothing matched,
// so the action can refuse a row that changed between the check and the write.
export async function respondConsentForAccount(
  id: string,
  status: "approved" | "denied",
  accountId: string,
  instituteId: string,
  childId: string
): Promise<boolean> {
  const result = await queryRun(
    `UPDATE consent_request SET status = ?, responded_at = ?, responded_by_account_id = ?
     WHERE id = ? AND institute_id = ? AND child_id = ?`,
    status,
    new Date().toISOString(),
    accountId,
    id,
    instituteId,
    childId
  );
  return result.rowCount > 0;
}

// KID-2494: one row per send for the portal list. Legacy rows have batch_id
// backfilled to their own id, so they still resolve. Counts let the page show
// answered/pending at a glance before the user opens the recipient list.
// Room names are resolved separately (listConsentBatchRooms) because the
// production database is Postgres, which has no GROUP_CONCAT.
export async function listConsentBatches(instituteId: string): Promise<Row[]> {
  const [batches, creators] = await Promise.all([
    queryAll(CONSENT_BATCHES_SQL, instituteId),
    queryAll(CONSENT_BATCH_CREATORS_SQL, instituteId),
  ]);
  return attachConsentBatchCreators(batches, creators);
}

// KID-2494: the classroom names of each send, in one portable query.
export async function listConsentBatchRooms(instituteId: string): Promise<Row[]> {
  return queryAll(CONSENT_BATCH_ROOMS_SQL, instituteId);
}

export async function getConsentBatch(instituteId: string, batchId: string): Promise<Row | undefined> {
  return queryGet(
    `SELECT COALESCE(cr.batch_id, cr.id) AS batch_id,
       MIN(cr.title) AS title,
       MIN(cr.body) AS body,
       MIN(cr.created_at) AS created_at,
       COUNT(*) AS total,
       SUM(CASE WHEN cr.status = 'pending' THEN 1 ELSE 0 END) AS pending,
       SUM(CASE WHEN cr.status = 'approved' THEN 1 ELSE 0 END) AS approved,
       SUM(CASE WHEN cr.status = 'denied' THEN 1 ELSE 0 END) AS denied,
       SUM(CASE WHEN cr.child_id IS NULL THEN 1 ELSE 0 END) AS general_count
     FROM consent_request cr
     WHERE cr.institute_id = ? AND COALESCE(cr.batch_id, cr.id) = ?
     GROUP BY COALESCE(cr.batch_id, cr.id)`,
    instituteId,
    batchId
  );
}

// KID-2494: the full recipient list for one send, grouped by room in the page.
// parent_names is attached from a second portable query; responded_by_name is
// the account that actually answered. A general (childless) legacy row appears
// with NULL child columns, which the page renders as "All / general".
export async function listConsentRecipients(instituteId: string, batchId: string): Promise<Row[]> {
  const recipients = await queryAll(
    `SELECT cr.id, cr.status, cr.responded_at, cr.child_id,
       c.first_name, c.last_name, c.room_id, r.name AS room_name,
       (SELECT a.full_name FROM account a WHERE a.id = cr.responded_by_account_id) AS responded_by_name
     FROM consent_request cr
     LEFT JOIN child c ON c.id = cr.child_id
     LEFT JOIN room r ON r.id = c.room_id
     WHERE cr.institute_id = ? AND COALESCE(cr.batch_id, cr.id) = ?
     ORDER BY CASE WHEN r.name IS NULL THEN 1 ELSE 0 END, r.name, c.first_name, c.last_name`,
    instituteId,
    batchId
  );
  const parents = await queryAll(
    `SELECT DISTINCT cr.child_id, a.full_name
     FROM consent_request cr
     JOIN family_member fm ON fm.child_id = cr.child_id AND fm.role = 'parent'
     JOIN account a ON a.id = fm.account_id
     WHERE cr.institute_id = ? AND COALESCE(cr.batch_id, cr.id) = ?
     ORDER BY a.full_name`,
    instituteId,
    batchId
  );
  const parentNames = new Map<string, string[]>();
  for (const row of parents) {
    const childId = String(row.child_id);
    const names = parentNames.get(childId) ?? [];
    names.push(String(row.full_name));
    parentNames.set(childId, names);
  }
  return recipients.map((row) => ({
    ...row,
    parent_names: row.child_id ? (parentNames.get(String(row.child_id)) ?? []).join(", ") || null : null,
  }));
}

export async function listConsents(instituteId: string): Promise<Row[]> {
  // KID-477: consent_request has no creator column; the name comes from the
  // audit_event snapshot (one correlated subquery, tenant-scoped join free).
  // KID-2494: classroom targeting expands into per-child rows, so the list
  // carries the child's name; a general request has no child.
  return queryAll(
    `SELECT cr.*, c.first_name AS child_first_name, c.last_name AS child_last_name,
       (SELECT ae.actor_name FROM audit_event ae
        WHERE ae.entity_type = 'consent_request' AND ae.entity_id = cr.id AND ae.action = 'create'
        ORDER BY ae.created_at DESC LIMIT 1) AS created_by_name
     FROM consent_request cr
     LEFT JOIN child c ON c.id = cr.child_id
     WHERE cr.institute_id = ? ORDER BY cr.created_at DESC, c.first_name, c.last_name`,
    instituteId
  );
}

// ---------- Incidents ----------
export async function createIncident(data: {
  instituteId: string;
  childId: string;
  accountId: string;
  type?: string;
  description: string;
}): Promise<Row> {
  const id = uid();
  await queryRun(
    "INSERT INTO incident_report (id, institute_id, child_id, account_id, type, description) VALUES (?, ?, ?, ?, ?, ?)",
    id,
    data.instituteId,
    data.childId,
    data.accountId,
    data.type ?? "incident",
    data.description
  );
  return (await queryGet("SELECT * FROM incident_report WHERE id = ?", id))!;
}

export async function acknowledgeIncident(id: string): Promise<void> {
  await queryRun("UPDATE incident_report SET acknowledged = 1 WHERE id = ?", id);
}

// KID-2534 (F-02): acknowledge only an incident that still belongs to the
// request tenant AND to the authorized child. Returns false when no owned row
// matched so the caller can refuse instead of acknowledging nothing.
export async function acknowledgeIncidentForAccount(
  id: string,
  instituteId: string,
  childId: string
): Promise<boolean> {
  const result = await queryRun(
    "UPDATE incident_report SET acknowledged = 1 WHERE id = ? AND institute_id = ? AND child_id = ?",
    id,
    instituteId,
    childId
  );
  return result.rowCount > 0;
}

export async function listIncidents(instituteId: string): Promise<Row[]> {
  return queryAll(
    `SELECT ir.*, c.first_name, c.last_name, a.full_name AS reported_by
     FROM incident_report ir
     JOIN child c ON c.id = ir.child_id
     JOIN account a ON a.id = ir.account_id
     WHERE ir.institute_id = ?
     ORDER BY ir.created_at DESC`,
    instituteId
  );
}

export async function incidentsForChild(childId: string): Promise<Row[]> {
  return queryAll(
    `SELECT ir.*, c.first_name, c.last_name FROM incident_report ir
     JOIN child c ON c.id = ir.child_id
     WHERE ir.child_id = ? ORDER BY ir.created_at DESC`,
    childId
  );
}

// ---------- Marketing / contact (M6) ----------
export async function createContactRequest(data: {
  name: string;
  email: string;
  phone?: string;
  role?: string;
  interest?: string;
  message?: string;
}): Promise<Row> {
  const id = uid();
  await queryRun(
    `INSERT INTO contact_request (id, name, email, phone, role, interest, message)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id,
    data.name,
    data.email.toLowerCase(),
    data.phone ?? null,
    data.role ?? "parent",
    data.interest ?? "demo",
    data.message ?? null
  );
  return (await queryGet("SELECT * FROM contact_request WHERE id = ?", id))!;
}

// Owner-facing inbox for marketing-site submissions (demo bookings / questions).
export async function listContactRequests(limit = 100): Promise<Row[]> {
  return queryAll("SELECT * FROM contact_request ORDER BY created_at DESC LIMIT ?", limit);
}

// KID-238: record the platform-inbox notification attempt on the request row
// (same pattern as recordInviteEmailAttempt for invites). Never throws: the
// notification is best-effort and must never break the contact flow, and
// missing columns (pre-migration databases) are tolerated.
export async function recordContactMailAttempt(
  requestId: string,
  args: { ok: boolean; error?: string }
): Promise<void> {
  try {
    if (args.ok) {
      await queryRun(
        "UPDATE contact_request SET email_sent_at = ?, email_error = NULL WHERE id = ?",
        new Date().toISOString(),
        requestId
      );
    } else {
      await queryRun(
        "UPDATE contact_request SET email_error = ? WHERE id = ?",
        String(args.error ?? "unknown error").slice(0, 500),
        requestId
      );
    }
  } catch (err) {
    console.error(`KID-238 contact ${requestId}: could not record mail attempt:`, err);
  }
}

// ---------- T5 / M5 extra kept areas ----------
// All tables are guaranteed by ensureSchema (0003 migration on Postgres, the
// sqlite-schema.ts mirror locally), so the fn() pattern stays simple.

// ---- Events & Video ----
export async function createEvent(data: {
  instituteId: string;
  title: string;
  eventDate: string;
  startTime?: string;
  endTime?: string;
  location?: string;
  description?: string;
  classroomId?: string | null;
  accountId?: string;
}): Promise<Row> {
  const id = uid();
  await queryRun(
    `INSERT INTO event (id, institute_id, title, event_date, start_time, end_time, location, description, classroom_id, created_by_account_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    data.instituteId,
    data.title,
    data.eventDate,
    data.startTime ?? null,
    data.endTime ?? null,
    data.location ?? null,
    data.description ?? "",
    data.classroomId ?? null,
    data.accountId ?? null
  );
  const row = (await queryGet("SELECT * FROM event WHERE id = ?", id))!;
  // KID-2608: a newly created activity (event) notifies its audience — the
  // classroom's parents, or every parent in the daycare for a center-wide
  // activity — in-app and by web push through the shared pipeline.
  try {
    const parents = await parentAccountIdsForAudience(
      data.instituteId,
      data.classroomId ?? null
    );
    if (parents.length > 0) {
      await emitNotifications({
        instituteId: data.instituteId,
        accountIds: parents,
        activity: "activities",
        kind: "event",
        payload: {
          eventId: id,
          classroomId: data.classroomId ?? null,
          title: data.title,
          eventDate: data.eventDate,
          startTime: data.startTime ?? "",
          location: data.location ?? "",
          description: String(data.description ?? "").slice(0, 160),
        },
        ref: `event-created-${id}`,
        createdAt: row.created_at ? String(row.created_at) : undefined,
      });
    }
  } catch (err) {
    console.error(`KID-2608 activity-created notification failed (event=${id}):`, err);
  }
  return row;
}

/** KID-2480: one event with its classroom name for the edit form. */
export async function getEvent(eventId: string): Promise<Row | undefined> {
  return queryGet(
    `SELECT e.*, r.name AS classroom_name FROM event e
     LEFT JOIN room r ON r.id = e.classroom_id
     WHERE e.id = ?`,
    eventId
  );
}

/** KID-2480: edit an event, including moving it between classrooms or back to
 *  center-wide (`classroomId: null`). Only the supplied fields are touched. */
export async function updateEvent(
  eventId: string,
  data: {
    title?: string;
    eventDate?: string;
    startTime?: string | null;
    endTime?: string | null;
    location?: string | null;
    description?: string | null;
    classroomId?: string | null;
  }
): Promise<void> {
  const fields: string[] = [];
  const values: unknown[] = [];
  if (data.title !== undefined) { fields.push("title = ?"); values.push(data.title); }
  if (data.eventDate !== undefined) { fields.push("event_date = ?"); values.push(data.eventDate); }
  if (data.startTime !== undefined) { fields.push("start_time = ?"); values.push(data.startTime); }
  if (data.endTime !== undefined) { fields.push("end_time = ?"); values.push(data.endTime); }
  if (data.location !== undefined) { fields.push("location = ?"); values.push(data.location); }
  if (data.description !== undefined) { fields.push("description = ?"); values.push(data.description); }
  if (data.classroomId !== undefined) { fields.push("classroom_id = ?"); values.push(data.classroomId); }
  if (fields.length === 0) return;
  values.push(eventId);
  await queryRun(`UPDATE event SET ${fields.join(", ")} WHERE id = ?`, ...values);
}

/**
 * KID-2480: rooms whose targeted events an account may see.
 *
 * `null` = unrestricted (owner/admin). Otherwise the account's audience:
 * teachers/caregivers get their `staff_room` assignments, parents/family get
 * the rooms of their own children. An empty list is the fail-closed case and
 * means "center-wide events only" — never another classroom's event.
 */
export async function eventAudienceRoomIds(
  instituteId: string,
  accountId: string,
  role: string
): Promise<string[] | null> {
  const { isAdminRole } = await import("./role");
  if (isAdminRole(role)) return null;
  if (role === "staff") {
    return (await scopedRoomIds(instituteId, accountId)) ?? [];
  }
  const rooms = await queryAll(
    `SELECT DISTINCT c.room_id AS room_id FROM family_member fm
     JOIN child c ON c.id = fm.child_id
     WHERE fm.account_id = ? AND c.institute_id = ? AND c.room_id IS NOT NULL
     ORDER BY c.room_id`,
    accountId,
    instituteId
  );
  return rooms.map((r) => String(r.room_id));
}

/** KID-2480: only owner/admin may post a whole-center event. */
export function canTargetWholeCenter(role: string): boolean {
  return role === "owner" || role === "admin";
}

/** KID-2480: is this classroom target allowed for the account's scope?
 *  Owners/admins may pick any room; teachers/caregivers only their own and
 *  never the whole center. */
export function canTargetClassroom(
  role: string,
  allowedRoomIds: string[] | null,
  classroomId: string | null
): boolean {
  if (canTargetWholeCenter(role)) return true;
  if (!classroomId) return false;
  return (allowedRoomIds ?? []).includes(classroomId);
}

/** KID-2480/KID-2619: owners/admins may edit anything, including center-wide
 *  events; teachers/caregivers may edit events already targeted at one of
 *  their rooms, and the staff account that posted an activity may always edit
 *  its own activity afterwards. */
export function eventEditableBy(
  role: string,
  allowedRoomIds: string[] | null,
  eventClassroomId: string | null,
  opts: {
    eventCreatedByAccountId?: string | null;
    viewerAccountId?: string | null;
  } = {}
): boolean {
  if (canTargetWholeCenter(role)) return true;
  if (
    opts.eventCreatedByAccountId &&
    opts.viewerAccountId &&
    String(opts.eventCreatedByAccountId) === String(opts.viewerAccountId)
  ) {
    return true;
  }
  if (!eventClassroomId) return false;
  return (allowedRoomIds ?? []).includes(eventClassroomId);
}

/**
 * KID-2480: event listing with the audience rules.
 *
 * Passing `viewerAccountId` + `viewerRole` scopes the result to what that
 * account may see: center-wide events plus targeted events for the rooms in
 * `eventAudienceRoomIds`. Admins/owners see everything. Omitting the viewer
 * is the legacy unfiltered listing (internal callers only).
 */
export async function listEvents(
  instituteId: string,
  upcoming = false,
  opts: { viewerAccountId?: string; viewerRole?: string } = {}
): Promise<Row[]> {
  const today = new Date().toISOString().slice(0, 10);
  const conditions = ["e.institute_id = ?"];
  const args: unknown[] = [instituteId];
  if (upcoming) {
    conditions.push("e.event_date >= ?");
    args.push(today);
  }
  if (opts.viewerAccountId && opts.viewerRole) {
    const roomIds = await eventAudienceRoomIds(instituteId, opts.viewerAccountId, opts.viewerRole);
    if (roomIds !== null) {
      if (roomIds.length === 0) {
        conditions.push("e.classroom_id IS NULL");
      } else {
        conditions.push(
          `(e.classroom_id IS NULL OR e.classroom_id IN (${roomIds.map(() => "?").join(", ")}))`
        );
        args.push(...roomIds);
      }
    }
  }
  return queryAll(
    `SELECT e.*, a.full_name AS created_by_name, r.name AS classroom_name,
            (SELECT COUNT(*) FROM media_event me JOIN media m ON m.id = me.media_id WHERE me.event_id = e.id) AS media_count
     FROM event e
     LEFT JOIN account a ON a.id = e.created_by_account_id
     LEFT JOIN room r ON r.id = e.classroom_id
     WHERE ${conditions.join(" AND ")}
     ORDER BY e.event_date ASC, e.start_time ASC`,
    ...args
  );
}

export async function eventMedia(eventId: string): Promise<Row[]> {
  return queryAll(
    `SELECT m.* FROM media m JOIN media_event me ON me.media_id = m.id
     WHERE me.event_id = ? ORDER BY m.created_at ASC`,
    eventId
  );
}

export async function addEventMedia(data: {
  eventId: string;
  instituteId: string;
  url: string;
  kind?: string;
  caption?: string;
  accountId?: string;
}): Promise<Row> {
  const media = await addMedia({
    instituteId: data.instituteId,
    url: data.url,
    kind: data.kind ?? "image",
    caption: data.caption ?? undefined,
    accountId: data.accountId,
  });
  await queryRun("INSERT INTO media_event (event_id, media_id) VALUES (?, ?) ON CONFLICT DO NOTHING", data.eventId, media.id);
  return media;
}

export async function listVideos(instituteId: string): Promise<Row[]> {
  return queryAll(
    `SELECT m.*, c.first_name, c.last_name FROM media m
     LEFT JOIN child c ON c.id = m.child_id
     WHERE m.institute_id = ? AND m.kind = 'video' ORDER BY m.created_at DESC`,
    instituteId
  );
}

// ---- Forms / Lists / Surveys ----
export async function createForm(data: {
  instituteId: string;
  kind?: string;
  title: string;
  description?: string;
  fieldsJson?: string;
  accountId?: string;
  // KID-2485: surveys carry the resolved audience. Forms and lists leave it
  // undefined so their rows stay center-wide (NULL channel = legacy default).
  audience?: { channel: string; roomIds: string[]; childIds: string[] };
}): Promise<Row> {
  const id = uid();
  await queryRun(
    `INSERT INTO form_template
       (id, institute_id, kind, title, description, fields_json, created_by_account_id,
        audience_channel, audience_room_ids, audience_child_ids)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    data.instituteId,
    data.kind ?? "form",
    data.title,
    data.description ?? "",
    data.fieldsJson ?? "[]",
    data.accountId ?? null,
    data.audience?.channel ?? null,
    data.audience ? JSON.stringify(data.audience.roomIds) : null,
    data.audience ? JSON.stringify(data.audience.childIds) : null
  );
  return (await queryGet("SELECT * FROM form_template WHERE id = ?", id))!;
}

// KID-2485: the child ids linked to a family account (used by the parent
// survey list to show only surveys whose audience includes one of the
// family's children).
export async function childIdsForAccount(accountId: string): Promise<string[]> {
  const rows = await queryAll("SELECT child_id FROM family_member WHERE account_id = ?", accountId);
  return rows.map((r) => String(r.child_id));
}

export async function listForms(instituteId: string, kind?: string): Promise<Row[]> {
  const args: unknown[] = [instituteId];
  if (kind) args.push(kind);
  return queryAll(
    `SELECT f.*, a.full_name AS created_by_name,
            (SELECT COUNT(*) FROM form_response fr WHERE fr.form_id = f.id) AS response_count
     FROM form_template f
     LEFT JOIN account a ON a.id = f.created_by_account_id
     WHERE f.institute_id = ? ${kind ? "AND f.kind = ?" : ""}
     ORDER BY f.created_at DESC`,
    ...args
  );
}

export async function getForm(formId: string): Promise<Row | undefined> {
  return queryGet("SELECT * FROM form_template WHERE id = ?", formId);
}

// KID-2587: raised when the per-respondent unique index rejects a second
// submission (concurrent submits racing past the pre-check in the action).
export class DuplicateFormResponseError extends Error {
  constructor() {
    super("Form response already exists for this respondent");
    this.name = "DuplicateFormResponseError";
  }
}

// KID-2587: finds an existing response for a logged-in account and/or a
// public respondent key. The account branch also catches legacy duplicate
// rows written before respondent_key existed (their key is NULL).
export async function findFormResponseForRespondent(
  formId: string,
  opts: { accountId?: string | null; respondentKey?: string | null }
): Promise<Row | undefined> {
  const clauses: string[] = [];
  const args: unknown[] = [formId];
  if (opts.accountId) {
    clauses.push("account_id = ?");
    args.push(opts.accountId);
  }
  if (opts.respondentKey) {
    clauses.push("respondent_key = ?");
    args.push(opts.respondentKey);
  }
  if (clauses.length === 0) return undefined;
  return queryGet(
    `SELECT * FROM form_response WHERE form_id = ? AND (${clauses.join(" OR ")}) LIMIT 1`,
    ...args
  );
}

export async function saveFormResponse(data: {
  formId: string;
  accountId?: string;
  childId?: string;
  answersJson: string;
  respondentKey?: string;
}): Promise<Row> {
  const id = uid();
  const respondentKey = data.respondentKey ?? (data.accountId ? `account:${data.accountId}` : null);
  try {
    await queryRun(
      `INSERT INTO form_response (id, form_id, account_id, child_id, answers_json, respondent_key) VALUES (?, ?, ?, ?, ?, ?)`,
      id,
      data.formId,
      data.accountId ?? null,
      data.childId ?? null,
      data.answersJson,
      respondentKey
    );
  } catch (err) {
    if (isUniqueViolation(err)) throw new DuplicateFormResponseError();
    throw err;
  }
  return (await queryGet("SELECT * FROM form_response WHERE id = ?", id))!;
}

export async function formResponses(formId: string): Promise<Row[]> {
  return queryAll(
    `SELECT fr.*, a.full_name AS respondent_name, c.first_name, c.last_name
     FROM form_response fr
     LEFT JOIN account a ON a.id = fr.account_id
     LEFT JOIN child c ON c.id = fr.child_id
     WHERE fr.form_id = ? ORDER BY fr.created_at DESC`,
    formId
  );
}

// KID-86 #10: every form submission across all smart forms for the center's
// Inquiries tab — each row carries the source form title and kind so the row
// can show which form it was submitted from, and the UI can filter by form.
export async function formResponsesForInstitute(instituteId: string): Promise<Row[]> {
  return queryAll(
    `SELECT fr.*, f.title AS form_title, f.kind AS form_kind,
            a.full_name AS respondent_name, c.first_name, c.last_name
     FROM form_response fr
     JOIN form_template f ON f.id = fr.form_id
     LEFT JOIN account a ON a.id = fr.account_id
     LEFT JOIN child c ON c.id = fr.child_id
     WHERE f.institute_id = ?
     ORDER BY fr.created_at DESC`,
    instituteId
  );
}

export async function responsesByAccount(accountId: string): Promise<Row[]> {
  return queryAll(
    `SELECT fr.*, f.title AS form_title, f.kind FROM form_response fr
     JOIN form_template f ON f.id = fr.form_id
     WHERE fr.account_id = ? ORDER BY fr.created_at DESC`,
    accountId
  );
}

// ---- Tags ----
export async function createTag(instituteId: string, name: string, color?: string): Promise<Row> {
  const id = uid();
  await queryRun("INSERT INTO tag (id, institute_id, name, color) VALUES (?, ?, ?, ?)", id, instituteId, name, color ?? "#3B82F6");
  return (await queryGet("SELECT * FROM tag WHERE id = ?", id))!;
}

export async function listTags(instituteId: string): Promise<Row[]> {
  return queryAll(
    `SELECT t.*, (SELECT COUNT(*) FROM child_tag ct WHERE ct.tag_id = t.id) AS child_count
     FROM tag t WHERE t.institute_id = ? ORDER BY t.name`,
    instituteId
  );
}

export async function tagsForChild(childId: string): Promise<Row[]> {
  return queryAll(
    `SELECT t.* FROM tag t JOIN child_tag ct ON ct.tag_id = t.id
     WHERE ct.child_id = ? ORDER BY t.name`,
    childId
  );
}

export async function setChildTags(childId: string, tagIds: string[]): Promise<void> {
  await queryRun("DELETE FROM child_tag WHERE child_id = ?", childId);
  for (const tagId of tagIds) {
    await queryRun("INSERT INTO child_tag (tag_id, child_id) VALUES (?, ?) ON CONFLICT DO NOTHING", tagId, childId);
  }
}

// ---- Parent Drive ----
export async function addDriveFile(data: {
  instituteId: string;
  filename: string;
  url: string;
  kind?: string;
  sizeBytes?: number;
  description?: string;
  childId?: string;
  accountId?: string;
}): Promise<Row> {
  const id = uid();
  await queryRun(
    `INSERT INTO drive_file (id, institute_id, filename, url, kind, size_bytes, description, child_id, uploaded_by_account_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    data.instituteId,
    data.filename,
    data.url,
    data.kind ?? "file",
    data.sizeBytes ?? null,
    data.description ?? "",
    data.childId ?? null,
    data.accountId ?? null
  );
  return (await queryGet("SELECT * FROM drive_file WHERE id = ?", id))!;
}

// KID-103: scoped staff accounts cannot see files shared with children outside
// their assigned classrooms. Center-wide files (no child_id) remain visible.
export async function listDriveFiles(instituteId: string, accountId?: string): Promise<Row[]> {
  const allowedRoomIds = accountId ? await scopedRoomIds(instituteId, accountId) : null;
  const scopeFilter =
    allowedRoomIds === null
      ? ""
      : allowedRoomIds.length === 0
        ? "AND d.child_id IS NULL"
        : `AND (d.child_id IS NULL OR EXISTS (SELECT 1 FROM child c2 WHERE c2.id = d.child_id AND c2.room_id IN (${allowedRoomIds.map(() => "?").join(", ")})))`;
  const args: unknown[] = [instituteId];
  if (allowedRoomIds?.length) args.push(...allowedRoomIds);
  return queryAll(
    `SELECT d.*, c.first_name, c.last_name, a.full_name AS uploaded_by
     FROM drive_file d
     LEFT JOIN child c ON c.id = d.child_id
     LEFT JOIN account a ON a.id = d.uploaded_by_account_id
     WHERE d.institute_id = ? ${scopeFilter}
     ORDER BY d.created_at DESC`,
    ...args
  );
}

export async function driveFilesFor(instituteId: string, childId?: string): Promise<Row[]> {
  if (childId) {
    return queryAll(
      `SELECT d.*, c.first_name, c.last_name FROM drive_file d
       LEFT JOIN child c ON c.id = d.child_id
       WHERE d.institute_id = ? AND (d.child_id IS NULL OR d.child_id = ?)
       ORDER BY d.created_at DESC`,
      instituteId,
      childId
    );
  }
  return queryAll(
    `SELECT d.* FROM drive_file d WHERE d.institute_id = ? ORDER BY d.created_at DESC`,
    instituteId
  );
}

// ---- Learning & observations ----
export async function createObservation(data: {
  instituteId: string;
  childId: string;
  accountId?: string;
  kind?: string;
  title?: string;
  body: string;
  ageGroup?: string;
  learningPointId?: string;
  milestoneId?: string;
  curriculumGoalIds?: string[];
  recordedAt?: string;
  attachments?: ObservationAttachment[];
}): Promise<Row> {
  const id = uid();
  await queryRun(
    `INSERT INTO learning_observation (id, institute_id, child_id, account_id, kind, title, body, age_group, learning_point_id, milestone_id, curriculum_goal_ids, recorded_at, attachments)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    data.instituteId,
    data.childId,
    data.accountId ?? null,
    data.kind ?? "observation",
    data.title ?? null,
    data.body,
    data.ageGroup ?? null,
    data.learningPointId ?? null,
    data.milestoneId ?? null,
    (data.curriculumGoalIds?.length ?? 0) > 0 ? data.curriculumGoalIds!.join(",") : null,
    data.recordedAt ?? null,
    serializeObservationAttachments(data.attachments)
  );
  const row = (await queryGet("SELECT * FROM learning_observation WHERE id = ?", id))!;
  // KID-2608: a new observation reaches the child's parents in-app and by
  // web push through the shared KID-474/KID-480 pipeline.
  try {
    const parents = await parentAccountIdsForChild(data.childId);
    if (parents.length > 0) {
      const child = await queryGet(
        "SELECT first_name, last_name FROM child WHERE id = ?",
        data.childId
      );
      await emitNotifications({
        instituteId: data.instituteId,
        accountIds: parents,
        activity: "observations",
        kind: "observation",
        payload: {
          observationId: id,
          childId: data.childId,
          childName: child
            ? `${String(child.first_name ?? "")} ${String(child.last_name ?? "")}`.trim()
            : "",
          kind: data.kind ?? "observation",
          title: data.title ?? "",
          body: String(data.body ?? "").slice(0, 160),
          attachmentCount: data.attachments?.length ?? 0,
        },
        ref: `observation-created-${id}`,
        createdAt: row.created_at ? String(row.created_at) : undefined,
      });
    }
  } catch (err) {
    console.error(`KID-2608 observation-created notification failed (observation=${id}):`, err);
  }
  return row;
}

const OBSERVATION_SELECT = `
  SELECT o.*, c.first_name, c.last_name, a.full_name AS recorded_by,
         lp.name AS learning_point_name, lp.area_id, ar.name AS area_name,
         m.name AS milestone_name, m.description AS milestone_description
  FROM learning_observation o
  JOIN child c ON c.id = o.child_id
  LEFT JOIN account a ON a.id = o.account_id
  LEFT JOIN curriculum_learning_point lp ON lp.id = o.learning_point_id
  LEFT JOIN curriculum_area ar ON ar.id = lp.area_id
  LEFT JOIN curriculum_milestone m ON m.id = o.milestone_id
`;

export async function observationsForChild(childId: string): Promise<Row[]> {
  try {
    return await queryAll(
      `${OBSERVATION_SELECT}
     WHERE o.child_id = ? ORDER BY o.recorded_at DESC, o.created_at DESC`,
      childId
    );
  } catch {
    // Fallback when curriculum tables/columns are missing (pre-KID-43 DB):
    // return plain observations without curriculum names. (#6 hardening)
    return queryAll(
      `SELECT o.*, c.first_name, c.last_name, NULL AS recorded_by,
              NULL AS learning_point_name, NULL AS area_id, NULL AS area_name,
              NULL AS milestone_name, NULL AS milestone_description
       FROM learning_observation o
       JOIN child c ON c.id = o.child_id
       WHERE o.child_id = ? ORDER BY o.created_at DESC`,
      childId
    );
  }
}

// KID-103: scoped staff accounts only see observations for children in their
// assigned classrooms.
export async function listObservations(instituteId: string, accountId?: string): Promise<Row[]> {
  const allowedRoomIds = accountId ? await scopedRoomIds(instituteId, accountId) : null;
  if (allowedRoomIds !== null && allowedRoomIds.length === 0) return [];
  const roomFilter =
    allowedRoomIds === null
      ? ""
      : `AND c.room_id IN (${allowedRoomIds.map(() => "?").join(", ")})`;
  const args: unknown[] = [instituteId];
  if (allowedRoomIds?.length) args.push(...allowedRoomIds);
  try {
    return await queryAll(
      `${OBSERVATION_SELECT}
     WHERE o.institute_id = ? ${roomFilter} ORDER BY o.recorded_at DESC, o.created_at DESC`,
      ...args
    );
  } catch {
    const fallbackArgs: unknown[] = [instituteId];
    if (allowedRoomIds?.length) fallbackArgs.push(...allowedRoomIds);
    return queryAll(
      `SELECT o.*, c.first_name, c.last_name, NULL AS recorded_by,
              NULL AS learning_point_name, NULL AS area_id, NULL AS area_name,
              NULL AS milestone_name, NULL AS milestone_description
       FROM learning_observation o
       JOIN child c ON c.id = o.child_id
       WHERE o.institute_id = ? ${roomFilter} ORDER BY o.created_at DESC`,
      ...fallbackArgs
    );
  }
}

// ---- Support ----
export async function createSupportTicket(data: {
  instituteId: string;
  accountId?: string;
  subject: string;
  body: string;
}): Promise<Row> {
  const id = uid();
  await queryRun(
    `INSERT INTO support_ticket (id, institute_id, account_id, subject, body) VALUES (?, ?, ?, ?, ?)`,
    id,
    data.instituteId,
    data.accountId ?? null,
    data.subject,
    data.body
  );
  return (await queryGet("SELECT * FROM support_ticket WHERE id = ?", id))!;
}

export async function listSupportTickets(instituteId: string): Promise<Row[]> {
  return queryAll(
    `SELECT t.*, a.full_name AS author_name FROM support_ticket t
     LEFT JOIN account a ON a.id = t.account_id
     WHERE t.institute_id = ? ORDER BY t.created_at DESC`,
    instituteId
  );
}

export async function ticketsForAccount(accountId: string): Promise<Row[]> {
  return queryAll(
    `SELECT t.*, i.name AS institute_name FROM support_ticket t
     LEFT JOIN institute i ON i.id = t.institute_id
     WHERE t.account_id = ? ORDER BY t.created_at DESC`,
    accountId
  );
}

export async function setTicketStatus(ticketId: string, status: string): Promise<void> {
  await queryRun("UPDATE support_ticket SET status = ? WHERE id = ?", status, ticketId);
}

// ---- Live chat / messaging helpers ----
export async function conversationsForAccount(accountId: string): Promise<Row[]> {
  return queryAll(
    `SELECT DISTINCT other.id AS other_account_id, other.full_name AS other_name, other.role AS other_role,
            (SELECT body FROM message WHERE (sender_account_id = ? AND recipient_account_id = other.id)
              OR (sender_account_id = other.id AND recipient_account_id = ?)
             ORDER BY message.created_at DESC LIMIT 1) AS last_message,
            (SELECT created_at FROM message WHERE (sender_account_id = ? AND recipient_account_id = other.id)
              OR (sender_account_id = other.id AND recipient_account_id = ?)
             ORDER BY message.created_at DESC LIMIT 1) AS last_at,
            (SELECT COUNT(*) FROM message WHERE sender_account_id = other.id AND recipient_account_id = ? AND read = 0) AS unread_count
     FROM account other
     WHERE other.id != ? AND EXISTS (
       SELECT 1 FROM message m
       WHERE (m.sender_account_id = ? AND m.recipient_account_id = other.id)
          OR (m.sender_account_id = other.id AND m.recipient_account_id = ?))
     ORDER BY last_at DESC`,
    accountId,
    accountId,
    accountId,
    accountId,
    accountId,
    accountId,
    accountId,
    accountId
  );
}

// ---- Live chat / messaging helpers ----
// KID-169: `centerContactAccount(instituteId)` is deleted. It accepted an
// instituteId and never used it, so it returned the globally oldest owner/admin
// account in the deployment — a cross-tenant name disclosure to any parent — and
// with no room predicate it offered accounts `sendParentMessageAction` refuses.
// Parent recipients come from `classroomStaffForParent` via
// `lib/parent-messaging.ts`, which page and action share.

/** KID-144: staff accounts linked to the rooms where this parent's children
 *  are enrolled. Parents may message only these staff members, not every
 *  admin in the center.
 */
export async function classroomStaffForParent(accountId: string): Promise<Row[]> {
  return queryAll(
    `SELECT DISTINCT a.id, a.email, a.full_name, s.role AS staff_role
     FROM account a
     JOIN staff s ON s.id = a.staff_id
     JOIN staff_room sr ON sr.staff_id = s.id
     JOIN child c ON c.room_id = sr.room_id
     JOIN family_member fm ON fm.child_id = c.id
     WHERE fm.account_id = ? AND a.role IN ('staff','admin','owner')
     ORDER BY a.full_name`,
    accountId
  );
}

export async function parentAccounts(instituteId: string): Promise<Row[]> {
  return queryAll(
    `SELECT DISTINCT a.id, a.email, a.full_name
     FROM account a
     JOIN family_member fm ON fm.account_id = a.id
     JOIN child c ON c.id = fm.child_id
     WHERE c.institute_id = ? AND a.role = 'parent'
     ORDER BY a.full_name`,
    instituteId
  );
}

// ---- Report Center analytics ----
// KID-103: scoped staff accounts see counts limited to their assigned
// classrooms. Owners/admins see the full center.
export async function reportCenterStats(instituteId: string, accountId?: string): Promise<Row> {
  const children = await listChildren(instituteId, accountId ? { accountId } : {});
  const active = children.length;
  const allowedRoomIds = accountId ? await scopedRoomIds(instituteId, accountId) : null;
  const roomFilter =
    allowedRoomIds === null
      ? ""
      : allowedRoomIds.length === 0
        ? "AND 1=0"
        : `AND c.room_id IN (${allowedRoomIds.map(() => "?").join(", ")})`;
  const roomArgs = allowedRoomIds?.length ? [...allowedRoomIds] : [];

  const reports = await queryGet(
    `SELECT COUNT(*) c FROM daily_report dr JOIN child c ON c.id = dr.child_id WHERE c.institute_id = ? ${roomFilter}`,
    instituteId,
    ...roomArgs
  );
  const checkIns = await queryGet(
    `SELECT COUNT(*) c FROM check_in ci JOIN child c ON c.id = ci.child_id WHERE c.institute_id = ? AND ci.type = 'in' ${roomFilter}`,
    instituteId,
    ...roomArgs
  );
  const incidents = await queryGet(
    `SELECT COUNT(*) c FROM incident_report ir JOIN child c ON c.id = ir.child_id WHERE c.institute_id = ? ${roomFilter}`,
    instituteId,
    ...roomArgs
  );
  const observations = await queryGet(
    `SELECT COUNT(*) c FROM learning_observation o JOIN child c ON c.id = o.child_id WHERE c.institute_id = ? ${roomFilter}`,
    instituteId,
    ...roomArgs
  );
  const newsfeedCount = accountId
    ? (await listNewsfeed(instituteId, accountId)).length
    : Number(
        (
          await queryGet(
            `SELECT COUNT(*) c FROM newsfeed_post WHERE institute_id = ? AND body NOT LIKE '${NEWSFEED_ACTIVITY_PREFIX_PATTERN}'`,
            instituteId
          )
        )?.c ?? 0
      );
  const media =
    allowedRoomIds === null
      ? await queryGet("SELECT COUNT(*) c FROM media WHERE institute_id = ?", instituteId)
      : allowedRoomIds.length === 0
        ? { c: 0 }
        : await queryGet(
            `SELECT COUNT(*) c FROM media m JOIN child c ON c.id = m.child_id WHERE m.institute_id = ? AND c.room_id IN (${allowedRoomIds.map(() => "?").join(", ")})`,
            instituteId,
            ...allowedRoomIds
          );
  const consents = await queryGet(
    "SELECT COUNT(*) c FROM consent_request WHERE institute_id = ? AND status != 'pending'",
    instituteId
  );
  return {
    childrenCount: active,
    reportsCount: (reports?.c as number) ?? 0,
    checkInsCount: (checkIns?.c as number) ?? 0,
    newsfeedCount,
    mediaCount: (media?.c as number) ?? 0,
    incidentCount: (incidents?.c as number) ?? 0,
    observationCount: (observations?.c as number) ?? 0,
    consentsAnswered: (consents?.c as number) ?? 0,
  };
}

export async function staffPerformance(instituteId: string): Promise<Row[]> {
  return queryAll(
    `SELECT a.id AS account_id, a.full_name AS name, a.role,
       (SELECT COUNT(*) FROM daily_report dr WHERE dr.created_by_account_id = a.id) AS reports_authored,
       (SELECT COUNT(*) FROM check_in ci WHERE ci.account_id = a.id) AS check_ins,
       (SELECT COUNT(*) FROM incident_report ir WHERE ir.account_id = a.id) AS incidents_logged,
       (SELECT COUNT(*) FROM learning_observation o WHERE o.account_id = a.id) AS observations
     FROM account a
     WHERE a.role IN ('owner','staff','admin')
      ORDER BY reports_authored DESC, a.full_name`
  );
}

// ---- #4b Child billing (admin) ----
export async function listChildBilling(childId: string): Promise<Row[]> {
  // KID-477: the actor comes from the audit_event snapshot (child_billing has
  // no creator column); one correlated subquery per listed row, all scoped by
  // the child id so no cross-tenant data can surface.
  return queryAll(
    `SELECT cb.*,
       (SELECT ae.actor_name FROM audit_event ae
        WHERE ae.entity_type = 'child_billing' AND ae.entity_id = cb.id AND ae.action = 'create'
        ORDER BY ae.created_at DESC LIMIT 1) AS created_by_name
     FROM child_billing cb
     WHERE cb.child_id = ? ORDER BY cb.due_date DESC, cb.created_at DESC`,
    childId
  );
}

export async function createChildBilling(data: {
  childId: string;
  instituteId: string;
  description: string;
  amountCents: number;
  currency?: string;
  period?: string;
  dueDate?: string;
  status?: string;
  // KID-489 item 2 (KID-491): the per-invoice Instapay payment link. Callers
  // validate the URL at their boundary (lib/instapay.ts); blank/omitted
  // stores NULL, so an invoice without a link keeps its pre-KID-491 shape.
  paymentLink?: string | null;
}): Promise<Row> {
  const id = uid();
  await queryRun(
    `INSERT INTO child_billing (id, child_id, institute_id, description, amount_cents, currency, period, due_date, status, payment_link)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    data.childId,
    data.instituteId,
    data.description,
    data.amountCents,
    // KID-489 item 1 (KID-490): a missing currency falls back to the central
    // platform default (EGP) — callers that resolve the center's own default
    // pass it explicitly.
    normalizeCurrency(data.currency),
    data.period ?? null,
    data.dueDate ?? null,
    data.status ?? "pending",
    data.paymentLink || null
  );
  const row = await queryGet("SELECT * FROM child_billing WHERE id = ?", id);
  // KID-684: one parent notification per CREATED invoice. Best-effort — the
  // write above always stands; a notification failure is logged, never
        // thrown (addChildBillingAction redirects right after). The audience
  // is parentAccountIdsForChild (role='parent' family links only), so the
  // admin who created the invoice never self-notifies. The ref pins the
  // billing id: a created invoice exists once, so replays/re-renders emit
  // nothing, while every genuinely new invoice (new id) notifies.
  try {
    if (row) {
      const child = await queryGet(
        "SELECT id, first_name, last_name FROM child WHERE id = ?",
        data.childId
      );
      const parents = await parentAccountIdsForChild(data.childId);
      if (child && parents.length > 0) {
        await emitNotifications({
          instituteId: data.instituteId,
          accountIds: parents,
          activity: "billing",
          kind: "invoice_created",
          payload: {
            childId: String(data.childId),
            childName: `${child.first_name ?? ""} ${child.last_name ?? ""}`.trim(),
            description: data.description,
            amount: `${((Number(data.amountCents) || 0) / 100).toFixed(2)} ${normalizeCurrency(data.currency)}`,
            dueDate: data.dueDate ?? "",
          },
          ref: `invoice-created-${id}`,
        });
      }
    }
  } catch (err) {
    console.error(`KID-684 invoice-created notification failed (child=${data.childId}, billing=${id}):`, err);
  }
  return row!;
}

export async function updateChildBilling(billingId: string, patch: { status?: string }): Promise<void> {
  if (patch.status !== undefined) {
    // KID-2642 + KID-2644: the collection moment rides the status transition.
    // Entering 'paid' stamps paid_at the first time (the cash-basis income
    // month for the owner profit view; days-to-collect for reminders) and an
    // existing stamp is never rewritten; leaving 'paid' clears it — the
    // money is no longer collected.
    await queryRun(
      `UPDATE child_billing
       SET status = ?,
           paid_at = CASE
             WHEN ? = 'paid' AND paid_at IS NULL THEN ?
             WHEN ? != 'paid' AND paid_at IS NOT NULL THEN NULL
             ELSE paid_at END
       WHERE id = ?`,
      patch.status,
      patch.status,
      new Date().toISOString(),
      patch.status,
      billingId
    );
  }
}

// ---- KID-489 item 3 (KID-492): the parent's payment-proof upload ----
// The caller (uploadPaymentProofAction) already validated the file and
// uploaded it to Storage; this writer replaces whatever proof the invoice
// carried before (two columns always move together — a "current proof" pair)
// and optionally lands the parent's free-text payment reference. It never
// touches the status column: the admin stays the only status writer.
export async function setChildBillingPaymentProof(
  billingId: string,
  patch: { proofUrl: string; proofUploadedAt: string; reference: string | null }
): Promise<void> {
  await queryRun(
    `UPDATE child_billing
     SET payment_proof_url = ?, payment_proof_uploaded_at = ?, payment_reference = ?
     WHERE id = ?`,
    patch.proofUrl,
    patch.proofUploadedAt,
    patch.reference,
    billingId
  );
}

// ---- #5a/#7b photo_url update helpers ----
export async function updateChildPhoto(childId: string, photoUrl: string | null): Promise<void> {
  await queryRun("UPDATE child SET photo_url = ? WHERE id = ?", photoUrl, childId);
}

// KID-55 #5: edit child's details from the About tab.
export async function updateChildDetails(childId: string, patch: {
  firstName?: string;
  lastName?: string;
  dob?: string | null;
  gender?: string | null;
  roomId?: string | null;
  status?: string | null;
  lastDate?: string | null;
}): Promise<void> {
  const fields: string[] = [];
  const values: unknown[] = [];
  if (patch.firstName !== undefined) { fields.push("first_name = ?"); values.push(patch.firstName); }
  if (patch.lastName !== undefined) { fields.push("last_name = ?"); values.push(patch.lastName); }
  if (patch.dob !== undefined) { fields.push("dob = ?"); values.push(patch.dob); }
  if (patch.gender !== undefined) { fields.push("gender = ?"); values.push(patch.gender); }
  if (patch.roomId !== undefined) { fields.push("room_id = ?"); values.push(patch.roomId); }
  if (patch.status !== undefined) { fields.push("status = ?"); values.push(patch.status); }
  if (patch.lastDate !== undefined) { fields.push("last_date = ?"); values.push(patch.lastDate); }
  if (fields.length === 0) return;
  values.push(childId);
  await queryRun(`UPDATE child SET ${fields.join(", ")} WHERE id = ?`, ...values);
}

/** KID-2570: upsert the health block shown on the child profile. One row per
 *  child (createChild writes it, legacy rows may be missing it). */
export async function upsertChildHealth(
  childId: string,
  data: { allergies?: string | null; conditions?: string | null; notes?: string | null }
): Promise<void> {
  const existing = await queryGet("SELECT id FROM child_health WHERE child_id = ? LIMIT 1", childId);
  if (existing) {
    await queryRun(
      "UPDATE child_health SET allergies = ?, conditions = ?, notes = ?, updated_at = CURRENT_TIMESTAMP WHERE child_id = ?",
      data.allergies ?? "",
      data.conditions ?? "",
      data.notes ?? "",
      childId
    );
    return;
  }
  await queryRun(
    "INSERT INTO child_health (id, child_id, allergies, conditions, notes) VALUES (?, ?, ?, ?, ?)",
    uid(),
    childId,
    data.allergies ?? "",
    data.conditions ?? "",
    data.notes ?? ""
  );
}

export async function updateStaffPhoto(staffId: string, photoUrl: string | null): Promise<void> {
  await queryRun("UPDATE staff SET photo_url = ? WHERE id = ?", photoUrl, staffId);
}

// ---- KID-47 Round 6: homework ----
// KID-103: scoped staff accounts only see homework for children in their
// assigned classrooms. Center-wide homework (child_id IS NULL) stays visible.
export async function listHomework(instituteId: string, accountId?: string): Promise<Row[]> {
  const allowedRoomIds = accountId ? await scopedRoomIds(instituteId, accountId) : null;
  const scopeFilter =
    allowedRoomIds === null
      ? ""
      : allowedRoomIds.length === 0
        ? "AND h.child_id IS NULL"
        : `AND (h.child_id IS NULL OR c.room_id IN (${allowedRoomIds.map(() => "?").join(", ")}))`;
  const args: unknown[] = [instituteId];
  if (allowedRoomIds?.length) args.push(...allowedRoomIds);
  try {
    return await queryAll(
      `SELECT h.*, c.first_name, c.last_name FROM homework h
       LEFT JOIN child c ON c.id = h.child_id
       WHERE h.institute_id = ? ${scopeFilter}
       ORDER BY h.created_at DESC`,
      ...args
    );
  } catch {
    return [];
  }
}

export async function createHomework(data: {
  instituteId: string;
  childId?: string;
  title: string;
  description?: string;
  dueDate?: string;
  accountId?: string;
}): Promise<Row> {
  const nid = uid();
  await queryRun(
    `INSERT INTO homework (id, institute_id, child_id, title, description, due_date, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    nid,
    data.instituteId,
    data.childId || null,
    data.title,
    data.description ?? "",
    data.dueDate || null,
    data.accountId ?? null
  );
  return (await queryGet("SELECT * FROM homework WHERE id = ?", nid))!;
}

// ---- KID-2660: per-child homework status + deadline reminders ----
// Status lives in homework_status, one row per (homework, child). `no_reply`
// ("No reply yet") is the automatic start state and is stored nowhere: a
// missing row IS the default, so center-wide homework needs no row per child
// up front and reminders/both surfaces resolve lazily. Last update wins —
// parents and staff can both set Done or Pending — and every write appends
// to homework_status_history so the winner stays auditable.
export type HomeworkStatusValue = "no_reply" | "done" | "pending";
export const HOMEWORK_STATUS_VALUES: HomeworkStatusValue[] = ["no_reply", "done", "pending"];

export function isHomeworkStatus(value: string): value is HomeworkStatusValue {
  return (HOMEWORK_STATUS_VALUES as string[]).includes(value);
}

/** One child's status for one homework item; a missing row reads `no_reply`. */
export async function homeworkStatusFor(
  homeworkId: string,
  childId: string
): Promise<{ status: HomeworkStatusValue; updatedAt: string | null; updatedByRole: string | null; updatedByAccountId: string | null }> {
  const row = await queryGet(
    "SELECT status, updated_at, updated_by_role, updated_by_account_id FROM homework_status WHERE homework_id = ? AND child_id = ?",
    homeworkId,
    childId
  );
  if (!row) return { status: "no_reply", updatedAt: null, updatedByRole: null, updatedByAccountId: null };
  return {
    status: (isHomeworkStatus(String(row.status)) ? String(row.status) : "no_reply") as HomeworkStatusValue,
    updatedAt: row.updated_at ? String(row.updated_at) : null,
    updatedByRole: row.updated_by_role ? String(row.updated_by_role) : null,
    updatedByAccountId: row.updated_by_account_id ? String(row.updated_by_account_id) : null,
  };
}

/** KID-372-shaped resource-anchored write: authorization resolves from the
 *  homework row itself (its institute, its targeted children) — never from a
 *  host-header fallback. Parents pass ONLY through their own family_member
 *  row; staff keep the KID-103 classroom scoping; center-wide homework
 *  resolves per child. The child must be enrolled at the homework's
 *  institute and targeted by the row. */
export async function setHomeworkStatusForAccount(data: {
  homeworkId: string;
  childId: string;
  status: HomeworkStatusValue;
  accountId: string;
  role: string;
}): Promise<{ instituteId: string }> {
  if (!isHomeworkStatus(data.status)) throw new Error(`setHomeworkStatusForAccount: bad status ${data.status}`);
  const homework = await queryGet(
    "SELECT id, institute_id, child_id FROM homework WHERE id = ?",
    data.homeworkId
  );
  if (!homework) throw new Error(`setHomeworkStatusForAccount: homework ${data.homeworkId} not found`);
  const instituteId = String(homework.institute_id ?? "");
  const child = await queryGet(
    "SELECT id FROM child WHERE id = ? AND institute_id = ? AND status != 'withdrawn'",
    data.childId,
    instituteId
  );
  if (!child) throw new Error(`setHomeworkStatusForAccount: child ${data.childId} not targeted`);
  if (homework.child_id && String(homework.child_id) !== data.childId) {
    throw new Error(`setHomeworkStatusForAccount: child ${data.childId} is not targeted by homework ${data.homeworkId}`);
  }
  if (data.role === "parent") {
    const family = await queryGet(
      "SELECT role FROM family_member WHERE account_id = ? AND child_id = ? LIMIT 1",
      data.accountId,
      data.childId
    );
    // KID-112: a status write is not view-only — only parent-type links
    // (normalized, lib/contact-relationship) may set Done/Pending. Family
    // (view-only relatives) and pickup links stay read-only here.
    const { normalizeLegacyRelationship } = await import("./contact-relationship");
    if (!family || normalizeLegacyRelationship(family.role) !== "parent") {
      throw new Error(`setHomeworkStatusForAccount: account ${data.accountId} is not a parent link of child ${data.childId}`);
    }
  } else {
    const { isAdminRole } = await import("./role");
    if (!isAdminRole(data.role)) {
      const inScope = await isChildInScope(instituteId, data.accountId, data.childId);
      if (!inScope) throw new Error(`setHomeworkStatusForAccount: child ${data.childId} out of scope for account ${data.accountId}`);
    }
  }
  await setHomeworkStatus({
    instituteId,
    homeworkId: data.homeworkId,
    childId: data.childId,
    status: data.status,
    accountId: data.accountId,
    updatedByRole: data.role === "parent" ? "parent" : "staff",
  });
  return { instituteId };
}

/** Short trail for one (homework, child) pair — newest first. */
export async function listHomeworkStatusHistory(
  homeworkId: string,
  childId: string,
  limit = 5
): Promise<Row[]> {
  return queryAll(
    `SELECT id, status, updated_by_role, updated_by_account_id, updated_at
     FROM homework_status_history
     WHERE homework_id = ? AND child_id = ?
     ORDER BY updated_at DESC, id DESC LIMIT ?`,
    homeworkId,
    childId,
    limit
  );
}

/** Last-update-wins write: upserts the status row and appends the trail.
 *  `childId` must actually be targeted by the homework row (directly or via
 *  a center-wide assignment) and be enrolled at the institute. */
export async function setHomeworkStatus(data: {
  instituteId: string;
  homeworkId: string;
  childId: string;
  status: HomeworkStatusValue;
  accountId: string;
  updatedByRole: "parent" | "staff";
}): Promise<void> {
  if (!isHomeworkStatus(data.status)) throw new Error(`setHomeworkStatus: bad status ${data.status}`);
  const homework = await queryGet(
    "SELECT id, institute_id, child_id FROM homework WHERE id = ? AND institute_id = ?",
    data.homeworkId,
    data.instituteId
  );
  if (!homework) throw new Error(`setHomeworkStatus: homework ${data.homeworkId} not found`);
  const child = await queryGet(
    "SELECT id FROM child WHERE id = ? AND institute_id = ? AND status != 'withdrawn'",
    data.childId,
    data.instituteId
  );
  if (!child) throw new Error(`setHomeworkStatus: child ${data.childId} not found`);
  if (homework.child_id && String(homework.child_id) !== data.childId) {
    throw new Error(`setHomeworkStatus: child ${data.childId} is not targeted by homework ${data.homeworkId}`);
  }

  const now = new Date().toISOString();
  await queryRun(
    `INSERT INTO homework_status
       (id, institute_id, homework_id, child_id, status, updated_by_account_id, updated_by_role, updated_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (homework_id, child_id)
     DO UPDATE SET status = excluded.status,
                   updated_by_account_id = excluded.updated_by_account_id,
                   updated_by_role = excluded.updated_by_role,
                   updated_at = excluded.updated_at`,
    uid(),
    data.instituteId,
    data.homeworkId,
    data.childId,
    data.status,
    data.accountId,
    data.updatedByRole,
    now,
    now
  );
  await queryRun(
    `INSERT INTO homework_status_history
       (id, institute_id, homework_id, child_id, status, updated_by_account_id, updated_by_role, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    uid(),
    data.instituteId,
    data.homeworkId,
    data.childId,
    data.status,
    data.accountId,
    data.updatedByRole,
    now
  );
}

/** Parent Homework tab: every homework item visible to one child — directly
 *  targeted rows plus center-wide assignments at the child's institute —
 *  with the child's own status resolved (missing row = no_reply). */
export async function listHomeworkForChild(childId: string): Promise<Row[]> {
  const child = await queryGet("SELECT institute_id FROM child WHERE id = ?", childId);
  if (!child) return [];
  return queryAll(
    `SELECT h.*, COALESCE(hs.status, 'no_reply') AS status,
            hs.updated_at AS status_updated_at, hs.updated_by_role AS status_updated_by_role
     FROM homework h
     LEFT JOIN homework_status hs ON hs.homework_id = h.id AND hs.child_id = ?
     WHERE h.institute_id = ? AND (h.child_id = ? OR h.child_id IS NULL)
     ORDER BY h.due_date DESC, h.created_at DESC`,
    childId,
    String(child.institute_id ?? ""),
    childId
  ).catch(() => []);
}

/** Staff status view: for every returned homework row, the per-child status
 *  list — the targeted child for per-child rows, every active child for
 *  center-wide rows (missing status rows read no_reply). Center-wide items
 *  show per child exactly like the reminder fan-out resolves them.
 *  KID-103: classroom-scoped accounts see only the children in their
 *  assigned rooms, same as the homework list itself. */
export async function homeworkStatusesForStaffView(
  instituteId: string,
  rows: Row[],
  accountId?: string
): Promise<Map<string, Row[]>> {
  const result = new Map<string, Row[]>();
  const childIds = new Set<string>();
  for (const row of rows) {
    if (row.child_id) childIds.add(String(row.child_id));
  }
  const centerWide = rows.some((r) => !r.child_id);
  let allChildren: Row[] = [];
  if (centerWide) {
    const allowedRoomIds = accountId ? await scopedRoomIds(instituteId, accountId) : null;
    const roomFilter = allowedRoomIds === null
      ? ""
      : allowedRoomIds.length === 0
        ? "AND 1=0"
        : `AND room_id IN (${allowedRoomIds.map(() => "?").join(", ")})`;
    const args: unknown[] = [instituteId];
    if (allowedRoomIds?.length) args.push(...allowedRoomIds);
    allChildren = await queryAll(
      `SELECT id, first_name, last_name FROM child
       WHERE institute_id = ? AND status != 'withdrawn' AND active = 1 ${roomFilter}
       ORDER BY first_name, last_name`,
      ...args
    ).catch(() => []);
    for (const c of allChildren) childIds.add(String(c.id));
  }
  const names = new Map<string, string>();
  if (childIds.size > 0) {
    const rows2 = await queryAll(
      `SELECT id, first_name, last_name FROM child WHERE id IN (${[...childIds].map(() => "?").join(", ")})`,
      ...[...childIds]
    ).catch(() => [] as Row[]);
    for (const c of rows2) names.set(String(c.id), `${c.first_name} ${c.last_name}`);
  }
  const hwIds = rows.map((r) => String(r.id));
  const statusRows = hwIds.length
    ? await queryAll(
        `SELECT homework_id, child_id, status, updated_at, updated_by_role
         FROM homework_status WHERE homework_id IN (${hwIds.map(() => "?").join(", ")})`,
        ...hwIds
      ).catch(() => [] as Row[])
    : [];
  const statusKey = new Map<string, Row>();
  for (const s of statusRows) statusKey.set(`${s.homework_id}:${s.child_id}`, s);
  for (const hw of rows) {
    const perChild: Row[] = [];
    if (hw.child_id) {
      perChild.push({ child_id: String(hw.child_id), child_name: names.get(String(hw.child_id)) ?? "", ...unpackStatus(statusKey.get(`${hw.id}:${hw.child_id}`)) });
    } else {
      for (const c of allChildren) {
        perChild.push({ child_id: String(c.id), child_name: names.get(String(c.id)) ?? `${c.first_name} ${c.last_name}`, ...unpackStatus(statusKey.get(`${hw.id}:${c.id}`)) });
      }
    }
    result.set(String(hw.id), perChild);
  }
  return result;
}

function unpackStatus(row: Row | undefined): Record<string, unknown> {
  if (!row) return { status: "no_reply", status_updated_at: null, status_updated_by_role: null };
  return {
    status: isHomeworkStatus(String(row.status)) ? String(row.status) : "no_reply",
    status_updated_at: row.updated_at ?? null,
    status_updated_by_role: row.updated_by_role ?? null,
  };
}

// KID-2660: deadline reminders, riding the same emitNotifications pipeline as
// every other notification (in-app bell + push). Two stages per homework with
// a due date, only while the child's status ≠ done, each deduped by its own
// ref so the 5-minute cron never repeats one:
//   day_before — the center-local calendar day before the due date
//                ("24 hours before the due date"; due dates are date-only)
//   morning    — the due-date morning (any time that center-local day)
// Homework without a due date gets no reminder.
export async function runHomeworkReminderSweep(instituteId: string, now = new Date()): Promise<{
  dayBefore: number;
  morning: number;
}> {
  const due = await queryAll(
    `SELECT id, child_id, title, due_date FROM homework
     WHERE institute_id = ? AND due_date IS NOT NULL AND due_date != ''`,
    instituteId
  ).catch(() => [] as Row[]);
  if (due.length === 0) return { dayBefore: 0, morning: 0 };

  const { timeZone } = await getCenterSchedule(instituteId);
  const todayKey = zonedDateKey(now, timeZone);
  const tomorrowKey = zonedDateKey(new Date(now.getTime() + 24 * 60 * 60 * 1000), timeZone);

  // Center-wide homework targets every active child; per-child rows target
  // exactly that child. Names ride the notification payload.
  const targetChildIds = new Set<string>();
  for (const hw of due) if (hw.child_id) targetChildIds.add(String(hw.child_id));
  if (due.some((hw) => !hw.child_id)) {
    for (const c of await queryAll(
      "SELECT id FROM child WHERE institute_id = ? AND status != 'withdrawn' AND active = 1",
      instituteId
    ).catch(() => [] as Row[])) {
      targetChildIds.add(String(c.id));
    }
  }
  if (targetChildIds.size === 0) return { dayBefore: 0, morning: 0 };
  const childIdsArr = [...targetChildIds];
  const childRows = await queryAll(
    `SELECT id, first_name, last_name FROM child WHERE id IN (${childIdsArr.map(() => "?").join(", ")})`,
    ...childIdsArr
  ).catch(() => [] as Row[]);
  const childNames = new Map(childRows.map((c) => [String(c.id), `${c.first_name} ${c.last_name}`]));

  const statusRows = await queryAll(
    `SELECT homework_id, child_id, status FROM homework_status
     WHERE homework_id IN (${due.map(() => "?").join(", ")})
       AND child_id IN (${childIdsArr.map(() => "?").join(", ")})`,
    ...due.map((d) => String(d.id)),
    ...childIdsArr
  ).catch(() => [] as Row[]);
  const doneKey = new Set(
    statusRows.filter((s) => String(s.status) === "done").map((s) => `${s.homework_id}:${s.child_id}`)
  );

  let dayBefore = 0;
  let morning = 0;
  for (const hw of due) {
    const dueDate = String(hw.due_date).slice(0, 10);
    const stage = dueDate === todayKey ? "morning" : dueDate === tomorrowKey ? "day_before" : null;
    if (!stage) continue;
    const recipients = hw.child_id ? [String(hw.child_id)] : childIdsArr;
    for (const childId of recipients) {
      if (doneKey.has(`${hw.id}:${childId}`)) continue;
      const parents = await parentAccountIdsForChild(childId);
      if (parents.length === 0) continue;
      const emitted = await emitNotifications({
        instituteId,
        accountIds: parents,
        activity: "homework",
        kind: "reminder",
        payload: {
          homeworkId: String(hw.id),
          childId,
          childName: childNames.get(childId) ?? "",
          homeworkTitle: String(hw.title ?? ""),
          dueDate,
          stage,
        },
        ref: `hw-rem-${hw.id}-${childId}-${stage}`,
      });
      if (stage === "morning") morning += emitted;
      else dayBefore += emitted;
    }
  }
  return { dayBefore, morning };
}

// ---- KID-47 Round 6: supplies ----
// KID-2479: a request can target one child; the list carries the child's name
// so the card can show it. Parent accounts only see general requests plus the
// ones for their own children — the same family_member scope the parent app
// uses everywhere else. Staff/owner lists stay centre-wide as before.
export async function listSupplies(
  instituteId: string,
  opts: { accountId?: string } = {}
): Promise<Row[]> {
  try {
    const args: unknown[] = [instituteId];
    let parentFilter = "";
    if (opts.accountId) {
      const acct = await queryGet("SELECT role FROM account WHERE id = ?", opts.accountId);
      if (String(acct?.role ?? "") === "parent") {
        parentFilter = `AND (s.child_id IS NULL OR s.child_id IN (
          SELECT fm.child_id FROM family_member fm WHERE fm.account_id = ?
        ))`;
        args.push(opts.accountId);
      }
    }
    // KID-477: carry the creator's name for the inline attribution line.
    return await queryAll(
      `SELECT s.*, a.full_name AS created_by_name, c.first_name, c.last_name
       FROM supply_request s
       LEFT JOIN account a ON a.id = s.created_by
       LEFT JOIN child c ON c.id = s.child_id
       WHERE s.institute_id = ? ${parentFilter}
       ORDER BY s.created_at DESC`,
      ...args
    );
  } catch {
    return [];
  }
}

export async function createSupply(data: {
  instituteId: string;
  childId?: string | null;
  title: string;
  quantity?: number;
  unit?: string;
  notes?: string;
  accountId?: string;
}): Promise<Row> {
  const id = uid();
  await queryRun(
    `INSERT INTO supply_request (id, institute_id, child_id, title, quantity, unit, notes, status, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'needed', ?)`,
    id,
    data.instituteId,
    data.childId || null,
    data.title,
    data.quantity ?? 1,
    data.unit ?? "pcs",
    data.notes ?? "",
    data.accountId ?? null
  );
  return (await queryGet("SELECT * FROM supply_request WHERE id = ?", id))!;
}

export async function updateSupplyStatus(id: string, status: string): Promise<void> {
  await queryRun("UPDATE supply_request SET status = ? WHERE id = ?", status, id);
}

// ---- KID-47 Round 6: staff schedules ----
// KID-2483: a row is either a weekly pattern (`schedule_date` NULL) or a
// one-off dated shift, and can carry several rooms through
// `staff_schedule_room`. The dated row overrides the pattern for that staff
// member on that day (see lib/staff-schedule.ts).

async function attachScheduleRooms(rows: Row[]): Promise<Row[]> {
  if (rows.length === 0) return rows;
  const ids = rows.map((r) => String(r.id));
  const links = await queryAll(
    `SELECT sr.schedule_id, r.id AS room_id, r.name AS room_name
     FROM staff_schedule_room sr
     JOIN room r ON r.id = sr.room_id
     WHERE sr.schedule_id IN (${ids.map(() => "?").join(", ")})
     ORDER BY r.name`,
    ...ids
  );
  const bySchedule = new Map<string, { ids: string[]; names: string[] }>();
  for (const link of links) {
    const key = String(link.schedule_id);
    const rooms = bySchedule.get(key) ?? { ids: [], names: [] };
    const roomId = String(link.room_id);
    if (!rooms.ids.includes(roomId)) {
      rooms.ids.push(roomId);
      rooms.names.push(String(link.room_name));
    }
    bySchedule.set(key, rooms);
  }
  return rows.map((row) => {
    const rooms = bySchedule.get(String(row.id)) ?? { ids: [], names: [] };
    return { ...row, room_ids: rooms.ids, room_names: rooms.names };
  });
}

async function replaceScheduleRooms(scheduleId: string, roomIds: string[]): Promise<void> {
  await queryRun("DELETE FROM staff_schedule_room WHERE schedule_id = ?", scheduleId);
  const unique = Array.from(new Set(roomIds.map((id) => String(id)).filter(Boolean)));
  if (unique.length === 0) return;
  const args: unknown[] = [];
  for (const roomId of unique) args.push(scheduleId, roomId);
  await queryRun(
    `INSERT INTO staff_schedule_room (schedule_id, room_id) VALUES ${unique.map(() => "(?, ?)").join(", ")}`,
    ...args
  );
}

export async function listStaffSchedules(staffId: string): Promise<Row[]> {
  try {
    const rows = await queryAll(
      `SELECT * FROM staff_schedule WHERE staff_id = ?
       ORDER BY CASE WHEN schedule_date IS NULL THEN 1 ELSE 0 END, schedule_date, day_of_week, start_time`,
      staffId
    );
    return await attachScheduleRooms(rows);
  } catch (err) {
    console.error("listStaffSchedules failed:", err);
    return [];
  }
}

export async function createStaffSchedule(data: {
  staffId: string;
  dayOfWeek?: number;
  scheduleDate?: string | null;
  startTime: string;
  endTime: string;
  notes?: string;
  roomIds?: string[];
}): Promise<Row> {
  const id = uid();
  const scheduleDate = data.scheduleDate ? String(data.scheduleDate) : null;
  const dayOfWeek = scheduleDate ? weekdayOf(scheduleDate) : Number(data.dayOfWeek ?? 1);
  await queryRun(
    `INSERT INTO staff_schedule (id, staff_id, day_of_week, schedule_date, start_time, end_time, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id,
    data.staffId,
    dayOfWeek,
    scheduleDate,
    data.startTime,
    data.endTime,
    data.notes ?? ""
  );
  try {
    await replaceScheduleRooms(id, data.roomIds ?? []);
  } catch (err) {
    // Keep a shift and its rooms consistent: never leave a roomless shift
    // behind when the room write fails.
    await queryRun("DELETE FROM staff_schedule WHERE id = ?", id);
    throw err;
  }
  const saved = (await queryGet("SELECT * FROM staff_schedule WHERE id = ?", id))!;
  const [withRooms] = await attachScheduleRooms([saved]);
  return withRooms;
}

/**
 * KID-2483: create one concrete row per date. Used by the "repeat daily /
 * weekly" form options; there is no hidden recurrence rule stored.
 */
export async function createStaffScheduleSeries(data: {
  staffId: string;
  startTime: string;
  endTime: string;
  notes?: string;
  roomIds?: string[];
  dates: string[];
}): Promise<Row[]> {
  const created: Row[] = [];
  try {
    for (const date of data.dates) {
      created.push(await createStaffSchedule({ ...data, scheduleDate: date }));
    }
  } catch (err) {
    // Roll back the rows already written so a failed repeat never leaves a
    // half-built series.
    for (const row of created) {
      try {
        await deleteStaffSchedule(String(row.id));
      } catch (cleanupErr) {
        console.error("createStaffScheduleSeries cleanup failed:", cleanupErr);
      }
    }
    throw err;
  }
  return created;
}

/**
 * KID-2483: the shifts that apply on one calendar day across the center.
 * A staff member's dated row(s) replace their weekly pattern for that day.
 */
export async function listStaffSchedulesForDate(instituteId: string, date: string): Promise<Row[]> {
  const weekday = weekdayOf(date);
  const rows = await queryAll(
    `SELECT s.*, st.full_name, st.role
     FROM staff_schedule s
     JOIN staff st ON st.id = s.staff_id
     WHERE st.institute_id = ? AND st.active = 1
       AND (s.schedule_date = ? OR (s.schedule_date IS NULL AND s.day_of_week = ?))
     ORDER BY st.full_name, s.start_time`,
    instituteId,
    date,
    weekday
  );
  const datedStaff = new Set(
    rows.filter((r) => String(r.schedule_date ?? "") === date).map((r) => String(r.staff_id))
  );
  const effective = rows.filter(
    (r) => !(datedStaff.has(String(r.staff_id)) && !r.schedule_date)
  );
  return attachScheduleRooms(effective);
}

export async function deleteStaffSchedule(id: string): Promise<void> {
  await queryRun("DELETE FROM staff_schedule WHERE id = ?", id);
}

// KID-2484: the working-hours tab reads every staff member's schedule in one
// query instead of one round trip per row.
export async function listStaffSchedulesForStaffIds(staffIds: string[]): Promise<Row[]> {
  if (staffIds.length === 0) return [];
  const placeholders = staffIds.map(() => "?").join(", ");
  return queryAll(
    `SELECT * FROM staff_schedule WHERE staff_id IN (${placeholders})
     ORDER BY staff_id, day_of_week, start_time`,
    ...staffIds
  );
}

// KID-2484: staff check-in/out events for the selected center-local period.
// Reads from the same staff_status ledger the presence card writes, including
// the system's auto check-out rows.
export async function staffStatusEventsBetween(
  staffIds: string[],
  start: Date,
  end: Date
): Promise<Row[]> {
  if (staffIds.length === 0) return [];
  const placeholders = staffIds.map(() => "?").join(", ");
  const bounds = [start.toISOString(), end.toISOString()];
  const range = isPostgresMode()
    ? { sql: "created_at >= ? AND created_at < ?", args: bounds }
    : {
        sql: "datetime(created_at) >= datetime(?) AND datetime(created_at) < datetime(?)",
        args: bounds,
      };
  return queryAll(
    `SELECT staff_id, kind, created_at FROM staff_status
     WHERE staff_id IN (${placeholders}) AND ${range.sql}
     ORDER BY staff_id, created_at`,
    ...staffIds,
    ...range.args
  );
}

// ---- KID-47 Round 6: notification prefs ----
// KID-474: "daily_report" and "events" join so parents (and staff) can opt
// in/out per activity; the durable emissions below honor the same rows.
export const NOTIFICATION_ACTIVITIES = [
  "newsfeed",
  "homework",
  "supplies",
  "billing",
  "attendance",
  "incidents",
  "messages",
  "daily_report",
  "events",
  // KID-2608: consents, learning activities and observations are parent-facing
  // notification categories with their own per-channel controls.
  "consents",
  "activities",
  "observations",
] as const;

export async function getNotificationPrefs(accountId: string): Promise<Row[]> {
  try {
    return await queryAll(`SELECT * FROM notification_pref WHERE account_id = ?`, accountId);
  } catch {
    return [];
  }
}

export async function setNotificationPref(
  accountId: string,
  activity: string,
  channel: string,
  enabled: boolean
): Promise<void> {
  await queryRun(
    `INSERT INTO notification_pref (account_id, activity, channel, enabled)
     VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`,
    accountId,
    activity,
    channel,
    enabled ? 1 : 0
  );
  // SQLite + Postgres compatible update (no UPSERT portability issues):
  await queryRun(
    `UPDATE notification_pref SET enabled = ? WHERE account_id = ? AND activity = ? AND channel = ?`,
    enabled ? 1 : 0,
    accountId,
    activity,
    channel
  );
}

// KID-480: on browser push subscribe, give every parent activity an explicit
// enabled 'push' row so the parent's choice is durable in the settings table.
// An explicitly saved row (e.g. a prior opt-out) is never overwritten — only
// gaps are filled. A missing row already defaults to enabled for push.
export async function ensureDefaultPushPrefs(accountId: string): Promise<void> {
  const rows = await queryAll(
    `SELECT activity FROM notification_pref WHERE account_id = ? AND channel = 'push'`,
    accountId
  );
  const existing = new Set(rows.map((r) => String(r.activity)));
  for (const activity of PARENT_NOTIFICATION_ACTIVITIES as readonly string[]) {
    if (!existing.has(activity)) {
      await queryRun(
        `INSERT INTO notification_pref (account_id, activity, channel, enabled)
         VALUES (?, ?, 'push', 1)`,
        accountId,
        activity
      );
    }
  }
}

// ---- KID-474: durable notifications with per-account read state ----
// Design choice (documented in supabase/migrations/0031 and the issue): the
// parent notification center needs read state, badges and mark-all-read,
// which a derived feed cannot express per account, so rows land in the
// `notification` table (0031) honoring the account's notification_pref for
// the activity (channel 'inapp'; no row defaults to enabled, the same
// convention the prefs pages use). The KID-221 staff derived feed keeps its
// provenance slices; read state lives here only.
export const PARENT_NOTIFICATION_ACTIVITIES = [
  "messages",
  "daily_report",
  "newsfeed",
  "events",
  "attendance",
  "incidents",
  "billing",
  // KID-2608: parent-controlled consents, activities and observations.
  "consents",
  "activities",
  "observations",
] as const;

/** Locale-independent event payload — the view copies per account locale. */
export type NotificationPayload = Record<string, unknown>;

// KID-2609: Postgres returns TIMESTAMPTZ columns as Date objects, so a
// caller doing String(row.created_at) hands the driver a human date string
// ("Wed Dec 23 ..."). Normalize every created_at to ISO before the insert so
// consent/activity/observation notifications land on Postgres too (SQLite
// rows are already ISO text and stay unchanged).
function normalizeNotificationCreatedAt(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  const parsed = new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

/** Best-effort fan-out: skips delivery when the account disabled the
 *  activity's in-app pref, dedupes on (account_id, ref), and never lets a
 *  notification failure break the underlying write (failures are logged,
 *  not swallowed silently). */
export async function emitNotifications(data: {
  instituteId: string | null;
  accountIds: string[];
  activity: string;
  kind: string;
  payload: NotificationPayload;
  ref: string;
  createdAt?: string;
  /** KID-2644: when false the durable inbox row is still written but the
   *  immediate web push is held back (quiet hours / digest deferral). The
   *  ref dedupe keeps a later re-emission from pushing retroactively. */
  push?: boolean;
}): Promise<number> {
  const accountIds = [...new Set(data.accountIds.map(String))];
  if (accountIds.length === 0) return 0;
  let emitted = 0;
  // KID-480: only freshly inserted rows re-notify via web push — a replayed
  // ref (idempotent save) must not re-push the same event.
  const freshAccountIds: string[] = [];
  try {
    const placeholders = accountIds.map(() => "?").join(", ");
    const prefRows = await queryAll(
      `SELECT account_id, enabled FROM notification_pref
       WHERE activity = ? AND channel = 'inapp' AND account_id IN (${placeholders})`,
      data.activity,
      ...accountIds
    );
    const disabled = new Set(
      prefRows.filter((r) => Number(r.enabled) === 0).map((r) => String(r.account_id))
    );
    // A plain ISO timestamp keeps the insert portable across SQLite (no
    // now()) and Postgres (TIMESTAMPTZ accepts it), and ISO strings still
    // sort chronologically as TEXT in SQLite.
    const createdAt =
      normalizeNotificationCreatedAt(data.createdAt) ?? new Date().toISOString();
    for (const accountId of accountIds) {
      if (disabled.has(accountId)) continue;
      try {
        const inserted = await queryRun(
          `INSERT INTO notification (id, institute_id, account_id, activity, kind, payload, ref, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
          uid(),
          data.instituteId,
          accountId,
          data.activity,
          data.kind,
          JSON.stringify(data.payload),
          data.ref,
          createdAt
        );
        if ((inserted?.rowCount ?? 0) !== 0) {
          emitted += 1;
          freshAccountIds.push(accountId);
        }
      } catch (err) {
        console.error(`KID-474 notification emission failed (ref=${data.ref}, account=${accountId}):`, err);
      }
    }
  } catch (err) {
    console.error(`KID-474 notification pref gate failed (ref=${data.ref}):`, err);
  }
  // KID-480: web push rides the in-app emission — same payload, per-account
  // locale, per-activity push opt-out (channel 'push'), always best-effort.
  // KID-2644: a `push: false` emission still writes the inbox row but skips
  // the immediate web push (quiet hours / digest deferral).
  if (data.push !== false && freshAccountIds.length > 0) {
    try {
      const { sendPushToAccounts } = await import("./push");
      await sendPushToAccounts(freshAccountIds, {
        activity: data.activity,
        kind: data.kind,
        payload: data.payload,
        ref: data.ref,
        instituteId: data.instituteId,
      });
    } catch (err) {
      console.error(`KID-480 push fan-out failed (ref=${data.ref}):`, err);
    }
  }
  return emitted;
}

export async function listNotificationsFor(accountId: string, limit = 50): Promise<Row[]> {
  return queryAll(
    `SELECT * FROM notification WHERE account_id = ?
     ORDER BY created_at DESC, id DESC LIMIT ?`,
    accountId,
    limit
  );
}

export async function notificationForAccount(
  accountId: string,
  id: string
): Promise<Row | undefined> {
  return queryGet(
    `SELECT * FROM notification WHERE account_id = ? AND id = ?`,
    accountId,
    id
  );
}

export async function unreadNotificationCount(accountId: string): Promise<number> {
  return memo(`unread:${accountId}`, async () => {
    const row = await queryGet(
      `SELECT COUNT(*) c FROM notification WHERE account_id = ? AND read_at IS NULL`,
      accountId
    );
    return Number(row?.c ?? 0);
  });
}

export async function markAllNotificationsRead(accountId: string): Promise<void> {
  await queryRun(
    `UPDATE notification SET read_at = ?
     WHERE account_id = ? AND read_at IS NULL`,
    new Date().toISOString(),
    accountId
  );
}

export async function markNotificationRead(accountId: string, id: string): Promise<void> {
  await queryRun(
    `UPDATE notification SET read_at = ?
     WHERE account_id = ? AND id = ? AND read_at IS NULL`,
    new Date().toISOString(),
    accountId,
    id
  );
}

/** View-time copy: the row stores raw names/snippets; the locale-correct
 *  strings come from the account dictionary at render time. */
export function notificationViewCopy(
  kind: string,
  payload: NotificationPayload,
  copy: FeedCopy
): { title: string; body: string; meta?: string } {
  const senderName = String(payload.senderName ?? "");
  const childName = String(payload.childName ?? "");
  const body = String(payload.body ?? "");
  if (kind === "message") {
    return { title: copy.messageTitle(senderName), body };
  }
  // KID-480: announcements share the messages body convention (raw snippet);
  // the author rides authorName (emission writer) with senderName fallback.
  if (kind === "announcement") {
    return { title: copy.announcementTitle(String(payload.authorName ?? senderName)), body };
  }
  if (kind === "daily_report") {
    const date = String(payload.reportDate ?? "");
    const summary = body ? copy.reportBody(body) : "";
    const meta = copy.reportMeta(date);
    return { title: copy.reportTitle(childName), body: summary, meta };
  }
  // KID-494/KID-2448: bus transitions. The payload carries the
  // locale-independent names/flags and the cycle phase (morning pick-up,
  // morning arrival, afternoon departure, afternoon drop-off); view copy
  // localizes both the title and the attendance side-effect note. The
  // side-effect fallback keeps older payloads (no phase) readable.
  if (kind === "bus_on" || kind === "bus_off") {
    const sideEffect = String(payload.sideEffect ?? "");
    const auto = Number(payload.auto ?? 0) === 1;
    const phase = String(payload.phase ?? "");
    if (phase === "morning_on") {
      return { title: copy.busPickedUpTitle(childName), body: copy.busPickedUpBody() };
    }
    if (phase === "morning_off") {
      return { title: copy.busArrivedTitle(childName), body: copy.busArrivedBody() };
    }
    if (phase === "afternoon_on") {
      return { title: copy.busDepartedTitle(childName), body: copy.busDepartedBody() };
    }
    if (phase === "afternoon_off") {
      return {
        title: copy.busDroppedOffTitle(childName),
        body: auto && !sideEffect ? copy.busAutoOffBody() : copy.busDroppedOffBody(),
      };
    }
    const title = kind === "bus_on" ? copy.busOnTitle(childName) : copy.busOffTitle(childName);
    const note = auto && kind === "bus_off"
      ? copy.busAutoOffBody()
      : sideEffect === "check_out"
        ? copy.busAutoCheckedOutBody()
        : sideEffect === "check_in"
          ? copy.busAutoCheckedInBody()
          : "";
    return { title, body: note };
  }
  // KID-2640: manual child check-in / check-out parent notifications. The
  // payload carries the child name + ISO time; the title/body localize per
  // account locale and the time renders in the center timezone.
  if (kind === "check_in" || kind === "check_out") {
    const at = String(payload.at ?? payload.recordedAt ?? "");
    const time = at ? copy.dateTime(at) : "";
    return {
      title:
        kind === "check_in"
          ? copy.childCheckInTitle(childName)
          : copy.childCheckOutTitle(childName),
      body:
        kind === "check_in"
          ? copy.childCheckInBody(time)
          : copy.childCheckOutBody(time),
    };
  }
  // KID-1385: pickup-time teacher notifications. The payload stays
  // locale-independent (child name + registered minute); the view copies
  // per account locale.
  if (kind === "pickup_time") {
    const time = String(payload.pickupTime ?? "");
    return { title: copy.pickupTimeTitle(childName, time), body: "" };
  }
  // KID-2447: end-of-working-hours auto check-out summary for admins/teachers.
  if (kind === "auto_checkout") {
    const names = Array.isArray(payload.childNames)
      ? payload.childNames.map((n) => String(n)).join(", ")
      : String(payload.childNames ?? "");
    return { title: copy.autoCheckoutTitle(), body: copy.autoCheckoutBody(names) };
  }
  // KID-2502: staff check-in / check-out notifications for owners + admins.
  if (kind === "staff_checkin" || kind === "staff_checkout") {
    const staffName = String(payload.staffName ?? "");
    const at = String(payload.at ?? "");
    const note = String(payload.note ?? "");
    const time = at ? copy.dateTime(at) : "";
    return {
      title:
        kind === "staff_checkin"
          ? copy.staffCheckInTitle(staffName)
          : copy.staffCheckOutTitle(staffName),
      body: note ? copy.staffStatusBodyWithNote(time, note) : copy.staffStatusBody(time),
    };
  }
  // KID-684: invoice-created parent notifications. The payload stays
  // locale-independent; the title names the child and the invoice, the body
  // carries the preformatted amount and the due date when there is one.
  if (kind === "invoice_created") {
    const description = String(payload.description ?? "");
    const amount = String(payload.amount ?? "");
    const dueDate = String(payload.dueDate ?? "");
    return {
      title: copy.invoiceCreatedTitle(childName, description),
      body: dueDate ? copy.invoiceBody(amount, dueDate) : amount,
    };
  }
  // KID-746: platform-operator draft-ready notifications. The payload stays
  // locale-independent (daycare name + plan); the view copies per locale.
  if (kind === "contract_draft") {
    const daycareName = String(payload.daycareName ?? "");
    const plan = String(payload.plan ?? "");
    return {
      title: copy.contractDraftReadyTitle(daycareName),
      body: copy.contractDraftReadyBody(plan),
    };
  }
  // KID-2644: fee reminders. The stage changes the wording; due/overdue
  // reminders are the urgent ones the copy must not soften.
  if (kind === "fee_reminder") {
    const description = String(payload.description ?? "");
    const amount = String(payload.amount ?? "");
    const dueDate = String(payload.dueDate ?? "");
    const stage = String(payload.stage ?? "");
    if (stage === "after") {
      return {
        title: copy.feeReminderOverdueTitle(childName, description),
        body: copy.feeReminderBody(amount, dueDate),
      };
    }
    if (stage === "before") {
      return {
        title: copy.feeReminderUpcomingTitle(childName, description),
        body: copy.feeReminderBody(amount, dueDate),
      };
    }
    return {
      title: copy.feeReminderDueTitle(childName, description),
      body: copy.feeReminderBody(amount, dueDate),
    };
  }
  // KID-2644: attendance exceptions. Always urgent; the copy asks for an
  // explicit answer, it never states the child is absent.
  if (kind === "attendance_exception") {
    const cutoff = String(payload.cutoff ?? "");
    return {
      title: copy.attendanceExceptionTitle(childName, cutoff),
      body: copy.attendanceExceptionBody(),
    };
  }
  // KID-2568: closing-day notices (created/updated/cancelled). The scope name
  // is the daycare name or "Class <room>"; the dates ride the payload.
  if (kind === "closing_created" || kind === "closing_updated" || kind === "closing_cancelled") {
    const roomName = String(payload.roomName ?? "");
    const daycareName = String(payload.daycareName ?? "");
    const name = roomName ? copy.closingClassName(roomName) : daycareName;
    const note = String(payload.note ?? "");
    const title =
      kind === "closing_created"
        ? copy.closingCreatedTitle(name)
        : kind === "closing_updated"
          ? copy.closingUpdatedTitle(name)
          : copy.closingCancelledTitle(name);
    return {
      title,
      body: copy.closingBody(name, String(payload.dates ?? "")),
      meta: note ? copy.closingNoteMeta(note) : undefined,
    };
  }
  // KID-2608: parent-facing consent requests, activities (events) and
  // observations. Payloads stay locale-independent; the title localizes per
  // account locale and the user-authored title/snippet rides the body.
  if (kind === "consent" || kind === "consent_request" || kind === "consent_created") {
    return { title: copy.consentTitle(childName), body: String(payload.title ?? "") };
  }
  if (kind === "event" || kind === "event_created" || kind === "activity") {
    const title = String(payload.title ?? "");
    const details = [String(payload.eventDate ?? ""), String(payload.location ?? "")]
      .filter((v) => v.length > 0)
      .join(" · ");
    return {
      title: copy.activityTitle(title),
      body: details,
      meta: String(payload.description ?? ""),
    };
  }
  if (kind === "observation") {
    const title = String(payload.title ?? "").trim();
    return {
      title: copy.observationTitle(childName),
      body: title && body ? `${title} — ${body}` : title || body,
    };
  }
  // KID-2660: homework deadline reminders. The payload stays
  // locale-independent (child name, homework title, due date, stage); view
  // copy localizes per stage — due tomorrow (the 24h-before stage) or due
  // today (the due-date morning).
  if (kind === "reminder" && String(payload.homeworkTitle ?? "") !== "") {
    const childName = String(payload.childName ?? "");
    const title = String(payload.homeworkTitle ?? "");
    const dueDate = String(payload.dueDate ?? "");
    return {
      title: String(payload.stage) === "morning"
        ? copy.homeworkReminderDueTodayTitle(childName)
        : copy.homeworkReminderDueTomorrowTitle(childName),
      body: copy.homeworkReminderBody(title, dueDate),
    };
  }
  return { title: String(payload.title ?? ""), body };
}

// ---- KID-107: unified recent-activity feed for the notification bell ----
export type ActivityItem = {
  id: string;
  type: string;
  title: string;
  body?: string;
  timestamp: string;
  link: string;
  meta?: string;
};

/** KID-246: the daycare owner's own billing notifications, derived from the
 *  daycare_invoice ledger — exactly the recentActivityFeed pattern (no new
 *  table): an invoice CREATION within the feed's 7-day window is the "new
 *  invoice" entry, a due date within 3 days is the pre-disable warning, and
 *  an open overdue invoice keeps warning until it is paid.
 *
 *  Scoped to the exact owner account role: admins/staff/parents (classroom-
 *  scoped or not) never receive daycare billing events. The "billing"
 *  notification preference (channel `inapp`, the /portal/account toggle)
 *  is honored: a stored disabled pref suppresses the slice; no pref row
 *  defaults to enabled, the same convention the prefs page uses.
 */
export async function ownerBillingFeedForInstance(
  instituteId: string,
  accountId: string,
  sinceIso: string,
  limit: number,
  copy: FeedCopy = feedCopyFor("en")
): Promise<ActivityItem[]> {
  const acct = await queryGet("SELECT role FROM account WHERE id = ?", accountId);
  if (!acct || String(acct.role) !== "owner") return [];

  const pref = await queryGet(
    "SELECT enabled FROM notification_pref WHERE account_id = ? AND activity = 'billing' AND channel = 'inapp'",
    accountId
  );
  if (pref && Number(pref.enabled) === 0) return [];

  // "Due within 3 days" — the pre-disable warning window (the day after the
  // due date the enforcement sweep flips the invoice overdue, KID-245).
  const dueCutoffIso = new Date(Date.now() + 3 * 24 * 3600 * 1000).toISOString();

  const rows = await queryAll(
    `SELECT id, cycle_month, total_amount, currency, due_date, status, paid_at, created_at
     FROM daycare_invoice
     WHERE institute_id = ?
       AND (
         created_at >= ?
         OR status = 'overdue'
         OR (status = 'pending' AND due_date <= ?)
       )
     ORDER BY created_at DESC, id DESC LIMIT ?`,
    instituteId,
    sinceIso,
    dueCutoffIso.slice(0, 10),
    limit
  );

  const items: ActivityItem[] = [];
  for (const r of rows) {
    const invoiceId = String(r.id ?? "");
    const cycle = String(r.cycle_month ?? "");
    const status = String(r.status ?? "pending");
    const dueDate = String(r.due_date ?? "").slice(0, 10);
    const amountEgp = `${Number(r.total_amount ?? 0)} ${String(r.currency ?? "EGP")}`;
    const body = copy.invoiceBody(amountEgp, dueDate);
    const overdue = status === "overdue";
    const dueSoon = !overdue && status === "pending" && dueDate <= dueCutoffIso.slice(0, 10);
    if (!overdue && !dueSoon && String(r.created_at ?? "") < sinceIso) continue;
    items.push({
      id: `dinv-${invoiceId}-${overdue ? "overdue" : dueSoon ? "due-soon" : "new"}`,
      // The "billing" type maps to the existing activity pref + 💳 feed icon.
      type: "billing",
      title: overdue
        ? copy.invoiceOverdue(cycle)
        : dueSoon
          ? copy.invoiceDueSoon(cycle)
          : copy.invoiceNew(cycle),
      body: overdue ? copy.invoiceOverdueBody(body) : body,
      meta: statusMeta(status, overdue, r, copy),
      timestamp: String(r.created_at ?? ""),
      link: "/portal/account-billing",
    });
  }
  return items;
}

/** The invoice item's meta line: what the owner must know at a glance. */
function statusMeta(
  status: string,
  overdue: boolean,
  r: Record<string, unknown>,
  copy: FeedCopy
): string {
  if (status === "paid") {
    const paidAt = String(r.paid_at ?? "");
    return copy.invoicePaidMeta(paidAt ? paidAt.slice(0, 10) : "");
  }
  if (overdue) return copy.invoiceOverdueMeta();
  return copy.invoicePendingMeta();
}

export async function recentActivityFeed(
  instituteId: string,
  accountId: string,
  limit = 50,
  copy: FeedCopy = feedCopyFor("en")
): Promise<ActivityItem[]> {
  const allowedRoomIds = await scopedRoomIds(instituteId, accountId);
  const roomFilter =
    allowedRoomIds === null
      ? ""
      : allowedRoomIds.length === 0
        ? "AND 1=0"
        : `AND c.room_id IN (${allowedRoomIds.map(() => "?").join(", ")})`;
  const roomArgs = allowedRoomIds?.length ? [...allowedRoomIds] : [];

  const since = new Date();
  since.setDate(since.getDate() - 7);
  const sinceIso = since.toISOString();

  const [newsfeed, homework, supplies, billing, paymentProofs, attendance, incidents, staffMessages, staffReports] = await Promise.all(
    [
      listNewsfeed(instituteId, accountId),
      listHomework(instituteId, accountId),
      listSupplies(instituteId, { accountId }),
      queryAll(
      `SELECT cb.id, cb.description, cb.amount_cents, cb.currency, cb.status, cb.created_at,
              c.first_name, c.last_name
       FROM child_billing cb
       JOIN child c ON c.id = cb.child_id
       WHERE cb.institute_id = ? ${roomFilter}
       ORDER BY cb.created_at DESC LIMIT ?`,
      instituteId,
      ...roomArgs,
      limit
    ),
    // KID-489 item 3 (KID-492): invoices whose CURRENT proof was uploaded
    // inside the feed's 7-day window and are still unpaid — the center admin
    // must see "a proof arrived, needs a status update" until the invoice is
    // settled (paid/cancelled). One row per invoice (at most one current
    // proof), so a re-upload refreshes the same slice entry and repeated
    // uploads never duplicate the item: one notification per invoice state,
    // and never on page reads — only on the upload that wrote the columns.
      queryAll(
      `SELECT cb.id, cb.child_id, cb.description, cb.payment_reference, cb.payment_proof_uploaded_at,
              c.first_name, c.last_name
       FROM child_billing cb
       JOIN child c ON c.id = cb.child_id
       WHERE cb.institute_id = ? AND cb.payment_proof_uploaded_at >= ?
         AND cb.status NOT IN ('paid','cancelled')
       ORDER BY cb.payment_proof_uploaded_at DESC LIMIT ?`,
      instituteId,
      sinceIso,
      limit
    ),
    queryAll(
      `SELECT ci.id, ci.type, ci.recorded_at, c.first_name, c.last_name
       FROM check_in ci
       JOIN child c ON c.id = ci.child_id
       WHERE c.institute_id = ? AND ci.recorded_at >= ? ${roomFilter}
       ORDER BY ci.recorded_at DESC LIMIT ?`,
      instituteId,
      sinceIso,
      ...roomArgs,
      limit
    ),
    queryAll(
      `SELECT ir.id, ir.type, ir.description, ir.created_at,
              c.first_name, c.last_name, a.full_name AS reported_by
       FROM incident_report ir
       JOIN child c ON c.id = ir.child_id
       JOIN account a ON a.id = ir.account_id
       WHERE ir.institute_id = ? ${roomFilter}
       ORDER BY ir.created_at DESC LIMIT ?`,
      instituteId,
      ...roomArgs,
      limit
    ),
    // KID-474: the two missing staff slices — direct/thread messages TO this
    // account, and new daily reports inside the room scope the account
    // already sees elsewhere on the feed. The window compares on the date
    // prefix: SQLite datetime('now') stamps ("YYYY-MM-DD HH:MM:SS") sort
    // below ISO stamps (' ' < 'T') for the same instant, so a full-ISO
    // cutoff would silently drop same-day rows.
    queryAll(
      `SELECT m.id, m.body, m.created_at, ac.full_name AS sender_name
       FROM message m
       JOIN account ac ON ac.id = m.sender_account_id
       WHERE m.recipient_account_id = ? AND m.created_at >= ?
       ORDER BY m.created_at DESC LIMIT ?`,
      accountId,
      sinceIso.slice(0, 10),
      limit
    ),
    queryAll(
      `SELECT dr.id, dr.summary, dr.report_date, dr.created_at,
              c.id AS child_id, c.first_name, c.last_name
       FROM daily_report dr
       JOIN child c ON c.id = dr.child_id
       WHERE c.institute_id = ? AND dr.created_at >= ? ${roomFilter}
       ORDER BY dr.created_at DESC LIMIT ?`,
      instituteId,
      sinceIso.slice(0, 10),
      ...roomArgs,
      limit
    ),
  ]);

  const items: ActivityItem[] = [];

  // KID-246: the daycare owner's own billing slice (new invoices, due-soon
  // and overdue warnings) — scoped to the exact owner account role and
  // honoring the "billing" notification preference. Every other feed source
  // below is role-agnostic and unchanged.
  const ownerBilling = await ownerBillingFeedForInstance(instituteId, accountId, sinceIso, limit, copy);
  items.push(...ownerBilling);

  for (const n of newsfeed.slice(0, limit)) {
    items.push({
      id: String(n.id),
      type: "newsfeed",
      title: String(n.author_name ?? copy.newsfeedFallback()),
      body: String(n.body ?? ""),
      timestamp: String(n.created_at),
      link: "/portal/newsfeed",
      meta: copy.newsMeta(Number(n.comment_count ?? 0), Number(n.like_count ?? 0)),
    });
  }

  for (const h of homework.slice(0, limit)) {
    items.push({
      id: String(h.id),
      type: "homework",
      title: String(h.title),
      body: String(h.description ?? ""),
      timestamp: String(h.created_at),
      link: "/portal/learning/homework",
      meta: h.due_date ? copy.due(String(h.due_date).slice(0, 10)) : undefined,
    });
  }

  for (const s of supplies.slice(0, limit)) {
    items.push({
      id: String(s.id),
      type: "supplies",
      title: copy.suppliesTitle(String(s.title)),
      body: copy.suppliesBody(String(s.quantity ?? 1), String(s.unit ?? "pcs"), s.notes ? ` — ${String(s.notes)}` : ""),
      timestamp: String(s.created_at),
      link: "/portal/supplies",
      meta: copy.suppliesMeta(copy.supplyStatusLabel(String(s.status ?? "needed"))),
    });
  }

  for (const b of billing.slice(0, limit)) {
    const amount = Number(b.amount_cents ?? 0) / 100;
    items.push({
      id: String(b.id),
      type: "billing",
      title: copy.billingTitle(String(b.description)),
      body: `${b.first_name} ${b.last_name}`,
      timestamp: String(b.created_at),
      link: "/portal/finance",
      meta: copy.billingMeta(amount.toFixed(2), String(b.currency ?? "CAD"), copy.billingStatusLabel(String(b.status ?? "pending"))),
    });
  }

  // KID-489 item 3 (KID-492): the payment-proof activity item. The id is
  // stable per invoice (`proof-<billingId>`), so a re-render or re-upload
  // within the window yields ONE item — not one per page load.
  for (const p of paymentProofs.slice(0, limit)) {
    items.push({
      id: `proof-${String(p.id)}`,
      type: "billing",
      title: copy.paymentProofTitle(`${p.first_name} ${p.last_name}`),
      body: copy.paymentProofBody(String(p.description ?? "")),
      timestamp: String(p.payment_proof_uploaded_at ?? ""),
      link: `/portal/children/${String(p.child_id ?? "")}/billing`,
      meta: String(p.payment_reference ?? "") ? copy.paymentProofMeta(String(p.payment_reference)) : undefined,
    });
  }

  for (const a of attendance.slice(0, limit)) {
    items.push({
      id: String(a.id),
      type: "attendance",
      title:
        a.type === "in"
          ? copy.checkedInTitle(`${a.first_name} ${a.last_name}`)
          : copy.checkedOutTitle(`${a.first_name} ${a.last_name}`),
      timestamp: String(a.recorded_at),
      link: "/portal/attendance",
      meta: copy.dateTime(a.recorded_at),
    });
  }

  for (const i of incidents.slice(0, limit)) {
    items.push({
      id: String(i.id),
      type: "incidents",
      title: copy.incidentTitle(`${i.first_name} ${i.last_name}`),
      body: String(i.description ?? ""),
      timestamp: String(i.created_at),
      link: "/portal/incidents",
      meta: copy.reportedBy(String(i.reported_by ?? "")),
    });
  }

  // KID-474: the two slices the staff feed never emitted — messages and
  // daily reports. Note the parent audience ALSO gets durable unread rows
  // for these events (emitNotifications); this derived slice is provenance
  // only and is viewed with view-time copy, so no duplicate items exist.
  for (const m of staffMessages.slice(0, limit)) {
    items.push({
      id: String(m.id),
      type: "messages",
      title: copy.messageTitle(String(m.sender_name ?? "")),
      body: String(m.body ?? ""),
      timestamp: String(m.created_at),
      link: "/portal/messages",
    });
  }

  for (const r of staffReports.slice(0, limit)) {
    items.push({
      id: String(r.id),
      type: "daily_report",
      title: copy.reportTitle(`${r.first_name} ${r.last_name}`),
      body: String(r.summary ?? ""),
      timestamp: String(r.created_at),
      link: `/portal/children/${r.child_id ?? ""}`,
      meta: copy.reportMeta(String(r.report_date ?? "")),
    });
  }

  items.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  return items.slice(0, limit);
}

// ---- KID-47 Round 6: shareable form links (#26) ----
export async function ensureFormShareToken(formId: string): Promise<string> {
  const existing = await queryGet("SELECT share_token FROM form_template WHERE id = ?", formId);
  if (existing?.share_token) return String(existing.share_token);
  const token = uid();
  try {
    await queryRun("UPDATE form_template SET share_token = ? WHERE id = ?", token, formId);
  } catch {
    // column may not exist on old DB — ignore, fall back to id link
    return formId;
  }
  return token;
}

export async function getFormByShareToken(token: string): Promise<Row | undefined> {
  try {
    return await queryGet("SELECT * FROM form_template WHERE share_token = ?", token);
  } catch {
    return await queryGet("SELECT * FROM form_template WHERE id = ?", token);
  }
}

// ---- KID-53 part 2: recipients channels, staff status, billing, funnel ----

// Children restricted to a set of rooms (used by the staff view of the
// recipients picker: staff may only pick children from their own rooms).
export async function childrenByRooms(roomIds: string[]): Promise<Row[]> {
  if (roomIds.length === 0) return [];
  const placeholders = roomIds.map(() => "?").join(", ");
  return queryAll(
    `SELECT c.*, r.name AS room_name, h.allergies, h.conditions, h.notes
     FROM child c
     LEFT JOIN room r ON r.id = c.room_id
     LEFT JOIN child_health h ON h.child_id = c.id
     WHERE c.active = 1 AND c.room_id IN (${placeholders})
     ORDER BY c.first_name, c.last_name`,
    ...roomIds
  );
}

// Staff availability / presence status card.
export const STAFF_STATUS_KINDS = ["checkin", "out", "sick", "vacation", "absent", "child_sick"] as const;

// KID-2502: only check-in / check-out notify the center's owner + admin
// accounts; every other staff status stays silent. The acting account is
// never a recipient (no self-notify). Best-effort: the status write above
// always stands and a notification failure is logged, never thrown.
async function notifyStaffStatusChange(data: {
  staffId: string;
  kind: "checkin" | "out";
  note?: string;
  actorAccountId?: string;
  at: string;
  statusLogId: string;
}): Promise<void> {
  try {
    const staff = await queryGet(
      "SELECT institute_id, full_name FROM staff WHERE id = ?",
      data.staffId
    );
    const instituteId = staff?.institute_id ? String(staff.institute_id) : "";
    if (!instituteId) return;
    const adminRows = await queryAll(
      `SELECT a.id FROM account a
       JOIN staff s ON s.id = a.staff_id
       WHERE s.institute_id = ? AND a.role IN ('owner','admin')`,
      instituteId
    );
    const actor = String(data.actorAccountId ?? "");
    const recipients = [...new Set(adminRows.map((r) => String(r.id)))].filter(
      (accountId) => accountId !== actor
    );
    await emitNotifications({
      instituteId,
      accountIds: recipients,
      activity: "attendance",
      kind: data.kind === "checkin" ? "staff_checkin" : "staff_checkout",
      payload: {
        staffId: data.staffId,
        staffName: String(staff?.full_name ?? ""),
        status: data.kind,
        at: data.at,
        note: data.note ?? "",
      },
      ref: `staff-status-${data.statusLogId}`,
      createdAt: data.at,
    });
  } catch (err) {
    console.error(
      `KID-2502 staff status notification failed (staff=${data.staffId}, kind=${data.kind}):`,
      err
    );
  }
}

export async function logStaffStatus(data: {
  staffId: string;
  kind: string;
  note?: string;
  accountId?: string;
  /** KID-2503: geofence audit data. */
  lat?: number;
  lng?: number;
  accuracyM?: number | null;
  override?: boolean;
}): Promise<Row> {
  const id = uid();
  await queryRun(
    `INSERT INTO staff_status (id, staff_id, kind, note, lat, lng, accuracy_m, geofence_override, created_by_account_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    data.staffId,
    data.kind,
    data.note ?? null,
    data.lat ?? null,
    data.lng ?? null,
    data.accuracyM ?? null,
    data.override ? 1 : 0,
    data.accountId ?? null
  );
  const now = new Date().toISOString();
  await queryRun(
    "UPDATE staff SET status = ?, status_note = ?, status_at = ? WHERE id = ?",
    data.kind,
    data.note ?? null,
    now,
    data.staffId
  );
  if (data.kind === "checkin" || data.kind === "out") {
    await notifyStaffStatusChange({
      staffId: data.staffId,
      kind: data.kind,
      note: data.note,
      actorAccountId: data.accountId,
      at: now,
      statusLogId: id,
    });
  }
  return (await queryGet(
    `SELECT ss.*, a.full_name AS recorded_by_name FROM staff_status ss
     LEFT JOIN account a ON a.id = ss.created_by_account_id
     WHERE ss.id = ?`,
    id
  ))!;
}

export async function staffStatusLog(staffId: string, limit = 10): Promise<Row[]> {
  try {
    return await queryAll(
      `SELECT ss.*, a.full_name AS recorded_by_name FROM staff_status ss
       LEFT JOIN account a ON a.id = ss.created_by_account_id
       WHERE ss.staff_id = ? ORDER BY ss.created_at DESC LIMIT ?`,
      staffId,
      limit
    );
  } catch {
    return [];
  }
}

// Staff profile editable info + fallback contact columns.
export async function updateStaffInfo(
  staffId: string,
  patch: { fullName?: string; role?: string; email?: string; phone?: string; bio?: string; roomIds?: string[]; lastDate?: string | null }
): Promise<void> {
  // KID-2576: the owner account role is applied ONLY by the super-admin
  // daycare-creation path (createDaycare). Refuse an owner promotion before
  // any write so a forged staff edit cannot half-apply.
  if (patch.role !== undefined && String(patch.role).trim().toLowerCase() === "owner") {
    throw new Error("staff-role-owner-not-assignable");
  }
  // KID-2531: every access gate reads account.role, so a staff role change must
  // also move the linked login. Read the old role first so an edit that posts
  // the unchanged role never rewrites (or demotes) the account.
  const before = patch.role !== undefined
    ? await queryGet("SELECT role FROM staff WHERE id = ?", staffId)
    : undefined;
  const fields: string[] = [];
  const values: unknown[] = [];
  if (patch.fullName !== undefined) {
    fields.push("full_name = ?");
    values.push(patch.fullName);
  }
  if (patch.role !== undefined) {
    fields.push("role = ?");
    values.push(patch.role);
  }
  if (patch.email !== undefined) {
    fields.push("email = ?");
    values.push(patch.email);
  }
  if (patch.phone !== undefined) {
    fields.push("phone = ?");
    values.push(patch.phone);
  }
  if (patch.bio !== undefined) {
    fields.push("bio = ?");
    values.push(patch.bio);
  }
  if (patch.lastDate !== undefined) {
    fields.push("last_date = ?");
    values.push(patch.lastDate);
  }
  if (fields.length > 0) {
    values.push(staffId);
    await queryRun(`UPDATE staff SET ${fields.join(", ")} WHERE id = ?`, ...values);
  }
  if (patch.roomIds && Array.isArray(patch.roomIds)) {
    await queryRun("DELETE FROM staff_room WHERE staff_id = ?", staffId);
    for (const roomId of patch.roomIds) {
      await queryRun("INSERT INTO staff_room (staff_id, room_id) VALUES (?, ?) ON CONFLICT DO NOTHING", staffId, roomId);
    }
  }
  if (patch.role !== undefined && String(before?.role ?? "") !== patch.role) {
    const { accountRoleForStaffRole } = await import("./role");
    const accountRole = accountRoleForStaffRole(patch.role);
    // KID-2576: the owner account role is applied ONLY by the super-admin
    // daycare-creation path (createDaycare). No staff-edit path may promote a
    // linked login to owner, so this fails loudly instead of silently writing.
    if (accountRole === "owner") throw new Error("staff-role-owner-not-assignable");
    await queryRun("UPDATE account SET role = ? WHERE staff_id = ?", accountRole, staffId);
  }
}

// ---- Access withdrawal (KID-86 item 9) ----

// Returns true when the account should no longer access the portal because its
// own staff last-date has passed or every child it is linked to is withdrawn.
// The check is cheap and idempotent; the same logic is run at login and on
// every authenticated page load (requireSession) so withdrawal happens on the
// date automatically without an external scheduler.
export async function isAccountAccessWithdrawn(accountId: string): Promise<boolean> {
  return memo(`withdrawn:${accountId}`, async () => {
    const account = await queryGet("SELECT role, staff_id FROM account WHERE id = ?", accountId);
    if (!account) return true;

    // Staff withdrawal: last_date reached => access removed.
    if (account.staff_id) {
      const staff = await queryGet("SELECT last_date, active FROM staff WHERE id = ?", account.staff_id);
      if (staff) {
        if (String(staff.active) === "0") return true;
        if (staff.last_date && !isFutureDate(String(staff.last_date))) return true;
      }
    }

    // Parent withdrawal: only when every linked child is withdrawn.
    if (account.role === "parent") {
      const activeChildren = await queryGet(
        `SELECT COUNT(*) c FROM family_member fm
         JOIN child c ON c.id = fm.child_id
         WHERE fm.account_id = ? AND c.status != 'withdrawn'`,
        accountId
      );
      return Number((activeChildren as { c: number })?.c ?? 0) === 0;
    }

    return false;
  });
}

// Runs the withdrawal sweep for children and staff whose last_date is today
// or earlier. Safe to call on every page load; it only mutates rows that have
// crossed the threshold. Returns counts for logging/feedback.
export async function runWithdrawalSweep(now = new Date()): Promise<{ children: number; staff: number }> {
  const today = now.toISOString().slice(0, 10);
  const childResult = await queryRun(
    "UPDATE child SET status = 'withdrawn', active = 0 WHERE last_date IS NOT NULL AND last_date <= ? AND status != 'withdrawn'",
    today
  );
  const staffResult = await queryRun(
    "UPDATE staff SET active = 0 WHERE last_date IS NOT NULL AND last_date <= ? AND active = 1",
    today
  );
  return {
    children: childResult.rowCount,
    staff: staffResult.rowCount,
  };
}

function isFutureDate(dateString: string): boolean {
  const d = new Date(dateString);
  if (Number.isNaN(d.getTime())) return true; // invalid dates are treated as not reached
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const compare = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  return compare > today;
}

// Center-wide invoice list (finance tab): invoices joined to child + primary
// payer contact so the transactions table can show Child and Payer columns.
export async function listInstituteBilling(instituteId: string): Promise<Row[]> {
  return queryAll(
    `SELECT cb.*, c.first_name, c.last_name, c.room_id, r.name AS room_name,
            (SELECT full_name FROM contact k WHERE k.child_id = c.id ORDER BY k.is_emergency DESC, k.created_at ASC LIMIT 1) AS payer
     FROM child_billing cb
     JOIN child c ON c.id = cb.child_id
     LEFT JOIN room r ON r.id = c.room_id
     WHERE cb.institute_id = ?
     ORDER BY cb.due_date DESC, cb.created_at DESC`,
    instituteId
  );
}

// Per-form response status counts for the submissions funnel.
export const FORM_RESPONSE_STATUSES = ["new", "viewed", "contacted", "completed", "archived"] as const;

export async function setFormResponseStatus(responseId: string, status: string): Promise<void> {
  await queryRun("UPDATE form_response SET status = ? WHERE id = ?", status, responseId);
}

export async function formResponseStatusCounts(formId: string): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const s of FORM_RESPONSE_STATUSES as readonly string[]) counts[s] = 0;
  try {
    const rows = await queryAll(
      `SELECT status, COUNT(*) AS c FROM form_response WHERE form_id = ? GROUP BY status`,
      formId
    );
    for (const r of rows) counts[String(r.status)] = Number(r.c ?? 0);
  } catch {}
  counts.total = Object.values(counts).reduce((a, b) => a + b, 0);
  return counts;
}

// Per-staff activity counts for the Performance tab (dropped-down staff).
// `from`/`to` are ISO date strings (optional) — when given, only activity on
// or between those days counts.
export async function staffActivity(staffId: string, opts: { from?: string; to?: string } = {}): Promise<Row> {
  const result: Record<string, number> = {
    posts: 0,
    media: 0,
    messages: 0,
    observations: 0,
    assessments: 0,
    twoYearChecks: 0,
    reports: 0,
    checkIns: 0,
    incidents: 0,
  };
  const from = opts.from ? `${opts.from} 00:00:00` : null;
  const to = opts.to ? `${opts.to} 23:59:59` : null;
  const range = (col: string) => {
    const parts: string[] = [];
    const args: string[] = [];
    if (from) { parts.push(`${col} >= ?`); args.push(from); }
    if (to) { parts.push(`${col} <= ?`); args.push(to); }
    return { sql: parts.length ? `AND ${parts.join(" AND ")}` : "", args };
  };
  try {
    const q = async (sql: string, arg: string, r: { sql: string; args: string[] }) =>
      Number((await queryGet(sql + r.sql, arg, ...r.args))?.c ?? 0);
    result.posts = await q("SELECT COUNT(*) c FROM newsfeed_post WHERE account_id = ?", staffId, range("created_at"));
    result.media = await q("SELECT COUNT(*) c FROM media WHERE account_id = ?", staffId, range("created_at"));
    result.messages =
      (await q("SELECT COUNT(*) c FROM message WHERE sender_account_id = ?", staffId, range("created_at"))) +
      (await q("SELECT COUNT(*) c FROM message WHERE recipient_account_id = ?", staffId, range("created_at")));

    const obsRange = range("recorded_at");
    // recorded_at can be null on legacy rows — fall back to created_at.
    const obsSql = (kindWhere: string) =>
      `SELECT COUNT(*) c FROM learning_observation WHERE account_id = ? ${kindWhere} ${obsRange.sql}`;
    result.observations = Number((await queryGet(obsSql(""), staffId, ...obsRange.args))?.c ?? 0);
    result.assessments = Number((await queryGet(obsSql("AND kind = 'assessment'"), staffId, ...obsRange.args))?.c ?? 0);
    result.twoYearChecks = Number(
      (await queryGet(obsSql("AND (LOWER(COALESCE(title,'')) LIKE '%2 year%' OR LOWER(COALESCE(body,'')) LIKE '%2 year%')"), staffId, ...obsRange.args))?.c ?? 0
    );
    result.reports = await q("SELECT COUNT(*) c FROM daily_report WHERE created_by_account_id = ?", staffId, range("created_at"));
    result.checkIns = await q("SELECT COUNT(*) c FROM check_in WHERE account_id = ?", staffId, range("created_at"));
    result.incidents = await q("SELECT COUNT(*) c FROM incident_report WHERE account_id = ?", staffId, range("created_at"));
  } catch {}
  return result;
}