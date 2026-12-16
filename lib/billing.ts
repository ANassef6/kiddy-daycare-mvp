// KID-244: the billing-configuration store (Finance/1, parent KID-243).
//
// Reads/writes the per-daycare subscription settings created by
// supabase/migrations/0027_daycare_billing.sql (mirrored in sqlite-schema.ts).
// All amounts are integers in Egyptian Pounds (EGP).
//
// KID-245: Finance/2 — the invoice engine lives in this module too (the
// configuration half and the billing half share the settings shape):
//   - a daycare's cycle starts the 1st of the month after signup (the signup
//     month is free) — first_cycle_start, written at creation;
//   - an invoice is generated when its cycle ends, due by the 5th of the
//     following month;
//   - the billed child count is the PEAK number of children active at any
//     point during the cycle (not the end-of-month count);
//   - KID-2435 pricing v3: the band is selected from the cycle's peak child
//     count and the configured band monthly amount is billed (Enterprise+ =
//     2,500 + 20/child above 120). There is no annual product: no annual
//     price, term, renewal or proration;
//   - founding cohort: the founding monthly rate for the first 12 months,
//     then the standard band amount from month 13. One step, no glide;
//     plus the configured pilot-fee credit on the first invoice;
//   - the legacy per-daycare flat/per-child columns no longer price an invoice;
//   - demo: no invoices at all;
//   - a failed payment gets a 7-day grace window (pricing_config
//     billing.grace_days). After it, the unpaid invoice is overdue and the
//     account becomes READ-ONLY (isInstituteReadOnly) — never disabled and
//     never deleted. Paying the last overdue invoice lifts the state;
//   - a cancellation takes effect at the end of the paid month: no later
//     cycle is billed, and access becomes read-only the next day;
//   - the operator can override an invoice's total (with a note) before
//     payment; paid invoices are locked.
//
// The engine is lazy: runBillingSweep() is invoked from the bootstrap pass
// (lib/bootstrap.ts), so no external scheduler is needed — the same pattern
// the KID-86 withdrawal sweep uses. It is idempotent (unique
// (institute_id, cycle_month)), so warm instances re-running it change
// nothing.
//
// The "signup month is free" rule lives in firstCycleStart: a new daycare's
// cycle starts on the 1st of the month AFTER signup. It is written at
// creation (and backfilled for pre-existing institutes at migration time,
// computed from created_at, never from "now") — the operator can shift the
// date afterwards like every other setting.

import { queryAll, queryGet, queryRun, uid, type Row } from "./db";
import {
  countFoundingClients,
  foundingTermIndex,
  getPricingBands,
  getPricingSettings,
  monthlyForBand,
  pilotCreditEligible,
  pricingBandForChildCount,
  type PricingBand,
  type PricingSettings,
} from "./pricing";

export type BillingPlan = "demo" | "monthly";

export const BILLING_PLANS: BillingPlan[] = ["demo", "monthly"];

/** The platform defaults — every create-daycare form field is prefilled and
 *  editable; a stored row that predates a new column reads these too. */
export const BILLING_DEFAULTS = {
  plan: "demo" as BillingPlan,
  monthlyRateEgp: 500,
  perChildRateEgp: 50,
  freeChildThreshold: 10,
  foundingClient: false,
  foundingStartedAt: "",
  pilotEndDate: "",
  cancelAt: "",
  bandKey: "",
};

export type DaycareBilling = {
  plan: BillingPlan;
  monthlyRateEgp: number;
  perChildRateEgp: number;
  freeChildThreshold: number;
  /** ISO date (YYYY-MM-DD) of the first billed month, or "" when the row has
   *  no stored cycle start — the UI then treats the signup month as free and
   *  the invoicing engine (Finance/2) falls back to institute.created_at. */
  firstCycleStart: string;
  /** KID-2434: founding-cohort enrolment and pilot dates (configuration only;
   *  the year-1 amount comes from the pricing band table). */
  foundingClient: boolean;
  foundingStartedAt: string;
  pilotEndDate: string;
  /** KID-2435 v3: last day of the paid month, or "" when the subscription is
   *  not cancelled. Cancellation takes effect the day after this date: the
   *  engine bills no later cycle and the account becomes read-only. */
  cancelAt: string;
  /** KID-2435: the operator-selected contracted band. "" keeps the automatic
   *  cycle-peak band selection; a set value pins the subscription to that band
   *  (used when an operator sells a band before the roster exists). */
  bandKey: string;
};

/** KID-2435 v3: one subscription per branch (pricing plan v3, rule 12). The
 *  branch row carries the plan, cycle, founding status, pilot dates and
 *  cancellation date; the invoice engine bills from these rows only. */
export type BranchBilling = DaycareBilling & {
  branchId: string;
  branchName: string;
  instituteId: string;
};

/** The 1st of the month after `date` (the signup month is free). Pure; also
 *  used by tests and the HTTP/input wiring of the billing page. */
export function nextMonthStart(date: Date): string {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1))
    .toISOString()
    .slice(0, 10);
}

/** KID-2435 v3: billing always starts on the 1st of a month. Accepts any
 *  stored date shape and returns "YYYY-MM-01" ("" when the value is not a
 *  date). Demo covers the gap between signing and that date, so the engine
 *  never prorates. */
export function monthStart(value: unknown): string {
  const iso = datePart(value);
  return iso ? `${iso.slice(0, 7)}-01` : "";
}

function mapPlan(raw: unknown): BillingPlan {
  const plan = String(raw ?? "");
  return (BILLING_PLANS as string[]).includes(plan) ? (plan as BillingPlan) : "demo";
}

function clampInt(v: unknown, fallback: number): number {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export function rowToBilling(row: Row): DaycareBilling {
  return {
    plan: mapPlan(row.plan),
    monthlyRateEgp: clampInt(row.monthly_rate_egp ?? row.monthlyRateEgp, BILLING_DEFAULTS.monthlyRateEgp),
    perChildRateEgp: clampInt(row.per_child_rate_egp ?? row.perChildRateEgp, BILLING_DEFAULTS.perChildRateEgp),
    freeChildThreshold: clampInt(row.free_child_threshold ?? row.freeChildThreshold, BILLING_DEFAULTS.freeChildThreshold),
    // KID-2435 v3: the first billed cycle always starts on the 1st and the
    // annual product is gone. datePart inside monthStart normalises Postgres
    // Date objects and SQLite text, so the staging "Thu Oct 01" bug cannot
    // return.
    firstCycleStart: monthStart(row.first_cycle_start ?? row.firstCycleStart),
    foundingClient: Number(row.founding_client ?? (row.foundingClient ? 1 : 0)) === 1,
    // Supabase returns DATE columns as Date objects: datePart normalises both
    // shapes (the staging-only "Thu Oct 01" bug, KID-2435).
    foundingStartedAt: datePart(row.founding_started_at ?? row.foundingStartedAt),
    pilotEndDate: datePart(row.pilot_end_date ?? row.pilotEndDate),
    cancelAt: datePart(row.cancel_at ?? row.cancelAt),
    bandKey: String(row.band_key ?? row.bandKey ?? ""),
  };
}

/** A daycare's billing settings. Reads the stored row; a daycare without one
 *  (brand new install, pre-migration data the backfill has not covered) gets
 *  the platform defaults — never a crash, never an unfinished read. */
export async function getDaycareBilling(instituteId: string): Promise<DaycareBilling> {
  const row = await queryGet("SELECT * FROM daycare_billing WHERE institute_id = ?", instituteId);
  if (row) return rowToBilling(row);
  const inst = await queryGet("SELECT created_at FROM institute WHERE id = ?", instituteId);
  const created = inst?.created_at ? new Date(String(inst.created_at)) : new Date();
  return {
    ...BILLING_DEFAULTS,
    firstCycleStart: Number.isNaN(created.getTime())
      ? nextMonthStart(new Date())
      : nextMonthStart(created),
  };
}

export function rowToBranchBilling(row: Row): BranchBilling {
  return {
    ...rowToBilling(row),
    branchId: String(row.branch_id ?? ""),
    branchName: String(row.branch_name ?? ""),
    instituteId: String(row.institute_id ?? ""),
  };
}

/** KID-2435 v3: ensure every institute has a branch and every branch has a
 *  subscription row. Older demo data (seed.ts wrote no branch) and institutes
 *  created before 0050 get a "Main" branch that copies the group settings.
 *  Idempotent: running it on every sweep changes nothing. */
export async function ensureBranchBillingRows(): Promise<void> {
  await queryRun(
    `INSERT INTO branch (id, institute_id, name)
     SELECT 'main-' || i.id, i.id, 'Main'
     FROM institute i
     WHERE NOT EXISTS (SELECT 1 FROM branch b WHERE b.institute_id = i.id)`
  );
  const missing = await queryAll(
    `SELECT br.id AS branch_id, br.institute_id, br.created_at,
            db.plan, db.monthly_rate_egp, db.per_child_rate_egp, db.free_child_threshold,
            db.first_cycle_start, db.founding_client, db.founding_started_at,
            db.pilot_end_date, db.cancel_at, db.band_key
     FROM branch br
     LEFT JOIN daycare_billing db ON db.institute_id = br.institute_id
     LEFT JOIN branch_billing bb ON bb.branch_id = br.id
     WHERE bb.branch_id IS NULL`
  );
  for (const row of missing) {
    const created = datePart(row.created_at);
    const firstCycle = monthStart(row.first_cycle_start) ||
      (created ? nextMonthStart(new Date(`${created}T00:00:00Z`)) : nextMonthStart(new Date()));
    const primary = await queryGet(
      `SELECT id FROM branch WHERE institute_id = ? ORDER BY created_at, id LIMIT 1`,
      String(row.institute_id)
    );
    // The institute's first branch inherits the group's founding status and
    // pilot dates. A later branch starts non-founding; enrollBranchInFounding
    // gives it the one new slot the founder approved when it is added.
    const isPrimary = String(primary?.id ?? "") === String(row.branch_id);
    await queryRun(
      `INSERT INTO branch_billing
         (branch_id, institute_id, plan, monthly_rate_egp, per_child_rate_egp,
          free_child_threshold, first_cycle_start, founding_client,
          founding_started_at, pilot_end_date, cancel_at, band_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (branch_id) DO NOTHING`,
      String(row.branch_id),
      String(row.institute_id),
      mapPlan(row.plan),
      clampInt(row.monthly_rate_egp, BILLING_DEFAULTS.monthlyRateEgp),
      clampInt(row.per_child_rate_egp, BILLING_DEFAULTS.perChildRateEgp),
      clampInt(row.free_child_threshold, BILLING_DEFAULTS.freeChildThreshold),
      firstCycle || null,
      isPrimary && Number(row.founding_client ?? 0) === 1 ? 1 : 0,
      isPrimary ? datePart(row.founding_started_at) || null : null,
      isPrimary ? datePart(row.pilot_end_date) || null : null,
      datePart(row.cancel_at) || null,
      String(row.band_key ?? "")
    );
  }
}

/** Every branch subscription of one daycare, in branch creation order. */
export async function listBranchBillings(instituteId: string): Promise<BranchBilling[]> {
  await ensureBranchBillingRows();
  const rows = await queryAll(
    `SELECT bb.*, br.name AS branch_name
     FROM branch_billing bb
     JOIN branch br ON br.id = bb.branch_id
     WHERE bb.institute_id = ?
     ORDER BY br.created_at, br.id`,
    instituteId
  );
  return rows.map(rowToBranchBilling);
}

export async function getBranchBilling(branchId: string): Promise<BranchBilling | undefined> {
  await ensureBranchBillingRows();
  const row = await queryGet(
    `SELECT bb.*, br.name AS branch_name
     FROM branch_billing bb
     JOIN branch br ON br.id = bb.branch_id
     WHERE bb.branch_id = ?`,
    branchId
  );
  return row ? rowToBranchBilling(row) : undefined;
}

/** Active children on one branch. Legacy rows (and the seed fixture) have a
 *  NULL branch_id; the institute's first branch counts those, so a daycare
 *  that never assigned a branch is still billed. */
export async function enrolledChildCountForBranch(
  instituteId: string,
  branchId: string,
  includeUnassigned = false
): Promise<number> {
  const row = includeUnassigned
    ? await queryGet(
        `SELECT COUNT(*) AS n FROM child
         WHERE institute_id = ? AND status = 'active' AND (branch_id = ? OR branch_id IS NULL)`,
        instituteId,
        branchId
      )
    : await queryGet(
        "SELECT COUNT(*) AS n FROM child WHERE institute_id = ? AND branch_id = ? AND status = 'active'",
        instituteId,
        branchId
      );
  return Number(row?.n ?? 0);
}

/** Legacy v1 preview helper, kept only for the historic KID-244 unit tests and
 *  old contract snapshots. The invoice engine (and the operator billing page)
 *  uses `cyclePricing`/the pricing_band configuration instead. */
export function cycleAmountEgp(b: DaycareBilling, childCount: number): number {
  if (b.plan === "demo") return 0;
  const extra = Math.max(0, Math.round(Number(childCount) || 0) - b.freeChildThreshold);
  return b.monthlyRateEgp + extra * b.perChildRateEgp;
}

/** The count the billing preview and the invoicing engine bill on: active
 *  children only (lib/sqlite-schema.ts line ~92 — withdrawn children never
 *  inflate the invoice). */
export async function enrolledChildCount(instituteId: string): Promise<number> {
  const row = await queryGet(
    "SELECT COUNT(*) AS n FROM child WHERE institute_id = ? AND status = 'active'",
    instituteId
  );
  return Number(row?.n ?? 0);
}

export type BillingPatch = Partial<{
  plan: BillingPlan;
  monthlyRateEgp: number;
  perChildRateEgp: number;
  freeChildThreshold: number;
  firstCycleStart: string;
  foundingClient: boolean;
  foundingStartedAt: string;
  pilotEndDate: string;
  cancelAt: string;
  /** KID-2435: "" keeps automatic cycle-peak band selection; any configured
   *  band key pins the subscription to that band. */
  bandKey: string;
  touchedAt: string;
}>;

const NUMERIC_FIELDS = [
  ["monthlyRateEgp", "monthly_rate_egp"],
  ["perChildRateEgp", "per_child_rate_egp"],
  ["freeChildThreshold", "free_child_threshold"],
] as const;

/** KID-2435: validate the operator-selected band. "" is valid (automatic
 *  cycle-peak selection); any other value must be a configured band key, so a
 *  malformed POST can never pin a subscription to a band that does not exist. */
async function normalizeBandKey(bandKey: unknown): Promise<string> {
  const key = String(bandKey ?? "").trim();
  if (!key) return "";
  const bands = await getPricingBands();
  if (!bands.some((b) => b.key === key)) throw new Error("billing-band-invalid");
  return key;
}

/** Writes (upserts) a daycare's billing settings. Validates up front — an
 *  unknown plan or a negative amount throws a named error the action surfaces
 *  as a friendly message; multi-field writes stay consistent because every
 *  accepted field lands in one statement. */
export async function updateDaycareBilling(instituteId: string, patch: BillingPatch): Promise<void> {
  if (patch.plan !== undefined && !(BILLING_PLANS as string[]).includes(patch.plan)) {
    throw new Error("billing-plan-invalid");
  }
  for (const [key, column] of NUMERIC_FIELDS) {
    const value = patch[key];
    if (value === undefined) continue;
    if (!Number.isFinite(Number(value)) || Number(value) < 0) throw new Error(`billing-${column}-invalid`);
  }
  // KID-2435 v3: billing starts on the 1st of a month. An operator who types
  // mid-month gets the 1st of that month, never a prorated cycle.
  let firstCycle = "";
  if (patch.firstCycleStart !== undefined) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(patch.firstCycleStart)) {
      throw new Error("billing-cycle-invalid");
    }
    firstCycle = monthStart(patch.firstCycleStart);
  }
  for (const [key, column] of [
    ["foundingStartedAt", "founding_started_at"],
    ["pilotEndDate", "pilot_end_date"],
    ["cancelAt", "cancel_at"],
  ] as const) {
    const value = patch[key];
    if (value !== undefined && value !== "" && !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      throw new Error(`billing-${column}-invalid`);
    }
  }
  const bandKey =
    patch.bandKey !== undefined ? await normalizeBandKey(patch.bandKey) : undefined;
  // KID-2435: the founding cohort cap is a data-layer rule, not just a label
  // on /platform/pricing. KID-2435 v3 counts BRANCH subscriptions: the group
  // write flags every branch that is not flagged yet, and those new slots
  // must fit under the cap. An already-flagged branch can still be edited.
  if (patch.foundingClient === true) {
    const [current, branches] = await Promise.all([
      queryGet(
        "SELECT founding_client FROM daycare_billing WHERE institute_id = ?",
        instituteId
      ),
      queryAll(
        "SELECT founding_client FROM branch_billing WHERE institute_id = ?",
        instituteId
      ),
    ]);
    if (branches.length > 0) {
      const newSlots = branches.filter((b) => Number(b.founding_client ?? 0) !== 1).length;
      if (newSlots > 0) {
        const [settings, signed] = await Promise.all([
          getPricingSettings(),
          countFoundingClients(),
        ]);
        if (signed + newSlots > settings.foundingCap) throw new Error("founding-cap-reached");
      }
    } else if (Number(current?.founding_client ?? 0) !== 1) {
      const [settings, signed] = await Promise.all([
        getPricingSettings(),
        countFoundingClients(),
      ]);
      if (signed >= settings.foundingCap) throw new Error("founding-cap-reached");
    }
  }
  const sets: string[] = [];
  const values: unknown[] = [];
  if (patch.plan !== undefined) {
    sets.push("plan = ?");
    values.push(patch.plan);
  }
  for (const [key, column] of NUMERIC_FIELDS) {
    if (patch[key] === undefined) continue;
    sets.push(`${column} = ?`);
    values.push(Math.round(Number(patch[key])));
  }
  if (patch.firstCycleStart !== undefined) {
    sets.push("first_cycle_start = ?");
    values.push(firstCycle);
  }
  if (patch.foundingClient !== undefined) {
    sets.push("founding_client = ?");
    values.push(patch.foundingClient ? 1 : 0);
  }
  if (patch.foundingStartedAt !== undefined) {
    sets.push("founding_started_at = ?");
    values.push(patch.foundingStartedAt || null);
  }
  if (patch.pilotEndDate !== undefined) {
    sets.push("pilot_end_date = ?");
    values.push(patch.pilotEndDate || null);
  }
  if (patch.cancelAt !== undefined) {
    sets.push("cancel_at = ?");
    values.push(patch.cancelAt || null);
  }
  if (bandKey !== undefined) {
    sets.push("band_key = ?");
    values.push(bandKey);
  }
  sets.push("updated_at = ?");
  values.push(patch.touchedAt ?? new Date().toISOString());
  const setCols = sets.map((s) => s.split(" = ")[0]!);
  const columns = ["institute_id", ...setCols];
  // One statement for both engines: INSERT ... ON CONFLICT covers SQLite and
  // Postgres alike, so a fresh row and an existing one follow the same path
  // and the two engines can never drift apart. The DO UPDATE branch repeats
  // the SET assignments, which is where the untouched values keep their raw
  // form (no read-modify-write, no lost update between read and write).
  const conflictCols = new Set(["institute_id", "updated_at"]);
  const updateSets = sets.filter((s) => !conflictCols.has(s.split(" = ")[0]!));
  if (updateSets.length === 0) updateSets.push("updated_at = excluded.updated_at");
  await queryRun(
    `INSERT INTO daycare_billing (${columns.join(", ")})
     VALUES (?, ${sets.map(() => "?").join(", ")})
     ON CONFLICT (institute_id) DO UPDATE SET ${updateSets.join(", ")}`,
    instituteId,
    ...values,
    ...values.filter((_, i) => !conflictCols.has(setCols[i]!)),
  );
  // KID-2435 v3: the group row is the default every branch copies. An edit
  // here reaches every existing branch subscription in the same statement,
  // so the owner portal and the invoice engine never disagree.
  const hasBranches = await queryGet(
    "SELECT 1 AS x FROM branch_billing WHERE institute_id = ? LIMIT 1",
    instituteId
  );
  if (hasBranches) {
    await queryRun(
      `UPDATE branch_billing SET ${sets.join(", ")} WHERE institute_id = ?`,
      ...values,
      instituteId
    );
  }
}

/** KID-2435 v3: write one branch subscription (the operator's per-branch
 *  surface). Validates and enforces the founding cap exactly like the group
 *  writer; the branch's own band and 12-month term come from this row. */
export async function updateBranchBilling(branchId: string, patch: BillingPatch): Promise<void> {
  await ensureBranchBillingRows();
  const branch = await queryGet(
    "SELECT id, institute_id, created_at FROM branch WHERE id = ?",
    branchId
  );
  if (!branch) throw new Error("billing-branch-not-found");
  if (patch.plan !== undefined && !(BILLING_PLANS as string[]).includes(patch.plan)) {
    throw new Error("billing-plan-invalid");
  }
  for (const [key, column] of NUMERIC_FIELDS) {
    const value = patch[key];
    if (value === undefined) continue;
    if (!Number.isFinite(Number(value)) || Number(value) < 0) throw new Error(`billing-${column}-invalid`);
  }
  let firstCycle = "";
  if (patch.firstCycleStart !== undefined) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(patch.firstCycleStart)) {
      throw new Error("billing-cycle-invalid");
    }
    firstCycle = monthStart(patch.firstCycleStart);
  }
  for (const [key, column] of [
    ["foundingStartedAt", "founding_started_at"],
    ["pilotEndDate", "pilot_end_date"],
    ["cancelAt", "cancel_at"],
  ] as const) {
    const value = patch[key];
    if (value !== undefined && value !== "" && !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      throw new Error(`billing-${column}-invalid`);
    }
  }
  const bandKey =
    patch.bandKey !== undefined ? await normalizeBandKey(patch.bandKey) : undefined;
  if (patch.foundingClient === true) {
    const current = await queryGet(
      "SELECT founding_client FROM branch_billing WHERE branch_id = ?",
      branchId
    );
    if (Number(current?.founding_client ?? 0) !== 1) {
      const [settings, signed] = await Promise.all([
        getPricingSettings(),
        countFoundingClients(),
      ]);
      if (signed >= settings.foundingCap) throw new Error("founding-cap-reached");
    }
  }
  const sets: string[] = [];
  const values: unknown[] = [];
  if (patch.plan !== undefined) {
    sets.push("plan = ?");
    values.push(patch.plan);
  }
  for (const [key, column] of NUMERIC_FIELDS) {
    if (patch[key] === undefined) continue;
    sets.push(`${column} = ?`);
    values.push(Math.round(Number(patch[key])));
  }
  if (patch.firstCycleStart !== undefined) {
    sets.push("first_cycle_start = ?");
    values.push(firstCycle || null);
  }
  if (patch.foundingClient !== undefined) {
    sets.push("founding_client = ?");
    values.push(patch.foundingClient ? 1 : 0);
  }
  if (patch.foundingStartedAt !== undefined) {
    sets.push("founding_started_at = ?");
    values.push(patch.foundingStartedAt || null);
  }
  if (patch.pilotEndDate !== undefined) {
    sets.push("pilot_end_date = ?");
    values.push(patch.pilotEndDate || null);
  }
  if (patch.cancelAt !== undefined) {
    sets.push("cancel_at = ?");
    values.push(patch.cancelAt || null);
  }
  if (bandKey !== undefined) {
    sets.push("band_key = ?");
    values.push(bandKey);
  }
  sets.push("updated_at = ?");
  values.push(patch.touchedAt ?? new Date().toISOString());
  const setCols = sets.map((s) => s.split(" = ")[0]!);
  // SQLite and Postgres both bind every placeholder, including the conflict
  // branch — so the update clause uses excluded.<column>, not the `?` sets.
  const updateSets = setCols
    .filter((c) => c !== "updated_at")
    .map((c) => `${c} = excluded.${c}`);
  if (updateSets.length === 0) updateSets.push("updated_at = excluded.updated_at");
  await queryRun(
    `INSERT INTO branch_billing (branch_id, institute_id, ${setCols.join(", ")})
     VALUES (?, ?, ${sets.map(() => "?").join(", ")})
     ON CONFLICT (branch_id) DO UPDATE SET ${updateSets.join(", ")}`,
    branchId,
    String(branch.institute_id),
    ...values
  );
  // The owner portal and the group preview read daycare_billing. Keep the
  // group row equal to the institute's first branch so a per-branch edit of
  // Main is visible there too; a later group edit still fans out to all.
  const primary = await queryGet(
    `SELECT id FROM branch WHERE institute_id = ? ORDER BY created_at, id LIMIT 1`,
    String(branch.institute_id)
  );
  if (String(primary?.id ?? "") === branchId) {
    await queryRun(
      `UPDATE daycare_billing SET ${sets.join(", ")} WHERE institute_id = ?`,
      ...values,
      String(branch.institute_id)
    );
  }
}

/** KID-2435 v3 (answered 19 Nov 2026): a new branch that joins a group that
 *  already has the founding status uses ONE new slot and gets the founding
 *  rate for 12 months from its own start. Called when a branch is added; a
 *  full cohort leaves the branch on the standard rate (the caller does not
 *  fail, because the branch itself is valid). */
export async function enrollBranchInFounding(branchId: string): Promise<void> {
  const branch = await getBranchBilling(branchId);
  if (!branch || branch.foundingClient) return;
  const group = await getDaycareBilling(branch.instituteId);
  if (!group.foundingClient) return;
  const [settings, signed] = await Promise.all([getPricingSettings(), countFoundingClients()]);
  if (signed >= settings.foundingCap) return;
  await queryRun(
    `UPDATE branch_billing
     SET founding_client = 1, founding_started_at = ?, pilot_end_date = NULL, updated_at = ?
     WHERE branch_id = ? AND founding_client = 0`,
    branch.firstCycleStart || null,
    new Date().toISOString(),
    branchId
  );
}

// ---------------------------------------------------------------------------
// KID-245: Finance/2 — the invoice engine (daycare_invoice, migration 0028)
// ---------------------------------------------------------------------------

export const INVOICE_STATUSES = ["pending", "paid", "overdue"] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

export type DaycareInvoice = {
  id: string;
  instituteId: string;
  /** KID-2435 v3: the branch subscription this invoice belongs to. */
  branchId: string;
  branchName: string;
  /** First month of the billed cycle, YYYY-MM (the month itself for monthly
   *  plans, the first month of a 12-month block for annual). */
  cycleMonth: string;
  plan: BillingPlan;
  maxActiveChildren: number;
  billableChildren: number;
  flatRateAmount: number;
  incrementalRate: number;
  incrementalAmount: number;
  totalAmount: number;
  /** KID-2435: pricing-v2 snapshot. The configured band and amounts used to
   *  compute this invoice, frozen at issue time so a later operator edit of
   *  /platform/pricing never rewrites an issued invoice. */
  bandKey: string;
  bandName: string;
  standardMonthlyEgp: number;
  standardAmountEgp: number;
  appliedMonthlyRateExact: number;
  appliedMonthlyRate: number;
  foundingApplied: boolean;
  foundingTermIndex: number;
  glideCapped: boolean;
  pilotCreditEgp: number;
  currency: string;
  /** YYYY-MM-DD — the 5th of the month after the cycle ends. */
  dueDate: string;
  status: InvoiceStatus;
  paidAt: string;
  manualAdjustment: string;
  /** KID-737: the owner's subscription-payment proof (see 0037). Nullable
   *  columns — invoices without a proof predate the upload flow. An upload
   *  never changes the status; the operator still marks the invoice paid. */
  paymentProofUrl: string;
  paymentProofUploadedAt: string;
  paymentReference: string;
  createdAt: string;
};

// ----- date/cycle helpers (pure; exported for tests and the UI) -----

const CYCLE_MONTH = /^\d{4}-\d{2}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}/;

export function isCycleMonth(value: unknown): value is string {
  return CYCLE_MONTH.test(String(value ?? ""));
}

/** Any stored timestamp value -> "YYYY-MM-DD" (UTC). The two engines return
 *  different shapes: pg hands back real Date objects, SQLite stores text —
 *  "YYYY-MM-DD HH:MM:SS" from datetime('now') or ISO from the application. */
export function datePart(value: unknown): string {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? "" : value.toISOString().slice(0, 10);
  const s = String(value ?? "");
  return ISO_DATE.test(s) ? s.slice(0, 10) : "";
}

function dayNumberOf(dateIso: string): number {
  const [y, m, d] = dateIso.slice(0, 10).split("-").map(Number);
  return Math.floor(Date.UTC(y, (m ?? 1) - 1, d ?? 1) / 86400000);
}

function dateOfDayNumber(day: number): string {
  return new Date(day * 86400000).toISOString().slice(0, 10);
}

/** Today's UTC date, YYYY-MM-DD. The whole engine works in UTC calendar
 *  dates so both engines (and the tests) measure the same "day". */
export function todayIso(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** "YYYY-MM" shifted by n months, always day 01. */
export function addCycleMonths(cycleMonth: string, months: number): string {
  if (!isCycleMonth(cycleMonth)) throw new Error(`cycle-month-invalid: ${cycleMonth}`);
  const [y, m] = cycleMonth.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + months, 1)).toISOString().slice(0, 7);
}

export function cycleStartDate(cycleMonth: string): string {
  if (!isCycleMonth(cycleMonth)) throw new Error(`cycle-month-invalid: ${cycleMonth}`);
  return `${cycleMonth}-01`;
}

/** The LAST day of a cycle month (the cycle's final billable day). */
export function cycleEndDate(cycleMonth: string): string {
  if (!isCycleMonth(cycleMonth)) throw new Error(`cycle-month-invalid: ${cycleMonth}`);
  const [y, m] = cycleMonth.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/** KID-245 due rule: the 5th of the month AFTER the cycle ends. */
export function dueDateForCycleEnd(cycleEndIso: string): string {
  const end = datePart(cycleEndIso);
  return `${addCycleMonths(end.slice(0, 7), 1)}-05`;
}

/** "YYYY-MM-DD" shifted by n days (UTC). */
export function addDaysIso(dateIso: string, days: number): string {
  const day = dayNumberOf(dateIso);
  return dateOfDayNumber(day + Math.round(Number(days) || 0));
}

/** KID-2435 v3: the last day of the payment grace window. An invoice is not
 *  treated as failed until this date has passed. `dueDate` + `graceDays`. */
export function graceEndDate(dueDateIso: string, graceDays: number): string {
  return addDaysIso(dueDateIso, Math.max(0, Math.round(Number(graceDays) || 0)));
}

/** The newest month whose cycle has fully ended STRICTLY before `today` —
 *  generation happens the day after the cycle closes, so the peak is never
 *  measured from a partially elapsed month. */
export function newestEndedCycleMonth(todayIsoStr: string): string {
  const firstOfMonth = new Date(Date.UTC(
    Number(todayIsoStr.slice(0, 4)),
    Number(todayIsoStr.slice(5, 7)) - 1,
    1
  ));
  return new Date(firstOfMonth.getTime() - 86400000).toISOString().slice(0, 7);
}

/** The cycle months a plan still needs invoices for, from the first billed
 *  month through every cycle that has already ended by `today`. Billing is
 *  monthly only (KID-2435 v3): one month per calendar month. */
export function pendingCycleMonths(
  plan: BillingPlan,
  firstCycleMonth: string,
  today: string
): string[] {
  const months: string[] = [];
  if (plan === "demo") return months;
  const newestEnded = newestEndedCycleMonth(today);
  if (newestEnded < firstCycleMonth) return [];
  for (let m = firstCycleMonth; m <= newestEnded; m = addCycleMonths(m, 1)) {
    months.push(m);
  }
  return months;
}

// ----- the amount formula (pure; KID-2435 pricing v2) -----

export type CyclePricing = {
  band: PricingBand;
  maxActiveChildren: number;
  billableChildren: number;
  /** The band's standard monthly price (Enterprise+ includes its overage). */
  standardMonthlyEgp: number;
  /** The standard amount for THIS cycle before founding: the band monthly
   *  price (including Enterprise+ overage). */
  standardAmountEgp: number;
  appliedMonthlyRateExact: number;
  appliedMonthlyRate: number;
  foundingApplied: boolean;
  foundingTermIndex: number;
  /** Retained for the invoice snapshot. Always false in v3: there is no
   *  glide cap, the founding rate steps to standard once at month 13. */
  glideCapped: boolean;
  flatRateAmount: number;
  incrementalRate: number;
  incrementalAmount: number;
  /** The amount due before any pilot credit (the credit is a generation-time
   *  adjustment, not part of the configured price). */
  grossAmount: number;
};

/** KID-2435: price one monthly billing cycle from the approved v3 bands and
 *  the founding-cohort policy.
 *
 *  - The band is selected from the cycle's measured peak child count (the
 *    founder's confirmed snapshot).
 *  - Standard monthly is the band amount; Enterprise+ adds 20 EGP per child
 *    above 120.
 *  - A founding client pays the founding monthly rate for the first 12
 *    months, then the standard band amount from month 13. One step, no glide.
 *  - There is no annual product; the engine never computes an annual amount.
 */
export function cyclePricing(params: {
  plan: BillingPlan;
  peakChildren: number;
  cycleMonth: string;
  billing: DaycareBilling;
  bands: PricingBand[];
  settings: PricingSettings;
  /** The founding rate already frozen by the first invoice of term 0. A
   *  founding client keeps the rate set at signing for months 1-12 even if
   *  the band grows; month 13 jumps to the standard band amount. */
  termRateExact?: number | null;
}): CyclePricing {
  const { plan, cycleMonth, billing, bands } = params;
  const maxActive = Math.max(0, Math.round(Number(params.peakChildren) || 0));
  // KID-2435: an operator-selected band pins the subscription. An empty
  // band_key keeps the approved automatic rule (the cycle peak selects it).
  const pinnedBand = billing.bandKey
    ? bands.find((b) => b.key === billing.bandKey)
    : undefined;
  const band = pinnedBand ?? pricingBandForChildCount(maxActive, bands);
  const standardMonthly = monthlyForBand(band, maxActive);
  const cycleStart = cycleStartDate(cycleMonth);
  const foundingStart = billing.foundingStartedAt || billing.firstCycleStart || "";
  const termIndex = foundingStart ? foundingTermIndex(foundingStart, cycleStart) : 0;
  const foundingYearOne = band.foundingMonthlyEgp;
  const foundingCandidate =
    plan !== "demo" && billing.foundingClient && foundingYearOne !== null;

  let exact = standardMonthly;
  if (foundingCandidate && termIndex === 0) {
    exact =
      params.termRateExact !== undefined && params.termRateExact !== null
        ? params.termRateExact
        : foundingYearOne;
  }

  const foundingApplied = foundingCandidate && termIndex === 0;
  const grossAmount = Math.round(exact);

  let billableChildren = 0;
  let flatRateAmount = grossAmount;
  let incrementalRate = 0;
  let incrementalAmount = 0;
  const atStandard = Math.abs(exact - standardMonthly) < 1e-9;
  if (band.maxChildren === null && band.perChildOverageEgp > 0 && atStandard) {
    const included = Math.max(0, band.minChildren - 1);
    billableChildren = Math.max(0, maxActive - included);
    flatRateAmount = band.monthlyEgp;
    incrementalRate = band.perChildOverageEgp;
    incrementalAmount = billableChildren * incrementalRate;
  } else if (band.maxChildren === null) {
    billableChildren = Math.max(0, maxActive - Math.max(0, band.minChildren - 1));
  }

  return {
    band,
    maxActiveChildren: maxActive,
    billableChildren,
    standardMonthlyEgp: standardMonthly,
    standardAmountEgp: standardMonthly,
    appliedMonthlyRateExact: exact,
    appliedMonthlyRate: Math.round(exact),
    foundingApplied,
    foundingTermIndex: termIndex,
    glideCapped: false,
    flatRateAmount,
    incrementalRate,
    incrementalAmount,
    grossAmount,
  };
}


// ----- peak measurement -----

/** KID-245: the PEAK number of children active at any point inside the cycle
 *  window, measured from the child table's own history: created_at (the
 *  registration) plus the withdrawal fields (status + last_date). A child
 *  withdrawn mid-cycle still counts for the days it was enrolled — the
 *  20-peak/15-end case bills 20. Overlap sweep: +1 at each child's first
 *  active day in the window and -1 the day after its last; the running
 *  total's maximum is the peak.
 *
 *  A withdrawn child with no recorded last_date is treated as active through
 *  the whole window (it was enrolled for at least part of it and the
 *  operator can override the total); a child withdrawn BEFORE the window
 *  never counts. */
export async function peakActiveChildren(
  instituteId: string,
  cycleStartIso: string,
  cycleEndIso: string,
  branchId?: string,
  includeUnassigned = false
): Promise<number> {
  let sql = "SELECT created_at, status, active, last_date FROM child WHERE institute_id = ?";
  const args: unknown[] = [instituteId];
  if (branchId) {
    // KID-2435 v3: a child counts on the branch it is enrolled in. The
    // institute's first branch also owns legacy rows with no branch_id.
    sql += includeUnassigned ? " AND (branch_id = ? OR branch_id IS NULL)" : " AND branch_id = ?";
    args.push(branchId);
  }
  const rows = await queryAll(sql, ...args);
  const startDay = dayNumberOf(cycleStartIso);
  const endDay = dayNumberOf(cycleEndIso);
  const events: Array<[number, number]> = [];
  for (const row of rows) {
    const registered = datePart(row.created_at);
    if (!registered) continue;
    const regDay = dayNumberOf(registered);
    if (regDay > endDay) continue; // enrolled after the cycle ended
    const withdrawn = String(row.status ?? "") === "withdrawn" || Number(row.active ?? 1) === 0;
    let fromDay = Math.max(regDay, startDay);
    let toDay = endDay;
    if (withdrawn) {
      const lastDate = datePart(row.last_date);
      if (!lastDate) {
        // Withdrawn with no recorded date: unknown leaving day, billed
        // through the window (conservative; overridable by the operator).
      } else {
        const lastDay = dayNumberOf(lastDate);
        if (lastDay < startDay) continue; // left before the cycle began
        toDay = Math.min(lastDay, endDay);
      }
    }
    if (fromDay > toDay) continue;
    events.push([fromDay, 1], [toDay + 1, -1]);
  }
  // Group by day: the count is only meaningful once EVERY delta for the day
  // is applied (+1 and -1 can share a day — one child's day-after-last is
  // another's first day).
  events.sort((a, b) => a[0] - b[0]);
  let running = 0;
  let peak = 0;
  for (let i = 0; i < events.length; ) {
    const day = events[i][0];
    for (; i < events.length && events[i][0] === day; i++) running += events[i][1];
    if (running > peak) peak = running;
  }
  return peak;
}

// ----- invoice rows -----

export function invoiceRowTo(row: Row): DaycareInvoice {
  const status = String(row.status ?? "pending");
  return {
    id: String(row.id ?? ""),
    instituteId: String(row.institute_id ?? ""),
    branchId: String(row.branch_id ?? ""),
    branchName: String(row.branch_name ?? ""),
    cycleMonth: String(row.cycle_month ?? ""),
    plan: mapPlan(row.plan),
    maxActiveChildren: clampInt(row.max_active_children, 0),
    billableChildren: clampInt(row.billable_children, 0),
    flatRateAmount: clampInt(row.flat_rate_amount, 0),
    incrementalRate: clampInt(row.incremental_rate, 0),
    incrementalAmount: clampInt(row.incremental_amount, 0),
    totalAmount: clampInt(row.total_amount, 0),
    bandKey: String(row.band_key ?? ""),
    bandName: String(row.band_name ?? ""),
    standardMonthlyEgp: clampInt(row.standard_monthly_egp, 0),
    standardAmountEgp: clampInt(row.standard_amount_egp, 0),
    appliedMonthlyRateExact: Number(row.applied_monthly_rate_exact ?? 0) || 0,
    appliedMonthlyRate: clampInt(row.applied_monthly_rate, 0),
    foundingApplied: Number(row.founding_applied ?? 0) === 1,
    foundingTermIndex: clampInt(row.founding_term_index, 0),
    glideCapped: Number(row.glide_capped ?? 0) === 1,
    pilotCreditEgp: clampInt(row.pilot_credit_egp, 0),
    currency: String(row.currency ?? "EGP"),
    dueDate: String(row.due_date ?? "").slice(0, 10),
    status: ((INVOICE_STATUSES as readonly string[]).includes(status) ? status : "pending") as InvoiceStatus,
    paidAt: row.paid_at instanceof Date ? row.paid_at.toISOString() : String(row.paid_at ?? ""),
    manualAdjustment: String(row.manual_adjustment ?? ""),
    paymentProofUrl: String(row.payment_proof_url ?? ""),
    paymentProofUploadedAt: row.payment_proof_uploaded_at instanceof Date
      ? row.payment_proof_uploaded_at.toISOString()
      : String(row.payment_proof_uploaded_at ?? ""),
    paymentReference: String(row.payment_reference ?? ""),
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at ?? ""),
  };
}

export async function getInvoice(invoiceId: string): Promise<DaycareInvoice | undefined> {
  const row = await queryGet("SELECT * FROM daycare_invoice WHERE id = ?", invoiceId);
  return row ? invoiceRowTo(row) : undefined;
}

/** One daycare's invoice history across all its branches, newest cycle first
 *  (the /platform list and the owner portal). */
export async function listInvoices(instituteId: string): Promise<DaycareInvoice[]> {
  const rows = await queryAll(
    `SELECT di.*, br.name AS branch_name
     FROM daycare_invoice di
     LEFT JOIN branch br ON br.id = di.branch_id
     WHERE di.institute_id = ?
     ORDER BY di.cycle_month DESC, br.name, di.id DESC`,
    instituteId
  );
  return rows.map(invoiceRowTo);
}

/** One branch subscription's invoice history (the engine's idempotence read). */
export async function listBranchInvoices(branchId: string): Promise<DaycareInvoice[]> {
  const rows = await queryAll(
    `SELECT di.*, br.name AS branch_name
     FROM daycare_invoice di
     LEFT JOIN branch br ON br.id = di.branch_id
     WHERE di.branch_id = ?
     ORDER BY di.cycle_month DESC, di.id DESC`,
    branchId
  );
  return rows.map(invoiceRowTo);
}

/** KID-245: an unpaid overdue invoice exists for this daycare — the data
 *  signature that distinguishes a billing block from a manual disable at the
 *  login gate (lib/actions.ts tenancyDisabledError). */
export async function hasOverdueInvoice(instituteId: string): Promise<boolean> {
  const row = await queryGet(
    "SELECT id FROM daycare_invoice WHERE institute_id = ? AND status = 'overdue' LIMIT 1",
    instituteId
  );
  return !!row;
}

// ----- generation -----

/** KID-2544: one invoice the sweep writes (or, on a dry run, would write)
 *  for a cycle that has ended. It carries the same snapshot the ledger INSERT
 *  stores plus the resolved daycare/branch names for the run report. */
export type InvoicePreview = {
  instituteId: string;
  daycareName: string;
  branchId: string;
  branchName: string;
  plan: BillingPlan;
  cycleMonth: string;
  /** The measured peak of active children during the cycle. */
  peakActiveChildren: number;
  billableChildren: number;
  flatRateAmount: number;
  incrementalRate: number;
  incrementalAmount: number;
  /** The band amount before the pilot credit. */
  grossAmount: number;
  pilotCreditEgp: number;
  totalAmount: number;
  currency: "EGP";
  dueDate: string;
  bandKey: string;
  bandName: string;
  standardMonthlyEgp: number;
  standardAmountEgp: number;
  appliedMonthlyRateExact: number;
  appliedMonthlyRate: number;
  foundingApplied: boolean;
  foundingTermIndex: number;
  glideCapped: boolean;
};

export type BillingSweepResult = {
  /** true when nothing was persisted: no invoice INSERT, no owner email,
   *  and no overdue enforcement. */
  dryRun: boolean;
  /** Invoices actually inserted (0 on a dry run). */
  generated: number;
  /** Invoices moved to overdue by this pass (0 on a dry run). */
  overdue: number;
  /** On a dry run, the pending invoices that WOULD cross into overdue now;
   *  0 on a real run (see `overdue`). */
  overdueWouldApply: number;
  /** The invoices written, or — on a dry run — the ones that would be. */
  invoices: InvoicePreview[];
};

/** Resolve every invoice the current date requires WITHOUT writing it. Pure
 *  read: branch billing rows, bands, existing ledger history, cycle peaks and
 *  pricing. `generateDueInvoices` persists the result; a dry-run sweep returns
 *  it as the report. The (branch_id, cycle_month) unique index still makes a
 *  real insert idempotent, so a concurrent warm instance cannot double-bill. */
async function planDueInvoices(now: Date): Promise<InvoicePreview[]> {
  const today = todayIso(now);
  await ensureBranchBillingRows();
  const [bands, pricingSettings] = await Promise.all([
    getPricingBands(),
    getPricingSettings(),
  ]);
  const configs = await queryAll(
    `SELECT bb.branch_id, bb.institute_id, bb.plan, bb.monthly_rate_egp,
            bb.per_child_rate_egp, bb.free_child_threshold, bb.first_cycle_start,
            bb.founding_client, bb.founding_started_at, bb.pilot_end_date,
            bb.cancel_at, bb.band_key,
            br.name AS branch_name,
            i.name AS institute_name,
            (SELECT b2.id FROM branch b2
              WHERE b2.institute_id = bb.institute_id
              ORDER BY b2.created_at, b2.id LIMIT 1) AS primary_branch_id
     FROM branch_billing bb
     JOIN branch br ON br.id = bb.branch_id
     JOIN institute i ON i.id = bb.institute_id`
  );
  const planned: InvoicePreview[] = [];
  for (const cfg of configs) {
    const billing = rowToBranchBilling(cfg);
    const branchId = billing.branchId;
    const instituteId = String(cfg.institute_id);
    const daycareName = String(cfg.institute_name ?? "");
    const branchName = String(cfg.branch_name ?? "");
    // Demo never bills (KID-244); a subscription without a first cycle cannot
    // define a billing calendar.
    if (billing.plan === "demo" || !billing.firstCycleStart || !branchId) continue;
    const firstMonth = billing.firstCycleStart.slice(0, 7);
    if (!isCycleMonth(firstMonth)) continue;
    const isPrimary = String(cfg.primary_branch_id ?? "") === branchId;

    const existing = (await listBranchInvoices(branchId)).sort((a, b) =>
      a.cycleMonth.localeCompare(b.cycleMonth)
    );
    const existingMonths = new Set(existing.map((i) => i.cycleMonth));
    // KID-2435 v3: cancellation covers the paid month only. A cycle that
    // starts AFTER `cancel_at` is never billed, so a cancelled subscription
    // stops at the end of the month it paid for.
    const missing = pendingCycleMonths(billing.plan, firstMonth, today)
      .filter((m) => !existingMonths.has(m))
      .filter((m) => !billing.cancelAt || cycleStartDate(m) <= billing.cancelAt);
    if (missing.length === 0) continue;

    // KID-2435 v3: the founding rate is fixed at the first invoice of term 0
    // and holds for months 1-12. Month 13 uses the standard band amount.
    let foundingYearOneRate: number | null = null;
    for (const invoice of existing) {
      if (invoice.foundingTermIndex === 0 && invoice.appliedMonthlyRateExact > 0) {
        foundingYearOneRate = invoice.appliedMonthlyRateExact;
        break;
      }
    }

    // KID-2435 pilot credit: 350 (configured) against the first invoice when
    // the branch signed within the configured window after pilot end. A
    // first invoice smaller than the credit carries the remainder to the NEXT
    // invoice only; after that it expires. The balance never goes negative.
    const creditEligible = pilotCreditEligible(
      billing.pilotEndDate,
      billing.foundingStartedAt || billing.firstCycleStart,
      pricingSettings.foundingPilotCreditDays
    );
    let creditRemaining = creditEligible
      ? Math.max(0, pricingSettings.foundingPilotFeeEgp)
      : 0;
    for (const invoice of existing.slice(0, 2)) {
      creditRemaining = Math.max(0, creditRemaining - invoice.pilotCreditEgp);
    }
    if (existing.length >= 2) creditRemaining = 0;
    let invoiceOrdinal = existing.length;
    let firstInvoiceCycle = existing[0]?.cycleMonth ?? "";

    for (const cycleMonth of missing) {
      const start = cycleStartDate(cycleMonth);
      const end = cycleEndDate(cycleMonth);
      const peak = await peakActiveChildren(instituteId, start, end, branchId, isPrimary);
      // Billing rule 12 (answered 19 Nov 2026): a branch with no active
      // children shows 0 — do not bill it until its first active child. No
      // zero-value invoice is written; the cycle is re-checked on the sweep
      // after the first child is enrolled.
      if (peak === 0) continue;
      const pricing = cyclePricing({
        plan: billing.plan,
        peakChildren: peak,
        cycleMonth,
        billing,
        bands,
        settings: pricingSettings,
        termRateExact: foundingYearOneRate,
      });
      if (pricing.foundingApplied && foundingYearOneRate === null) {
        foundingYearOneRate = pricing.appliedMonthlyRateExact;
      }

      if (!firstInvoiceCycle) firstInvoiceCycle = cycleMonth;
      const creditExpiryMonth = addCycleMonths(firstInvoiceCycle, 3);
      let pilotCredit = 0;
      if (
        creditRemaining > 0 &&
        invoiceOrdinal < 2 &&
        (invoiceOrdinal === 0 || cycleMonth <= creditExpiryMonth)
      ) {
        pilotCredit = Math.min(creditRemaining, pricing.grossAmount);
        creditRemaining -= pilotCredit;
      }
      if (invoiceOrdinal === 1) creditRemaining = 0;
      const totalAmount = Math.max(0, pricing.grossAmount - pilotCredit);
      const dueDate = dueDateForCycleEnd(end);

      planned.push({
        instituteId,
        daycareName,
        branchId,
        branchName,
        plan: billing.plan,
        cycleMonth,
        peakActiveChildren: pricing.maxActiveChildren,
        billableChildren: pricing.billableChildren,
        flatRateAmount: pricing.flatRateAmount,
        incrementalRate: pricing.incrementalRate,
        incrementalAmount: pricing.incrementalAmount,
        grossAmount: pricing.grossAmount,
        pilotCreditEgp: pilotCredit,
        totalAmount,
        currency: "EGP",
        dueDate,
        bandKey: pricing.band.key,
        bandName: pricing.band.name,
        standardMonthlyEgp: pricing.standardMonthlyEgp,
        standardAmountEgp: pricing.standardAmountEgp,
        appliedMonthlyRateExact: pricing.appliedMonthlyRateExact,
        appliedMonthlyRate: pricing.appliedMonthlyRate,
        foundingApplied: pricing.foundingApplied,
        foundingTermIndex: pricing.foundingTermIndex,
        glideCapped: pricing.glideCapped,
      });
      // A planned cycle counts as issued for the next cycle's credit/term
      // rules, exactly as a successful INSERT did before the split.
      invoiceOrdinal += 1;
    }
  }
  return planned;
}

/** Persist the planned invoices. Returns how many rows were actually inserted
 *  — the ON CONFLICT guard can turn a concurrent re-plan into a no-op. */
async function persistPlannedInvoices(planned: InvoicePreview[]): Promise<number> {
  let generated = 0;
  for (const invoice of planned) {
    const res = await queryRun(
      `INSERT INTO daycare_invoice
         (id, institute_id, branch_id, cycle_month, plan, max_active_children,
          billable_children, flat_rate_amount, incremental_rate, incremental_amount,
          total_amount, currency, due_date, status, band_key, band_name,
          standard_monthly_egp, standard_amount_egp, applied_monthly_rate_exact,
          applied_monthly_rate, founding_applied, founding_term_index,
          glide_capped, pilot_credit_egp)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'EGP', ?, 'pending',
               ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (branch_id, cycle_month) DO NOTHING`,
      uid(),
      invoice.instituteId,
      invoice.branchId,
      invoice.cycleMonth,
      invoice.plan,
      invoice.peakActiveChildren,
      invoice.billableChildren,
      invoice.flatRateAmount,
      invoice.incrementalRate,
      invoice.incrementalAmount,
      invoice.totalAmount,
      invoice.dueDate,
      invoice.bandKey,
      invoice.bandName,
      invoice.standardMonthlyEgp,
      invoice.standardAmountEgp,
      invoice.appliedMonthlyRateExact,
      invoice.appliedMonthlyRate,
      invoice.foundingApplied ? 1 : 0,
      invoice.foundingTermIndex,
      invoice.glideCapped ? 1 : 0,
      invoice.pilotCreditEgp
    );
    if (res.rowCount > 0) {
      generated += 1;
      // KID-246: the creation notification — the in-app slice is derived by
      // recentActivityFeed (ownerBillingFeedForInstance, lib/store.ts) from
      // the ledger itself; email is this one best-effort, pref-honoring
      // attempt through the existing Supabase GoTrue path (no SMTP).
      await emailInvoiceOwners(invoice.instituteId, invoice.daycareName, {
        cycleMonth: invoice.cycleMonth,
        totalAmount: invoice.totalAmount,
        currency: invoice.currency,
        dueDate: invoice.dueDate,
      });
    }
  }
  return generated;
}

/** Every invoice the current date requires but the ledger does not have yet.
 *  Idempotent: the (branch_id, cycle_month) unique index turns a re-run
 *  (another warm instance, a retry) into a no-op. Returns the count of
 *  invoices actually inserted.
 *
 *  KID-2435 v3: the BRANCH is the subscription record. Each branch resolves
 *  its own band from its own cycle peak and is invoiced separately. A branch
 *  with no active children is billed 0 — it is not invoiced until its first
 *  active child. The amount comes from the operator-editable bands and
 *  founding-cohort policy, never from the legacy per-daycare columns. */
export async function generateDueInvoices(now: Date = new Date()): Promise<number> {
  return persistPlannedInvoices(await planDueInvoices(now));
}

/** KID-246: best-effort creation email to the daycare's owner accounts. The
 *  owner logins are the `role = 'owner'` accounts linked through
 *  account.staff_id (the shape createDaycare/seedDemo write). Each owner's
 *  "billing"/"email" notification preference is honored: a stored disabled
 *  pref skips their email; the in-app feed never depends on this. Never
 *  throws — a mail-path failure is logged loudly, never silent, and never
 *  breaks the ledger write that already happened. */
async function emailInvoiceOwners(
  instituteId: string,
  daycareName: string,
  invoice: { cycleMonth: string; totalAmount: number; currency: string; dueDate: string }
): Promise<void> {
  try {
    const owners = await queryAll(
      `SELECT a.id, a.email
       FROM account a
       JOIN staff s ON s.id = a.staff_id
       WHERE s.institute_id = ? AND a.role = 'owner' AND trim(a.email) <> ''`,
      instituteId
    );
    const { notifyInvoiceOwner } = await import("./invoice-notify");
    for (const o of owners) {
      const ownerEmail = String(o.email ?? "").trim();
      if (!ownerEmail) continue;
      const pref = await queryGet(
        "SELECT enabled FROM notification_pref WHERE account_id = ? AND activity = 'billing' AND channel = 'email'",
        String(o.id)
      );
      if (pref && Number(pref.enabled) === 0) continue;
      await notifyInvoiceOwner({ daycareName, ownerEmail, ...invoice });
    }
  } catch (err) {
    // Best-effort by contract (lib/invoice-notify.ts) — this catch only
    // guards against unexpected errors in the resolution queries themselves.
    console.error(`KID-246: owner invoice email for ${instituteId} failed:`, err);
  }
}

// ----- enforcement, payment, overrides -----

/** KID-245 + KID-2435 v3 enforcement: every pending invoice whose due date
 *  plus the configured grace window has passed becomes overdue. The account
 *  then becomes READ-ONLY (billing rule 9) — never disabled, never deleted.
 *  Returns how many invoices crossed into overdue in this pass. Idempotent:
 *  an already-overdue invoice is not rewritten. */
export async function applyOverdueEnforcement(now: Date = new Date()): Promise<number> {
  const today = todayIso(now);
  // KID-2435 v3: a failed payment gets the configured grace window (default
  // 7 days) before the invoice becomes overdue and the account turns
  // read-only. Data is never deleted; access is only restricted, never wiped.
  const { billingGraceDays } = await getPricingSettings();
  const graceCutoff = addDaysIso(today, -Math.max(0, billingGraceDays));
  const res = await queryRun(
    "UPDATE daycare_invoice SET status = 'overdue' WHERE status = 'pending' AND due_date < ?",
    graceCutoff
  );
  return res.rowCount;
}

/** KID-2544: the read-only twin of applyOverdueEnforcement — how many pending
 *  invoices WOULD become overdue at `now`, without writing any status. A dry
 *  run reports this so the operator sees the overdue effect it is skipping. */
export async function countOverdueWouldApply(now: Date = new Date()): Promise<number> {
  const { billingGraceDays } = await getPricingSettings();
  const graceCutoff = addDaysIso(todayIso(now), -Math.max(0, billingGraceDays));
  const row = await queryGet(
    "SELECT COUNT(*) AS c FROM daycare_invoice WHERE status = 'pending' AND due_date < ?",
    graceCutoff
  );
  return Number(row?.c ?? 0);
}

/** KID-2435 v3: true when the daycare's subscription is in its read-only
 *  state — an unpaid invoice past the grace window, or a cancellation whose
 *  paid month has ended. Data stays available; every write is refused.
 *  Billing no longer disables the institute, so this is the single source of
 *  truth for the read-only state (login and the write gate both use it). */
export async function isInstituteReadOnly(
  instituteId: string,
  now: Date = new Date()
): Promise<boolean> {
  // KID-2552: a Demo center past `demo.trial_days` is expired — the same
  // read-only state as a failed payment. Data is never deleted.
  const { isDemoTrialExpired } = await import("./plan-limits");
  if (await isDemoTrialExpired(instituteId, now)) return true;
  if (await hasOverdueInvoice(instituteId)) return true;
  const today = todayIso(now);
  // KID-2435 v3: cancellation is per branch. If every billed branch is past
  // its own paid month, the group has no active subscription and turns
  // read-only. Cancelling one branch of a multi-branch group leaves the
  // other branches (and the account) writable.
  const branches = (await listBranchBillings(instituteId)).filter((b) => b.plan === "monthly");
  if (branches.length > 0) {
    return branches.every((b) => !!b.cancelAt && today > b.cancelAt);
  }
  const billing = await getDaycareBilling(instituteId);
  return !!billing.cancelAt && today > billing.cancelAt;
}

/** The account-level read-only check used by the server-action write gate.
 *  Read-only when any institute the account belongs to is read-only. */
export async function isAccountReadOnly(
  accountId: string,
  now: Date = new Date()
): Promise<boolean> {
  const rows = await queryAll(
    `SELECT DISTINCT i.id
     FROM institute i
     JOIN staff s ON s.institute_id = i.id
     JOIN account a ON a.staff_id = s.id
     WHERE a.id = ?
     UNION
     SELECT DISTINCT i.id
     FROM institute i
     JOIN child c ON c.institute_id = i.id
     JOIN family_member fm ON fm.child_id = c.id
     WHERE fm.account_id = ?`,
    accountId,
    accountId
  );
  for (const row of rows) {
    if (await isInstituteReadOnly(String(row.id), now)) return true;
  }
  return false;
}

/** KID-245: mark an invoice paid. Flips the invoice to `paid` (paid_at). The
 *  read-only state lifts automatically once no OTHER unpaid overdue invoice
 *  remains (isInstituteReadOnly reads the ledger). Billing never flips
 *  institute.active, so paying an invoice can never undo a manual disable.
 *  Marking an already-paid invoice paid again is a no-op. */
export async function markInvoicePaid(
  invoiceId: string,
  opts: { paidAt?: string } = {}
): Promise<void> {
  const row = await queryGet("SELECT * FROM daycare_invoice WHERE id = ?", invoiceId);
  if (!row) throw new Error("invoice-not-found");
  if (String(row.status) === "paid") return;
  const paidAt = opts.paidAt ?? new Date().toISOString();
  await queryRun(
    "UPDATE daycare_invoice SET status = 'paid', paid_at = ? WHERE id = ?",
    paidAt,
    invoiceId
  );
}

/** KID-245: the operator's manual override of an invoice's payable amount
 *  (with an explanatory note) — allowed only BEFORE payment; a paid invoice
 *  is locked. The formula fields keep their snapshot; only total_amount and
 *  manual_adjustment move. */
export async function updateInvoiceAmount(
  invoiceId: string,
  patch: { totalAmountEgp?: number; note?: string }
): Promise<void> {
  const row = await queryGet("SELECT * FROM daycare_invoice WHERE id = ?", invoiceId);
  if (!row) throw new Error("invoice-not-found");
  if (String(row.status) === "paid") throw new Error("invoice-paid-locked");
  if (patch.totalAmountEgp !== undefined) {
    const n = Number(patch.totalAmountEgp);
    if (!Number.isFinite(n) || n < 0) throw new Error("invoice-total-invalid");
    await queryRun(
      "UPDATE daycare_invoice SET total_amount = ? WHERE id = ?",
      Math.round(n),
      invoiceId
    );
  }
  if (patch.note !== undefined) {
    await queryRun(
      "UPDATE daycare_invoice SET manual_adjustment = ? WHERE id = ?",
      String(patch.note).trim() || null,
      invoiceId
    );
  }
}

// ---- KID-737: the daycare owner's subscription-payment proof ----
// The caller (uploadDaycareInvoiceProofAction, lib/actions.ts) already
// authorized the owner and uploaded the file to Storage; this writer replaces
// whatever proof the invoice carried before (the three columns always move
// together — one "current proof" snapshot per row, so a re-upload can never
// leave a stale URL/date/reference triple behind). It NEVER touches the
// status column: the operator stays the only status writer, and the proof
// stays visible after the invoice is paid for history.
export async function setDaycareInvoicePaymentProof(
  invoiceId: string,
  patch: { proofUrl: string; proofUploadedAt: string; reference: string | null }
): Promise<void> {
  await queryRun(
    `UPDATE daycare_invoice
     SET payment_proof_url = ?, payment_proof_uploaded_at = ?, payment_reference = ?
     WHERE id = ?`,
    patch.proofUrl,
    patch.proofUploadedAt,
    patch.reference,
    invoiceId
  );
}

/** The one entry point the bootstrap pass calls (lib/bootstrap.ts): generate
 *  the invoices the date requires, then enforce the overdue rule. Failures
 *  are the caller's concern — the sweep itself throws loudly.
 *
 *  KID-2544: `{ dryRun: true }` computes and returns the same invoices (with
 *  real cycle peaks and amounts) but writes nothing — no daycare_invoice row,
 *  no owner email, and no overdue enforcement. It is the manual-trigger report
 *  path; the default (`dryRun` omitted/false) is unchanged. */
export async function runBillingSweep(
  now: Date = new Date(),
  opts: { dryRun?: boolean } = {}
): Promise<BillingSweepResult> {
  const invoices = await planDueInvoices(now);
  if (opts.dryRun) {
    const overdueWouldApply = await countOverdueWouldApply(now);
    return { dryRun: true, generated: 0, overdue: 0, overdueWouldApply, invoices };
  }
  const generated = await persistPlannedInvoices(invoices);
  const overdue = await applyOverdueEnforcement(now);
  return { dryRun: false, generated, overdue, overdueWouldApply: 0, invoices };
}
