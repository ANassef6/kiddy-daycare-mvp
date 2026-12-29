import Link from "next/link";
import { notFound } from "next/navigation";
import { requireSessionWithWithdrawalCheck } from "@/lib/require";
import { payrollScopeForSession } from "@/lib/payroll";
import { queryAll, type Row } from "@/lib/db";
import { normalizeTimeZone, zonedDateKey } from "@/lib/timezone";
import { getInstitute } from "@/lib/store";
import { i18nForAccount } from "@/lib/i18n-session";
import { tr } from "@/lib/i18n";

export const dynamic = "force-dynamic";

function shiftMonth(month: string, delta: number): string {
  const [year, monthNum] = month.split("-").map(Number);
  const zero = year * 12 + (monthNum - 1) + delta;
  return `${Math.floor(zero / 12)}-${String((zero % 12) + 1).padStart(2, "0")}`;
}

function money(v: unknown, currency: string): string {
  return `${currency} ${Number(v ?? 0).toFixed(2)}`;
}

// KID-2643: OWNER-ONLY read-only expense ledger (the foundation table for
// KID-2642). Every source is listed — payroll-posted rows link back to the
// run month on the worksheet. The last 12 months are shown, newest first.
export default async function PortalExpensesPage() {
  const session = await requireSessionWithWithdrawalCheck();
  const scope = await payrollScopeForSession(session);
  if (!scope.instituteId) notFound();
  if (session.role !== "owner") notFound();
  const instituteId = scope.instituteId;
  const { dict } = await i18nForAccount(session.accountId);

  const institute = await getInstitute(instituteId);
  const currentMonth = zonedDateKey(new Date(), normalizeTimeZone(institute?.timezone)).slice(0, 7);
  const since = `${shiftMonth(currentMonth, -11)}-01`;

  const expenses = await queryAll(
    `SELECT e.*, b.name AS branch_name
     FROM expense e
     LEFT JOIN branch b ON b.id = e.branch_id
     WHERE e.institute_id = ? AND e.expense_date >= ?
     ORDER BY e.expense_date DESC, e.created_at DESC`,
    instituteId,
    since
  );

  // Resolve the run month behind source='payroll' rows so the worksheet can
  // be linked (one lookup for all referenced runs).
  const runIds = [...new Set(expenses.filter((e) => String(e.source ?? "") === "payroll" && e.source_id).map((e) => String(e.source_id)))];
  const runMonthById = new Map<string, string>();
  if (runIds.length) {
    const runs = await queryAll(
      `SELECT id, month FROM payroll_run WHERE id IN (${runIds.map(() => "?").join(", ")})`,
      ...runIds
    );
    for (const run of runs as Row[]) runMonthById.set(String(run.id), String(run.month));
  }

  return (
    <div>
      <h1 className="title">{tr(dict, "payroll.expenses.title")}</h1>
      <p className="subtitle">{tr(dict, "payroll.subtitle")}</p>
      <div className="card mt-2">
        <div className="table-scroll">
          <table className="data">
            <thead>
              <tr>
                <th>{tr(dict, "payroll.expenses.date")}</th>
                <th>{tr(dict, "payroll.columns.branch")}</th>
                <th>{tr(dict, "payroll.expenses.category")}</th>
                <th>{tr(dict, "payroll.expenses.source")}</th>
                <th>{tr(dict, "payroll.expenses.amount")}</th>
                <th>{tr(dict, "payroll.expenses.note")}</th>
                <th>{tr(dict, "payroll.expenses.linkedRun")}</th>
              </tr>
            </thead>
            <tbody>
              {expenses.length === 0 && <tr><td colSpan={7} className="muted small">{tr(dict, "payroll.expenses.empty")}</td></tr>}
              {expenses.map((expense: Row) => {
                const isPayroll = String(expense.source ?? "") === "payroll";
                const runMonth = isPayroll && expense.source_id ? runMonthById.get(String(expense.source_id)) : undefined;
                return (
                  <tr key={String(expense.id)}>
                    <td className="small">{String(expense.expense_date ?? "—")}</td>
                    <td className="small">{String(expense.branch_name ?? "—")}</td>
                    <td className="small">{String(expense.category ?? "—")}</td>
                    <td className="small">{String(expense.source ?? "—")}</td>
                    <td className="small"><strong>{money(expense.amount, String(expense.currency ?? ""))}</strong></td>
                    <td className="small">{String(expense.note ?? "—")}</td>
                    <td className="small">
                      {runMonth ? (
                        <Link className="btn btn-ghost small" href={`/portal/payroll?month=${runMonth}`}>{runMonth}</Link>
                      ) : (
                        "—"
                      )}
                    </td>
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
