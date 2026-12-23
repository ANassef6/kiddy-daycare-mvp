import crypto from "crypto";
import { NextResponse } from "next/server";
import { runBillingSweep } from "@/lib/billing";

// KID-2544: externally-triggerable manual billing run. The lazy bootstrap
// sweep (lib/bootstrap.ts) still runs on its own; this route lets the monthly
// routine (or an operator/API trigger) fire the sweep explicitly.
//
// The request is authenticated with the same shared cron secret as the
// attendance sweep (`Authorization: Bearer $CRON_SECRET`, timing-safe). When
// CRON_SECRET is unset the route fails closed.
//
// `dryRun` (GET `?dryRun=1` or POST `{"dryRun": true}`) reports the daycares,
// plans, cycles, real child peaks and the invoice amounts that WOULD be
// written, but persists nothing: no daycare_invoice INSERT, no owner email,
// and no overdue enforcement. Without the flag the real sweep runs exactly as
// the bootstrap pass does.
export const dynamic = "force-dynamic";

function cronAuthorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET ?? "";
  const header = request.headers.get("authorization") ?? "";
  const presented = crypto.createHash("sha256").update(header).digest();
  const expected = crypto.createHash("sha256").update(`Bearer ${secret}`).digest();
  return secret !== "" && crypto.timingSafeEqual(presented, expected);
}

function truthy(value: unknown): boolean {
  if (value === true || value === 1) return true;
  return ["1", "true", "yes"].includes(String(value ?? "").toLowerCase());
}

async function requestedDryRun(request: Request): Promise<boolean> {
  if (request.method === "GET") {
    return truthy(new URL(request.url).searchParams.get("dryRun"));
  }
  try {
    const body = (await request.json()) as { dryRun?: unknown } | null;
    return truthy(body?.dryRun);
  } catch {
    return false;
  }
}

async function handle(request: Request): Promise<NextResponse> {
  if (!cronAuthorized(request)) {
    if (!process.env.CRON_SECRET) {
      console.error(
        "KID-2544 billing sweep: CRON_SECRET is not configured, so the billing trigger rejects every request. " +
        "Set CRON_SECRET in the deploy environment and send `Authorization: Bearer <CRON_SECRET>`."
      );
    } else {
      console.error("KID-2544 billing sweep: unauthorized request rejected (no request details logged).");
    }
    return NextResponse.json({ ok: false, error: { code: "unauthorized", message: "Unauthorized" } }, { status: 401 });
  }

  const dryRun = await requestedDryRun(request);
  const result = await runBillingSweep(new Date(), { dryRun });
  console.log(
    `billing sweep: dryRun=${result.dryRun} generated=${result.generated} overdue=${result.overdue} ` +
      `wouldGenerate=${result.invoices.length} overdueWouldApply=${result.overdueWouldApply}`
  );
  return NextResponse.json({ ok: true, ...result });
}

export const GET = handle;
export const POST = handle;
