import crypto from "crypto";
import { NextResponse } from "next/server";
import { queryAll } from "@/lib/db";
import { runFeeReminderSweep, runAttendanceExceptionSweep } from "@/lib/reminders";
import { getCenterSchedule } from "@/lib/store";
import { zonedDateKey } from "@/lib/timezone";

// KID-2644: externally-triggerable reminder sweep, same auth shape as the
// KID-55/KID-1175 attendance sweep (timing-safe `Authorization: Bearer
// $CRON_SECRET`; unset secret fails closed). A scheduler can call this as
// often as every minute — both inner sweeps are idempotent:
//   - fee reminders dedupe on `fee-rem-<billingId>-<stage>` refs
//   - attendance exceptions dedupe on `att-rem-<childId>-<day>` refs
// so a repeated call never re-notifies. Quiet sweeps log nothing.
export const dynamic = "force-dynamic";

function cronAuthorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET ?? "";
  const header = request.headers.get("authorization") ?? "";
  const presented = crypto.createHash("sha256").update(header).digest();
  const expected = crypto.createHash("sha256").update(`Bearer ${secret}`).digest();
  return secret !== "" && crypto.timingSafeEqual(presented, expected);
}

export async function GET(request: Request) {
  if (!cronAuthorized(request)) {
    if (!process.env.CRON_SECRET) {
      console.error(
        "KID-2644 reminder sweep: CRON_SECRET is not configured, so the endpoint rejects every request. " +
        "Set it in the deploy environment and configure the scheduler to send `Authorization: Bearer <CRON_SECRET>`."
      );
    } else {
      console.error("KID-2644 reminder sweep: unauthorized request rejected (no request details logged).");
    }
    return NextResponse.json({ ok: false }, { status: 401 });
  }
  const rows = await queryAll("SELECT id FROM institute ORDER BY created_at, id");
  for (const row of rows) {
    const instituteId = String(row.id);
    try {
      const { timeZone } = await getCenterSchedule(instituteId);
      const now = new Date();
      const today = zonedDateKey(now, timeZone);
      const fee = await runFeeReminderSweep(instituteId, today, now);
      const attendance = await runAttendanceExceptionSweep(instituteId, now);
      if (fee.emitted > 0 || attendance.emitted > 0) {
        console.log(
          `KID-2644 reminder sweep: institute=${instituteId} fee=${fee.emitted} attendance=${attendance.emitted}`
        );
      }
    } catch (err) {
      console.error(`KID-2644 reminder sweep failed (institute=${instituteId}):`, err);
    }
  }
  return NextResponse.json({ ok: true });
}

export const POST = GET;
