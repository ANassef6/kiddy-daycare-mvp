// KID-2643 Wave 2B: payment-list CSV download for a payroll run.
//
// GET /api/payroll/runs/[id]/payments streams the run's payment list.
// Authorization, pinned by tests/unit/kid2643-payroll-api.test.ts:
// - no session → 401 (the existing API convention),
// - a payroll scope is REQUIRED — there is no self-service fallback on this
//   route,
// - the run must belong to the session's institute, the run must be approved
//   or locked (draft runs have no payment list), and EVERY line's branch must
//   sit inside the viewer's branch filter (payrollBranchFilter; "*" = all
//   branches) — one out-of-scope line blocks the whole download,
// - every other caller gets an opaque 404 JSON (never 403/200): a denied
//   user must not learn the module exists.
import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { sessionFromHeaders } from "@/lib/auth";
import { payrollBranchFilter, payrollScopeForSession } from "@/lib/payroll";
import { paymentListCsv, type PaymentListLine } from "@/lib/payroll-pdf";
import { getInstitute } from "@/lib/store";
import { queryAll, queryGet } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RUN_LINES = `
  SELECT l.*, s.full_name AS staff_name, b.name AS branch_name
  FROM payroll_run_line l
  LEFT JOIN staff s ON s.id = l.staff_id
  LEFT JOIN branch b ON b.id = l.branch_id
  WHERE l.run_id = ?
  ORDER BY s.full_name, l.id`;

function unauthorized(): NextResponse {
  return NextResponse.json(
    { error: { code: "unauthorized", message: "Sign in to continue." } },
    { status: 401 }
  );
}

// One denial shape for everything: no scope, other tenant, draft run, an
// out-of-scope branch on any line — a denied caller cannot probe the module.
function notFound(): NextResponse {
  return NextResponse.json(
    { error: { code: "not_found", message: "Not found." } },
    { status: 404 }
  );
}

function numOr(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export async function GET(_request: Request, props: { params: Promise<{ id: string }> }) {
  const session = sessionFromHeaders(await headers());
  if (!session?.accountId) return unauthorized();
  const { id } = await props.params;
  const scope = await payrollScopeForSession(session);
  if (!scope.can || !scope.instituteId) return notFound();
  const instituteId = String(scope.instituteId);

  const run = await queryGet(
    "SELECT * FROM payroll_run WHERE id = ? AND institute_id = ?",
    String(id ?? ""),
    instituteId
  );
  if (!run) return notFound();
  // The payment list only exists from approval on.
  const status = String(run.status ?? "");
  if (status !== "approved" && status !== "locked") return notFound();

  const lines = await queryAll(RUN_LINES, String(run.id));
  const filter = await payrollBranchFilter(scope);
  if (filter !== "*") {
    const allInside = lines.every(
      (l) => l.branch_id != null && filter.includes(String(l.branch_id))
    );
    if (!allInside) return notFound();
  }

  const institute = await getInstitute(instituteId);
  const month = String(run.month ?? "");
  const paymentLines: PaymentListLine[] = lines.map((l) => ({
    staff: String(l.staff_name ?? ""),
    branch: String(l.branch_name ?? ""),
    month,
    salaryType: String(l.salary_type ?? ""),
    gross: numOr(l.gross),
    deductions: round2(
      numOr(l.absence_deduction) +
        numOr(l.late_deduction) +
        numOr(l.unpaid_leave_deduction) +
        numOr(l.penalty) +
        numOr(l.advance_deduction)
    ),
    net: numOr(l.net),
    paid: Number(l.paid ?? 0) !== 0,
    paidAt: l.paid_at == null ? null : String(l.paid_at),
    paymentRef: l.payment_ref == null ? null : String(l.payment_ref),
  }));
  const csv = paymentListCsv(paymentLines, { centerName: String(institute?.name ?? "") });

  const safeMonth = month.replace(/[^A-Za-z0-9-]/g, "") || "run";
  return new NextResponse(csv, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="payments-${safeMonth}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
