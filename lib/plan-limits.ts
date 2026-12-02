// KID-2552: the single plan-limit helper behind the Demo hard caps
// (pricing plan v3 section 2, section 5 rules 5 and 10):
//   * Demo room cap    — `demo.room_limit`   (default 1)
//   * Demo child cap   — `demo.child_limit`  (default 20)
//   * Demo trial       — `demo.trial_days`   (default 30), then read-only
//   * Demo bus tracking — `demo.bus_tracking` (default off; paid bands always on)
//
// Every value is read from the admin-editable pricing settings at call time,
// so an operator change on /platform/pricing takes effect without a deploy.
// Paid plans are never capacity-limited: the band is a price, not a cap.
//
// This module must stay free of imports from lib/store.ts and lib/billing.ts
// (both directions would cycle); it reads the tables it needs directly.

import { queryAll, queryGet } from "./db";
import { getPricingSettings } from "./pricing";
import { DEFAULT_CENTER_TIMEZONE, normalizeTimeZone } from "./timezone";

export type PlanLimitCode =
  | "demo_room_limit"
  | "demo_child_limit"
  | "demo_trial_expired"
  | "demo_bus_disabled";

export class PlanLimitError extends Error {
  code: PlanLimitCode;
  limit: number | null;

  constructor(code: PlanLimitCode, message: string, limit: number | null = null) {
    super(message);
    this.name = "PlanLimitError";
    this.code = code;
    this.limit = limit;
  }
}

export type DemoState = {
  /** True when every subscription row for this institute is the Demo plan. */
  isDemo: boolean;
  /** KID-2554: the operator lifted the Demo enforcement for this institute
   *  (institute.demo_exempt). The tenant still resolves as Demo for billing
   *  and reporting, but none of the four limits below apply. */
  demoExempt: boolean;
  roomLimit: number;
  childLimit: number;
  trialDays: number;
  /** Resolved bus-tracking entitlement: paid bands always on; Demo follows
   *  the `demo.bus_tracking` setting. */
  busTrackingAllowed: boolean;
  /** ISO date (center-local) the trial ends; "" when paid or unknown start. */
  trialEndsOn: string;
  trialExpired: boolean;
};

/** Pure trial math so tests can pin day 30 vs day 31. The creation day is
 *  day 1: `demoTrialDays = 30` keeps the account writable through day 30 and
 *  read-only from day 31 on. */
export function demoTrialElapsedDays(trialStartIso: string, todayIsoStr: string): number {
  const start = /^(\d{4})-(\d{2})-(\d{2})/.exec(trialStartIso);
  const today = /^(\d{4})-(\d{2})-(\d{2})/.exec(todayIsoStr);
  if (!start || !today) return 0;
  const a = Date.UTC(Number(start[1]), Number(start[2]) - 1, Number(start[3]));
  const b = Date.UTC(Number(today[1]), Number(today[2]) - 1, Number(today[3]));
  return Math.round((b - a) / 86400000);
}

export function demoTrialEndsOn(trialStartIso: string, trialDays: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(trialStartIso);
  if (!m || trialDays < 0) return "";
  // Inclusive last day: creation day counts as day 1.
  const end = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  end.setUTCDate(end.getUTCDate() + Math.max(0, trialDays - 1));
  return end.toISOString().slice(0, 10);
}

function isoDateOf(value: unknown): string {
  const s = String(value ?? "");
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  return m ? m[1] : "";
}

async function centerTodayIso(instituteId: string, now: Date): Promise<string> {
  const inst = await queryGet("SELECT timezone FROM institute WHERE id = ?", instituteId);
  const timeZone = normalizeTimeZone(String(inst?.timezone ?? "") || DEFAULT_CENTER_TIMEZONE);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  // en-CA yields YYYY-MM-DD directly.
  return parts;
}

/** Resolves the plan shape for one institute. Paid when any branch
 *  subscription is on a paid plan; Demo only when every subscription is Demo
 *  (and the fallback group row agrees). */
export async function resolveDemoState(
  instituteId: string,
  now: Date = new Date()
): Promise<DemoState> {
  const settings = await getPricingSettings();
  const branchRows = await queryAll(
    "SELECT plan FROM branch_billing WHERE institute_id = ?",
    instituteId
  );
  let isDemo: boolean;
  if (branchRows.length > 0) {
    isDemo = branchRows.every((r) => String(r.plan ?? "demo") === "demo");
  } else {
    const group = await queryGet("SELECT plan FROM daycare_billing WHERE institute_id = ?", instituteId);
    isDemo = !group || String(group.plan ?? "demo") === "demo";
  }

  // Trial start = account creation (the earliest branch creation; the group
  // row is the fallback). Pricing plan v3: "30 days from account creation".
  const startRow = await queryGet(
    `SELECT MIN(created_at) AS trial_start FROM branch WHERE institute_id = ?`,
    instituteId
  );
  let trialStart = isoDateOf(startRow?.trial_start);
  if (!trialStart) {
    const inst = await queryGet("SELECT created_at FROM institute WHERE id = ?", instituteId);
    trialStart = isoDateOf(inst?.created_at);
  }

  const trialEndsOn = trialStart ? demoTrialEndsOn(trialStart, settings.demoTrialDays) : "";
  // KID-2554: an operator-managed exemption lifts the Demo enforcement for
  // this institute (institute.demo_exempt). The tenant stays Demo for billing
  // and reporting; the trial read-only state, the room/child caps and the bus
  // gate simply do not apply. Column absent (older deploys) means not exempt.
  const exemptRow = await queryGet(
    "SELECT demo_exempt FROM institute WHERE id = ?",
    instituteId
  );
  const demoExempt = Number(exemptRow?.demo_exempt ?? 0) === 1;
  const trialExpired =
    isDemo &&
    !demoExempt &&
    !!trialEndsOn &&
    demoTrialElapsedDays(trialStart, await centerTodayIso(instituteId, now)) >= settings.demoTrialDays;

  return {
    isDemo,
    demoExempt,
    roomLimit: settings.demoRoomLimit,
    childLimit: settings.demoChildLimit,
    trialDays: settings.demoTrialDays,
    busTrackingAllowed: !isDemo || demoExempt || settings.demoBusTracking,
    trialEndsOn,
    trialExpired,
  };
}

/** Room-cap gate for the data layer. Throws `PlanLimitError("demo_room_limit")`
 *  when a Demo center already used its room budget. `bypass` exists only for
 *  the internal demo seed (lib/seed.ts), never for a user path. */
export async function assertDemoRoomAllowed(
  instituteId: string,
  opts: { bypass?: boolean } = {}
): Promise<void> {
  if (opts.bypass) return;
  const state = await resolveDemoState(instituteId);
  if (!state.isDemo || state.demoExempt) return;
  const row = await queryGet(
    "SELECT COUNT(*) AS n FROM room WHERE institute_id = ?",
    instituteId
  );
  const count = Number(row?.n ?? 0);
  if (count >= state.roomLimit) {
    throw new PlanLimitError(
      "demo_room_limit",
      `Demo plan allows ${state.roomLimit} room(s); this center already has ${count}.`,
      state.roomLimit
    );
  }
}

/** Child-cap gate for the data layer. `additional` covers one transaction
 *  creating several children (bulk upload). */
export async function assertDemoChildAllowed(
  instituteId: string,
  additional: number = 1,
  opts: { bypass?: boolean } = {}
): Promise<void> {
  if (opts.bypass) return;
  const state = await resolveDemoState(instituteId);
  if (!state.isDemo || state.demoExempt) return;
  const row = await queryGet(
    "SELECT COUNT(*) AS n FROM child WHERE institute_id = ? AND active = 1",
    instituteId
  );
  const count = Number(row?.n ?? 0);
  if (count + Math.max(0, additional) > state.childLimit) {
    throw new PlanLimitError(
      "demo_child_limit",
      `Demo plan allows ${state.childLimit} children; this center already has ${count}.`,
      state.childLimit
    );
  }
}

/** Bus-tracking gate for the data layer. Demo centers need the
 *  `demo.bus_tracking` setting; every paid band is always entitled. */
export async function assertDemoBusAllowed(instituteId: string): Promise<void> {
  const state = await resolveDemoState(instituteId);
  if (state.busTrackingAllowed) return;
  throw new PlanLimitError(
    "demo_bus_disabled",
    "Bus tracking is not included in the Demo plan.",
    null
  );
}

/** Boolean form for pages that hide the bus controls instead of catching. */
export async function demoBusTrackingAllowed(instituteId: string): Promise<boolean> {
  const state = await resolveDemoState(instituteId);
  return state.busTrackingAllowed;
}

/** Trial-expiry gate for the read-only state (lib/billing.ts). A Demo center
 *  past `demo.trial_days` is expired; data is kept, writes are refused. */
export async function isDemoTrialExpired(
  instituteId: string,
  now: Date = new Date()
): Promise<boolean> {
  const state = await resolveDemoState(instituteId, now);
  return state.trialExpired;
}
