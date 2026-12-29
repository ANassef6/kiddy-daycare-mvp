import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { requireSessionWithWithdrawalCheck } from "@/lib/require";
import { ownPayslipLineIds, payrollScopeForSession } from "@/lib/payroll";
import { queryAll, queryGet, type Row } from "@/lib/db";
import { i18nForAccount } from "@/lib/i18n-session";
import { tr } from "@/lib/i18n";

export const dynamic = "force-dynamic";

function money(v: unknown, currency: string): string {
  return `${currency} ${Number(v ?? 0).toFixed(2)}`;
}

// KID-2643: staff self-service payslips. An account whose staff link resolves
// sees ONLY its own payslip lines (ownPayslipLineIds is the isolation guard);
// there are no pay settings, no run controls and no other staff rows here.
// Payroll managers (any active grant, owner included) are sent to the full
// worksheet instead; an account with neither a staff link nor a grant 404s.
export default async function PortalPayslipsPage() {
  const session = await requireSessionWithWithdrawalCheck();
  const scope = await payrollScopeForSession(session);
  if (scope.can) redirect("/portal/payroll");

  const account = await queryGet("SELECT staff_id FROM account WHERE id = ?", session.accountId);
  const staffId = account?.staff_id ? String(account.staff_id) : "";
  if (!staffId) notFound();

  const { dict } = await i18nForAccount(session.accountId);
  const lineIds = await ownPayslipLineIds(session.accountId);
  const lines: Row[] = lineIds.length
    ? await queryAll(
        `SELECT l.*, r.month AS run_month, r.currency, r.status AS run_status,
                s.full_name AS staff_name, b.name AS branch_name
         FROM payroll_run_line l
         JOIN payroll_run r ON r.id = l.run_id
         LEFT JOIN staff s ON s.id = l.staff_id
         LEFT JOIN branch b ON b.id = l.branch_id
         WHERE l.id IN (${lineIds.map(() => "?").join(", ")})
         ORDER BY r.month DESC, l.id DESC`,
        ...lineIds
      )
    : [];

  return (
    <div>
      <h1 className="title">{tr(dict, "payroll.payslips.title")}</h1>
      <div className="card mt-2">
        <div className="table-scroll">
          <table className="data">
            <thead>
              <tr>
                <th>{tr(dict, "payroll.month")}</th>
                <th>{tr(dict, "payroll.columns.staff")}</th>
                <th>{tr(dict, "payroll.columns.branch")}</th>
                <th>{tr(dict, "payroll.columns.salaryType")}</th>
                <th>{tr(dict, "payroll.columns.gross")}</th>
                <th>{tr(dict, "payroll.columns.net")}</th>
                <th>{tr(dict, "payroll.columns.paidStatus")}</th>
                <th>{tr(dict, "common.actions")}</th>
              </tr>
            </thead>
            <tbody>
              {lines.length === 0 && <tr><td colSpan={8} className="muted small">{tr(dict, "payroll.payslips.empty")}</td></tr>}
              {lines.map((line) => (
                <tr key={String(line.id)}>
                  <td className="small"><strong>{String(line.run_month ?? "—")}</strong></td>
                  <td className="small">{String(line.staff_name ?? "—")}</td>
                  <td className="small">{String(line.branch_name ?? "—")}</td>
                  <td className="small">{tr(dict, `payroll.columns.${String(line.salary_type)}`)}</td>
                  <td className="small">{money(line.gross, String(line.currency ?? ""))}</td>
                  <td className="small"><strong>{money(line.net, String(line.currency ?? ""))}</strong></td>
                  <td className="small">
                    {Number(line.paid ?? 0) !== 0 ? (
                      <span className="badge badge-green">{tr(dict, "payroll.paid")}</span>
                    ) : (
                      <span className="muted">{tr(dict, "payroll.unpaid")}</span>
                    )}
                  </td>
                  <td>
                    <Link className="btn btn-ghost small" href={`/api/payroll/payslip/${String(line.id)}`}>
                      {tr(dict, "payroll.payslips.downloadPdf")}
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <p className="muted small mt-4">{tr(dict, "payroll.footer")}</p>
    </div>
  );
}
