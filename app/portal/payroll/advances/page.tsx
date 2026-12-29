import Link from "next/link";
import { notFound } from "next/navigation";
import { requireSessionWithWithdrawalCheck } from "@/lib/require";
import { payrollBranchFilter, payrollScopeForSession } from "@/lib/payroll";
import { queryAll, type Row } from "@/lib/db";
import { i18nForAccount } from "@/lib/i18n-session";
import { tr } from "@/lib/i18n";
import { fmtDate } from "@/lib/helpers";
import { saveAdvance } from "@/lib/payroll-actions";

export const dynamic = "force-dynamic";

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const ERROR_CODES = ["forbidden", "outOfScope", "runLocked", "notDraft", "notApproved", "reasonRequired", "generic"] as const;

function shiftMonth(month: string, delta: number): string {
  const [year, monthNum] = month.split("-").map(Number);
  const zero = year * 12 + (monthNum - 1) + delta;
  return `${Math.floor(zero / 12)}-${String((zero % 12) + 1).padStart(2, "0")}`;
}

// Advances carry no currency column — display the plain decimal amount.
function amount2(v: unknown): string {
  return Number(v ?? 0).toFixed(2);
}

// KID-2643: salary advances. The staff picker and the list are filtered by
// the branch scope (advances carry the branch of the staff member's pay
// config); no grant at all → real 404.
export default async function PortalPayrollAdvancesPage(
  props: {
    searchParams?: Promise<{ error?: string; ok?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const session = await requireSessionWithWithdrawalCheck();
  const scope = await payrollScopeForSession(session);
  if (!scope.instituteId || !scope.can) notFound();
  const instituteId = scope.instituteId;
  const { dict, locale, timeZone } = await i18nForAccount(session.accountId);

  const branchFilter = await payrollBranchFilter(scope);
  const placeholders = branchFilter === "*" ? null : branchFilter.map(() => "?").join(", ");
  const branchClause = placeholders === null ? "" : placeholders ? ` AND a.branch_id IN (${placeholders})` : " AND 1 = 0";
  const branchArgs = placeholders === null ? [] : branchFilter;

  const [advances, staffInScope] = await Promise.all([
    queryAll(
      `SELECT a.*, s.full_name AS staff_name, b.name AS branch_name
       FROM payroll_advance a
       LEFT JOIN staff s ON s.id = a.staff_id
       LEFT JOIN branch b ON b.id = a.branch_id
       WHERE a.institute_id = ?${branchClause}
       ORDER BY a.granted_at DESC, a.id DESC`,
      instituteId,
      ...branchArgs
    ),
    // Staff eligible for an advance: anyone with an active pay config inside
    // the branch scope (the advance inherits the config's branch).
    queryAll(
      `SELECT pc.staff_id, s.full_name
       FROM payroll_config pc
       JOIN staff s ON s.id = pc.staff_id
       WHERE pc.institute_id = ? AND pc.status = 'active'${placeholders === null ? "" : placeholders ? ` AND pc.branch_id IN (${placeholders})` : " AND 1 = 0"}
       ORDER BY s.full_name`,
      instituteId,
      ...branchArgs
    ),
  ]);

  const currentMonth = new Date().toISOString().slice(0, 7);
  const errorCode = searchParams?.error && (ERROR_CODES as readonly string[]).includes(searchParams.error) ? searchParams.error : "";

  const subnav = (
    <div className="row" style={{ gap: 6, flexWrap: "wrap", marginBottom: 16 }}>
      <Link className="btn btn-ghost small" href="/portal/payroll">{tr(dict, "payroll.worksheet")}</Link>
      <Link className="btn btn-ghost small" href="/portal/payroll/config">{tr(dict, "payroll.config.title")}</Link>
      <Link className="btn btn-primary small" href="/portal/payroll/advances">{tr(dict, "payroll.advances.title")}</Link>
      {session.role === "owner" && (
        <Link className="btn btn-ghost small" href="/portal/payroll/roles">{tr(dict, "payroll.roles.title")}</Link>
      )}
    </div>
  );

  return (
    <div>
      <h1 className="title">{tr(dict, "payroll.advances.title")}</h1>
      <p className="subtitle">{tr(dict, "payroll.subtitle")}</p>
      {subnav}

      {errorCode && (
        <div className="small" role="alert" style={{ background: "#fef2f2", border: "1px solid #ef4444", borderRadius: 8, padding: "8px 12px", marginBottom: 12 }}>
          {tr(dict, `payroll.errors.${errorCode}`)}
        </div>
      )}
      {!errorCode && searchParams?.ok && (
        <div className="small" role="status" style={{ background: "#f0fdf4", border: "1px solid #22c55e", borderRadius: 8, padding: "8px 12px", marginBottom: 12 }}>
          {tr(dict, "payroll.saved")}
        </div>
      )}

      <div className="card" style={{ marginBottom: 16 }}>
        <form action={saveAdvance} className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}>
          <label className="small muted">{tr(dict, "payroll.columns.staff")}
            <select className="select small" name="staffId" required defaultValue="">
              <option value="" disabled>—</option>
              {staffInScope.map((s: Row) => (
                <option key={String(s.staff_id)} value={String(s.staff_id)}>{String(s.full_name)}</option>
              ))}
            </select>
          </label>
          <label className="small muted">{tr(dict, "payroll.advances.amount")}
            <input className="input small" type="number" step="0.01" min="0.01" name="amount" required style={{ maxWidth: 140 }} />
          </label>
          <label className="small muted">{tr(dict, "payroll.advances.deductMonth")}
            <input className="input small" type="month" name="deductMonth" min={shiftMonth(currentMonth, -12)} defaultValue={shiftMonth(currentMonth, 1)} required />
          </label>
          <label className="small muted">{tr(dict, "payroll.advances.note")}
            <input className="input small" name="note" style={{ minWidth: 200 }} />
          </label>
          <button className="btn btn-primary small" type="submit">{tr(dict, "payroll.advances.record")}</button>
        </form>
      </div>

      <div className="card">
        <div className="table-scroll">
          <table className="data">
            <thead>
              <tr>
                <th>{tr(dict, "payroll.advances.grantedAt")}</th>
                <th>{tr(dict, "payroll.columns.staff")}</th>
                <th>{tr(dict, "payroll.columns.branch")}</th>
                <th>{tr(dict, "payroll.advances.amount")}</th>
                <th>{tr(dict, "payroll.advances.deductMonth")}</th>
                <th>{tr(dict, "payroll.advances.openBalance")}</th>
                <th>{tr(dict, "common.status")}</th>
                <th>{tr(dict, "payroll.advances.note")}</th>
              </tr>
            </thead>
            <tbody>
              {advances.length === 0 && <tr><td colSpan={8} className="muted small">{tr(dict, "common.noData")}</td></tr>}
              {advances.map((advance: Row) => {
                const open = Math.max(0, Number(advance.amount ?? 0) - Number(advance.paid_amount ?? 0));
                const settled = String(advance.status) === "settled";
                return (
                  <tr key={String(advance.id)}>
                    <td className="small">{fmtDate(advance.granted_at, locale, timeZone)}</td>
                    <td className="small"><strong>{String(advance.staff_name ?? "—")}</strong></td>
                    <td className="small">{String(advance.branch_name ?? "—")}</td>
                    <td className="small">{amount2(advance.amount)}</td>
                    <td className="small">{MONTH_RE.test(String(advance.deduct_month ?? "")) ? String(advance.deduct_month) : "—"}</td>
                    <td className="small"><strong>{amount2(open)}</strong></td>
                    <td className="small">
                      <span className={`badge ${settled ? "badge-green" : "badge-gray"}`}>
                        {tr(dict, settled ? "payroll.advances.statusSettled" : "payroll.advances.statusOpen")}
                      </span>
                      {!settled && Number(advance.paid_amount ?? 0) > 0 && (
                        <div className="muted small">{amount2(advance.paid_amount)}</div>
                      )}
                    </td>
                    <td className="small">{String(advance.note ?? "—")}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
