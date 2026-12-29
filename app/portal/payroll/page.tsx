import Link from "next/link";
import { notFound } from "next/navigation";
import { requireSessionWithWithdrawalCheck } from "@/lib/require";
import { payrollBranchFilter, payrollScopeForSession } from "@/lib/payroll";
import { getInstitute } from "@/lib/store";
import { queryAll, type Row } from "@/lib/db";
import { normalizeTimeZone, zonedDateKey } from "@/lib/timezone";
import { i18nForAccount } from "@/lib/i18n-session";
import { tr } from "@/lib/i18n";
import { fmtDate } from "@/lib/helpers";
import {
  addCorrection,
  approveRun,
  createRun,
  lockRun,
  markPaid,
  rebuildRun,
  reopenRun,
  updateLine,
} from "@/lib/payroll-actions";

export const dynamic = "force-dynamic";

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

// The ?error= vocabulary written by lib/payroll-actions.ts (mapped from the
// stable codes lib/payroll.ts throws) — anything else is ignored, never
// rendered.
const ERROR_CODES = ["forbidden", "outOfScope", "runLocked", "notDraft", "notApproved", "reasonRequired", "generic"] as const;

const STATUS_TONE: Record<string, string> = {
  draft: "badge-gray",
  approved: "badge-green",
  locked: "badge-red",
};

const CORRECTION_KINDS = ["absent", "late_minutes", "overtime_minutes", "unpaid_leave", "present"] as const;

function money(v: unknown, currency: string): string {
  return `${currency} ${Number(v ?? 0).toFixed(2)}`;
}

function shiftMonth(month: string, delta: number): string {
  const [year, monthNum] = month.split("-").map(Number);
  const zero = year * 12 + (monthNum - 1) + delta;
  return `${Math.floor(zero / 12)}-${String((zero % 12) + 1).padStart(2, "0")}`;
}

// KID-2643: the monthly payroll worksheet. Every branch-scoped list is
// filtered by the role_permission scope; a visitor without any grant gets a
// real 404 (hiding the nav is not enough — direct URLs must fail).
export default async function PortalPayrollPage(
  props: {
    searchParams?: Promise<{ month?: string; error?: string; ok?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const session = await requireSessionWithWithdrawalCheck();
  const scope = await payrollScopeForSession(session);
  if (!scope.instituteId || !scope.can) notFound();
  const instituteId = scope.instituteId;
  const { dict, locale, timeZone } = await i18nForAccount(session.accountId);

  const institute = await getInstitute(instituteId);
  const centerTimeZone = normalizeTimeZone(institute?.timezone);
  const currentMonth = zonedDateKey(new Date(), centerTimeZone).slice(0, 7);
  const month = searchParams?.month && MONTH_RE.test(searchParams.month) ? searchParams.month : currentMonth;
  const daysInMonth = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();

  const [run, branchFilter] = await Promise.all([
    queryAll(
      "SELECT * FROM payroll_run WHERE institute_id = ? AND month = ?",
      instituteId,
      month
    ).then((rows) => rows[0]),
    payrollBranchFilter(scope),
  ]);

  const runStatus = run ? String(run.status) : "";
  const approvedOrLocked = runStatus === "approved" || runStatus === "locked";

  // Lines respect the branch scope: owners (allBranches) see every branch,
  // branch-scoped managers only their granted branches.
  let lines: Row[] = [];
  if (run) {
    const placeholders = branchFilter === "*" ? null : branchFilter.map(() => "?").join(", ");
    const scoped =
      placeholders === null ? "" : placeholders ? ` AND l.branch_id IN (${placeholders})` : " AND 1 = 0";
    lines = await queryAll(
      `SELECT l.*, s.full_name AS staff_name, b.name AS branch_name
       FROM payroll_run_line l
       LEFT JOIN staff s ON s.id = l.staff_id
       LEFT JOIN branch b ON b.id = l.branch_id
       WHERE l.run_id = ?${scoped}
       ORDER BY s.full_name, l.id`,
      String(run.id),
      ...(placeholders === null ? [] : branchFilter)
    );
  }

  const actorIds = [
    ...new Set(
      [
        run?.created_by_account_id,
        run?.approved_by_account_id,
        run?.locked_by_account_id,
        run?.reopened_by_account_id,
      ]
        .filter((v) => v != null && String(v) !== "")
        .map((v) => String(v))
    ),
  ];
  const actors = actorIds.length
    ? await queryAll(`SELECT id, full_name FROM account WHERE id IN (${actorIds.map(() => "?").join(", ")})`, ...actorIds)
    : [];
  const actorName = (id: unknown): string => {
    if (id == null || String(id) === "") return "";
    const row = actors.find((a) => String(a.id) === String(id));
    return row?.full_name ? String(row.full_name) : "";
  };

  const errorCode = searchParams?.error && (ERROR_CODES as readonly string[]).includes(searchParams.error) ? searchParams.error : "";
  const currency = run ? String(run.currency ?? "") : "";

  const subnav = (
    <div className="row" style={{ gap: 6, flexWrap: "wrap", marginBottom: 16 }}>
      <Link className="btn btn-primary small" href={`/portal/payroll?month=${month}`}>{tr(dict, "payroll.worksheet")}</Link>
      <Link className="btn btn-ghost small" href="/portal/payroll/config">{tr(dict, "payroll.config.title")}</Link>
      <Link className="btn btn-ghost small" href="/portal/payroll/advances">{tr(dict, "payroll.advances.title")}</Link>
      {session.role === "owner" && (
        <Link className="btn btn-ghost small" href="/portal/payroll/roles">{tr(dict, "payroll.roles.title")}</Link>
      )}
    </div>
  );

  return (
    <div>
      <h1 className="title">{tr(dict, "payroll.title")}</h1>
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

      <form method="get" action="/portal/payroll" className="row" style={{ gap: 8, marginBottom: 16 }}>
        <label className="small muted" htmlFor="payroll-month">{tr(dict, "payroll.month")}</label>
        <input id="payroll-month" className="input" type="month" name="month" defaultValue={month} style={{ maxWidth: 180 }} />
        <button className="btn btn-ghost small" type="submit">{tr(dict, "common.view")}</button>
        <Link className="btn btn-ghost small" href={`/portal/payroll?month=${shiftMonth(month, -1)}`} aria-label={shiftMonth(month, -1)}>‹</Link>
        <Link className="btn btn-ghost small" href={`/portal/payroll?month=${shiftMonth(month, 1)}`} aria-label={shiftMonth(month, 1)}>›</Link>
      </form>

      {/* Run header card */}
      <div className="card" style={{ marginBottom: 16 }}>
        {run ? (
          <div className="row" style={{ gap: 14, flexWrap: "wrap", alignItems: "center" }}>
            <span className={`badge ${STATUS_TONE[runStatus] ?? "badge-gray"}`}>{tr(dict, `payroll.status${runStatus === "approved" ? "Approved" : runStatus === "locked" ? "Locked" : "Draft"}`)}</span>
            <span className="small muted">{month} · {currency}</span>
            <span className="small muted">
              {tr(dict, "payroll.createdAt")}: {fmtDate(run.created_at, locale, timeZone)}{actorName(run.created_by_account_id) ? ` · ${actorName(run.created_by_account_id)}` : ""}
            </span>
            {run.approved_at && (
              <span className="small muted">
                {tr(dict, "payroll.approvedAtLabel")}: {fmtDate(run.approved_at, locale, timeZone)}{actorName(run.approved_by_account_id) ? ` · ${actorName(run.approved_by_account_id)}` : ""}
              </span>
            )}
            {run.locked_at && (
              <span className="small muted">
                {tr(dict, "payroll.lockedAtLabel")}: {fmtDate(run.locked_at, locale, timeZone)}{actorName(run.locked_by_account_id) ? ` · ${actorName(run.locked_by_account_id)}` : ""}
              </span>
            )}
            {run.reopened_at && (
              <span className="small muted">
                {tr(dict, "payroll.reopenedLabel")}: {fmtDate(run.reopened_at, locale, timeZone)}
                {run.reopen_reason ? ` · ${tr(dict, "payroll.reopenReason")}: ${String(run.reopen_reason)}` : ""}
              </span>
            )}
            {approvedOrLocked && (
              <Link className="btn btn-ghost small" href={`/api/payroll/runs/${String(run.id)}/payments`}>{tr(dict, "payroll.downloadPayments")}</Link>
            )}
            {runStatus === "draft" && (
              <>
                <form action={rebuildRun} className="row" style={{ gap: 6 }}>
                  <input type="hidden" name="month" value={month} />
                  <input type="hidden" name="runId" value={String(run.id)} />
                  <button className="btn btn-ghost small" type="submit">{tr(dict, "payroll.rebuild")}</button>
                </form>
                <form action={approveRun} className="row" style={{ gap: 6 }}>
                  <input type="hidden" name="month" value={month} />
                  <input type="hidden" name="runId" value={String(run.id)} />
                  <button className="btn btn-primary small" type="submit">{tr(dict, "payroll.approve")}</button>
                </form>
              </>
            )}
            {runStatus === "approved" && (
              <form action={lockRun} className="row" style={{ gap: 6 }}>
                <input type="hidden" name="month" value={month} />
                <input type="hidden" name="runId" value={String(run.id)} />
                <button className="btn btn-primary small" type="submit">{tr(dict, "payroll.lock")}</button>
              </form>
            )}
            {runStatus === "locked" && (
              <form action={reopenRun} className="row" style={{ gap: 6, alignItems: "center" }}>
                <input type="hidden" name="month" value={month} />
                <input type="hidden" name="runId" value={String(run.id)} />
                <input className="input small" name="reason" placeholder={tr(dict, "payroll.reopenReason")} required style={{ minWidth: 200 }} />
                <button className="btn btn-ghost small" type="submit">{tr(dict, "payroll.reopen")}</button>
              </form>
            )}
          </div>
        ) : (
          <div className="row" style={{ gap: 10, flexWrap: "wrap", alignItems: "center" }}>
            <span className="muted small">{month} · {tr(dict, "common.noData")}</span>
            <form action={createRun} className="row" style={{ gap: 6 }}>
              <input type="hidden" name="month" value={month} />
              <button className="btn btn-primary small" type="submit">{tr(dict, "payroll.createRun")}</button>
            </form>
          </div>
        )}
      </div>

      {/* Lines table */}
      {run && (
        <div className="card">
          <div className="table-scroll">
            <table className="data">
              <thead>
                <tr>
                  <th>{tr(dict, "payroll.columns.staff")}</th>
                  <th>{tr(dict, "payroll.columns.branch")}</th>
                  <th>{tr(dict, "payroll.columns.salaryType")}</th>
                  <th>{tr(dict, "payroll.columns.workedDays")}</th>
                  <th>{tr(dict, "payroll.columns.overtime")}</th>
                  <th>{tr(dict, "payroll.columns.absent")}</th>
                  <th>{tr(dict, "payroll.columns.late")}</th>
                  <th>{tr(dict, "payroll.columns.unpaidLeave")}</th>
                  <th>{tr(dict, "payroll.columns.basePay")}</th>
                  <th>{tr(dict, "payroll.columns.allowances")}</th>
                  <th>{tr(dict, "payroll.columns.overtimePay")}</th>
                  <th>{tr(dict, "payroll.columns.absenceDeduction")}</th>
                  <th>{tr(dict, "payroll.columns.lateDeduction")}</th>
                  <th>{tr(dict, "payroll.columns.unpaidLeaveDeduction")}</th>
                  <th>{tr(dict, "payroll.columns.bonus")}</th>
                  <th>{tr(dict, "payroll.columns.penalty")}</th>
                  <th>{tr(dict, "payroll.columns.advanceDeduction")}</th>
                  <th>{tr(dict, "payroll.columns.adjustment")}</th>
                  <th>{tr(dict, "payroll.columns.gross")}</th>
                  <th>{tr(dict, "payroll.columns.net")}</th>
                  <th>{tr(dict, "payroll.columns.paidStatus")}</th>
                  <th>{tr(dict, "common.actions")}</th>
                </tr>
              </thead>
              <tbody>
                {lines.length === 0 && (
                  <tr><td colSpan={22} className="muted small">{tr(dict, "common.noData")}</td></tr>
                )}
                {lines.map((line) => {
                  const lineDraft = runStatus === "draft";
                  const salaryTypeLabel = tr(
                    dict,
                    line.salary_type === "daily" ? "payroll.columns.daily" : line.salary_type === "hourly" ? "payroll.columns.hourly" : "payroll.columns.monthly"
                  );
                  return (
                    <tr key={String(line.id)}>
                      <td className="small"><strong>{String(line.staff_name ?? "—")}</strong></td>
                      <td className="small">{String(line.branch_name ?? "—")}</td>
                      <td className="small">{salaryTypeLabel}</td>
                      <td className="small">{Number(line.workedDays ?? 0)}</td>
                      <td className="small">{Number(line.overtime_minutes ?? 0)}</td>
                      <td className="small">{Number(line.absent_days ?? 0)}</td>
                      <td className="small">{Number(line.late_minutes ?? 0)}</td>
                      <td className="small">{Number(line.unpaid_leave_days ?? 0)}</td>
                      <td className="small">{money(line.base_pay, currency)}</td>
                      <td className="small">{money(line.allowances, currency)}</td>
                      <td className="small">{money(line.overtime_pay, currency)}</td>
                      <td className="small">{money(line.absence_deduction, currency)}</td>
                      <td className="small">{money(line.late_deduction, currency)}</td>
                      <td className="small">{money(line.unpaid_leave_deduction, currency)}</td>
                      <td className="small">{money(line.bonus, currency)}</td>
                      <td className="small">{money(line.penalty, currency)}</td>
                      <td className="small">{money(line.advance_deduction, currency)}</td>
                      <td className="small">
                        {money(line.adjustment, currency)}
                        {line.adjustment_reason ? <div className="muted small">{String(line.adjustment_reason)}</div> : null}
                      </td>
                      <td className="small">{money(line.gross, currency)}</td>
                      <td className="small"><strong>{money(line.net, currency)}</strong></td>
                      <td className="small">
                        {Number(line.paid ?? 0) !== 0 ? (
                          <span className="badge badge-green">{tr(dict, "payroll.paid")}</span>
                        ) : (
                          <span className="muted">{tr(dict, "payroll.unpaid")}</span>
                        )}
                        {Number(line.paid ?? 0) !== 0 && line.paid_at && (
                          <div className="muted small">
                            {fmtDate(line.paid_at, locale, timeZone)}
                            {line.payment_ref ? ` · ${String(line.payment_ref)}` : ""}
                          </div>
                        )}
                      </td>
                      <td className="small">
                        <div className="d-flex-col" style={{ gap: 6, alignItems: "flex-start" }}>
                          {approvedOrLocked && (
                            <Link className="btn btn-ghost small" href={`/api/payroll/payslip/${String(line.id)}`}>{tr(dict, "payroll.payslips.downloadPdf")}</Link>
                          )}
                          {!Number(line.paid ?? 0) && approvedOrLocked && (
                            <form action={markPaid} className="row" style={{ gap: 4, flexWrap: "nowrap" }}>
                              <input type="hidden" name="month" value={month} />
                              <input type="hidden" name="lineId" value={String(line.id)} />
                              <input className="input small" name="paymentRef" placeholder={tr(dict, "payroll.paymentRef")} style={{ minWidth: 110 }} />
                              <button className="btn btn-ghost small" type="submit">{tr(dict, "payroll.markPaid")}</button>
                            </form>
                          )}
                          {lineDraft && (
                            <details>
                              <summary className="small">{tr(dict, "common.edit")}</summary>
                              <form action={updateLine} className="d-flex-col" style={{ gap: 6, marginTop: 6 }}>
                                <input type="hidden" name="month" value={month} />
                                <input type="hidden" name="lineId" value={String(line.id)} />
                                <label className="small muted">{tr(dict, "payroll.columns.bonus")}
                                  <input className="input small" type="number" step="0.01" name="bonus" defaultValue={Number(line.bonus ?? 0).toFixed(2)} />
                                </label>
                                <label className="small muted">{tr(dict, "payroll.columns.penalty")}
                                  <input className="input small" type="number" step="0.01" name="penalty" defaultValue={Number(line.penalty ?? 0).toFixed(2)} />
                                </label>
                                <label className="small muted">{tr(dict, "payroll.columns.adjustment")}
                                  <input className="input small" type="number" step="0.01" name="adjustment" defaultValue={Number(line.adjustment ?? 0).toFixed(2)} />
                                </label>
                                <label className="small muted">{tr(dict, "payroll.columns.reason")}
                                  <input className="input small" name="reason" defaultValue={String(line.adjustment_reason ?? "")} />
                                </label>
                                <button className="btn btn-ghost small" type="submit">{tr(dict, "common.save")}</button>
                              </form>
                            </details>
                          )}
                          {lineDraft && (
                            <details>
                              <summary className="small">{tr(dict, "payroll.correction.title")}</summary>
                              <form action={addCorrection} className="d-flex-col" style={{ gap: 6, marginTop: 6 }}>
                                <input type="hidden" name="month" value={month} />
                                <input type="hidden" name="staffId" value={String(line.staff_id)} />
                                <label className="small muted">{tr(dict, "payroll.correction.date")}
                                  <input className="input small" type="date" name="workDate" min={`${month}-01`} max={`${month}-${daysInMonth}`} required />
                                </label>
                                <label className="small muted">{tr(dict, "payroll.correction.kind")}
                                  <select className="select small" name="kind" defaultValue="absent">
                                    {CORRECTION_KINDS.map((kind) => (
                                      <option key={kind} value={kind}>
                                        {tr(dict, `payroll.correction.${kind === "late_minutes" ? "late" : kind === "overtime_minutes" ? "overtime" : kind === "unpaid_leave" ? "unpaidLeave" : kind}`)}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                                <label className="small muted">{tr(dict, "payroll.correction.value")}
                                  <input className="input small" type="number" step="1" min="0" name="value" defaultValue={0} />
                                </label>
                                <label className="small muted">{tr(dict, "payroll.correction.reason")}
                                  <input className="input small" name="reason" required />
                                </label>
                                <button className="btn btn-ghost small" type="submit">{tr(dict, "payroll.correction.add")}</button>
                              </form>
                            </details>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <p className="muted small mt-4">{tr(dict, "payroll.footer")}</p>
    </div>
  );
}
