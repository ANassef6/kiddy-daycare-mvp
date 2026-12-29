// KID-2643 Wave 2B: staff payslip download.
//
// GET /api/payroll/payslip/[lineId] streams one payroll_run_line as a PDF.
// Authorization, pinned by tests/unit/kid2643-payroll-api.test.ts:
// - no session → 401 (the existing API convention),
// - a payroll-scoped viewer sees the line only when the line belongs to the
//   session's institute AND its branch sits inside their branch filter
//   (payrollBranchFilter; "*" = all branches of the institute — never a
//   cross-tenant pass),
// - the account's own staff link (account.staff_id) may always download its
//   own staff's payslip — self-service needs no payroll permission,
// - every other caller gets an opaque 404 JSON (never 403/200): a denied
//   user must not learn the module exists. Draft-run lines have no payslip
//   either — the numbers freeze only at approval.
// The PDF is built from the approved run's frozen snapshot when present
// (approved/locked runs always carry one), else the live line row.
import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { sessionFromHeaders, staffIdForAccount } from "@/lib/auth";
import { payrollBranchFilter, payrollScopeForSession } from "@/lib/payroll";
import { payslipPdf, type PayslipData } from "@/lib/payroll-pdf";
import { getInstitute } from "@/lib/store";
import { queryGet, type Row } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const LINE_WITH_RUN = `
  SELECT l.*, r.month AS run_month, r.currency AS run_currency, r.status AS run_status,
         r.institute_id AS run_institute_id, r.snapshot AS run_snapshot,
         s.full_name AS staff_name, b.name AS branch_name
  FROM payroll_run_line l
  JOIN payroll_run r ON r.id = l.run_id
  LEFT JOIN staff s ON s.id = l.staff_id
  LEFT JOIN branch b ON b.id = l.branch_id
  WHERE l.id = ?`;

function unauthorized(): NextResponse {
  return NextResponse.json(
    { error: { code: "unauthorized", message: "Sign in to continue." } },
    { status: 401 }
  );
}

// One denial shape for everything: missing line, out-of-scope branch,
// another tenant, draft run — a denied caller cannot probe the module.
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

// The approveRun snapshot stores camelCase line copies; find this line's.
function snapshotLineFor(snapshot: string, lineId: string): Row | undefined {
  if (!snapshot) return undefined;
  try {
    const parsed = JSON.parse(snapshot) as { lines?: unknown[] };
    const lines = Array.isArray(parsed?.lines) ? parsed.lines : [];
    return lines.find(
      (l): l is Row =>
        !!l && typeof l === "object" &&
        String((l as Row).lineId ?? (l as Row).line_id ?? "") === lineId
    );
  } catch {
    return undefined;
  }
}

// Filename component: keep letters/digits/dots/dashes, collapse the rest.
function slug(value: unknown): string {
  const s = String(value ?? "")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return s || "staff";
}

export async function GET(_request: Request, props: { params: Promise<{ lineId: string }> }) {
  const session = sessionFromHeaders(await headers());
  if (!session?.accountId) return unauthorized();
  const { lineId } = await props.params;
  const line = await queryGet(LINE_WITH_RUN, String(lineId ?? ""));
  if (!line) return notFound();

  const scope = await payrollScopeForSession(session);
  const instituteId = scope.instituteId ? String(scope.instituteId) : "";
  const lineInstituteId = String(line.institute_id ?? "");

  // (a) payroll scope: right institute AND the line's branch inside the filter.
  let allowed = false;
  if (scope.can && instituteId && lineInstituteId === instituteId) {
    const filter = await payrollBranchFilter(scope);
    allowed =
      filter === "*" ||
      (line.branch_id != null && filter.includes(String(line.branch_id)));
  }
  // (b) self-service: the account's own staff row reads its own payslip.
  if (!allowed && instituteId) {
    const selfStaffId = await staffIdForAccount(session.accountId);
    allowed =
      !!selfStaffId &&
      String(line.staff_id ?? "") === selfStaffId &&
      lineInstituteId === instituteId;
  }
  if (!allowed) return notFound();

  const runStatus = String(line.run_status ?? "");
  if (runStatus !== "approved" && runStatus !== "locked") return notFound();

  const month = String(line.run_month ?? "");
  const currency = String(line.run_currency ?? "");
  const institute = instituteId ? await getInstitute(instituteId) : undefined;
  const snapshotLine = snapshotLineFor(String(line.run_snapshot ?? ""), String(line.id));
  // Prefer the frozen snapshot value; fall back to the live line row.
  const pick = (snapshotKey: string, rowKey: string): unknown =>
    snapshotLine && snapshotLine[snapshotKey] != null
      ? snapshotLine[snapshotKey]
      : line[rowKey];

  const data: PayslipData = {
    centerName: String(institute?.name ?? ""),
    month,
    currency,
    staffName: String(pick("staffName", "staff_name") ?? ""),
    branchName: String(line.branch_name ?? ""),
    salaryType: String(pick("salaryType", "salary_type") ?? ""),
    basePay: numOr(pick("basePay", "base_pay")),
    allowances: numOr(pick("allowances", "allowances")),
    overtimePay: numOr(pick("overtimePay", "overtime_pay")),
    absenceDeduction: numOr(pick("absenceDeduction", "absence_deduction")),
    lateDeduction: numOr(pick("lateDeduction", "late_deduction")),
    unpaidLeaveDeduction: numOr(pick("unpaidLeaveDeduction", "unpaid_leave_deduction")),
    bonus: numOr(pick("bonus", "bonus")),
    penalty: numOr(pick("penalty", "penalty")),
    advanceDeduction: numOr(pick("advanceDeduction", "advance_deduction")),
    adjustment: numOr(pick("adjustment", "adjustment")),
    gross: numOr(pick("gross", "gross")),
    net: numOr(pick("net", "net")),
  };

  const pdf = payslipPdf(data);
  const fileName = `payslip-${slug(data.staffName)}-${slug(month)}.pdf`;
  return new NextResponse(new Uint8Array(pdf), {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="${fileName}"`,
      "Cache-Control": "no-store",
    },
  });
}
