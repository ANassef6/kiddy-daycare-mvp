import Link from "next/link";
import { notFound } from "next/navigation";
import { requireSessionWithWithdrawalCheck } from "@/lib/require";
import { listBranchRules, listPayConfigs, payrollBranchFilter, payrollScopeForSession, type BranchRuleInput } from "@/lib/payroll";
import { queryAll, type Row } from "@/lib/db";
import { i18nForAccount } from "@/lib/i18n-session";
import { tr } from "@/lib/i18n";
import { upsertBranchRule, upsertConfig } from "@/lib/payroll-actions";

export const dynamic = "force-dynamic";

const ERROR_CODES = ["forbidden", "outOfScope", "runLocked", "notDraft", "notApproved", "reasonRequired", "generic"] as const;
const SALARY_TYPES = ["monthly", "daily", "hourly"] as const;

// Defaults mirror the payroll_branch_rule column defaults (lib/payroll.ts).
function ruleValue(rule: Row | undefined, key: string, fallback: number): number {
  const raw = rule?.[key];
  if (raw == null || raw === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

// KID-2643: pay setup per staff member + the per-branch overtime/absence/late
// rules. Read AND write respect the branch scope (listPayConfigs and
// upsertPayConfig re-verify inside lib/payroll.ts); the page itself 404s
// without any grant.
export default async function PortalPayrollConfigPage(
  props: {
    searchParams?: Promise<{ error?: string; ok?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const session = await requireSessionWithWithdrawalCheck();
  const scope = await payrollScopeForSession(session);
  if (!scope.instituteId || !scope.can) notFound();
  const instituteId = scope.instituteId;
  const { dict } = await i18nForAccount(session.accountId);

  const [configs, branchFilter, rules] = await Promise.all([
    listPayConfigs(instituteId, scope),
    payrollBranchFilter(scope),
    listBranchRules(instituteId, scope),
  ]);

  const branches =
    branchFilter === "*"
      ? await queryAll("SELECT id, name FROM branch WHERE institute_id = ? ORDER BY name", instituteId)
      : branchFilter.length
        ? await queryAll(`SELECT id, name FROM branch WHERE institute_id = ? AND id IN (${branchFilter.map(() => "?").join(", ")}) ORDER BY name`, instituteId, ...branchFilter)
        : [];
  const ruleByBranch = new Map<string, Row>(rules.map((r) => [String(r.branch_id), r]));

  // Adding a pay setup assigns the staff member to a branch, so only the
  // all-branches scope (owner) gets the add form — a branch-scoped manager
  // must never browse institute-wide staff names.
  const staffWithoutConfig =
    branchFilter === "*"
      ? await queryAll(
          `SELECT s.id, s.full_name FROM staff s
           WHERE s.institute_id = ? AND NOT EXISTS (SELECT 1 FROM payroll_config pc WHERE pc.staff_id = s.id)
           ORDER BY s.full_name`,
          instituteId
        )
      : [];

  const errorCode = searchParams?.error && (ERROR_CODES as readonly string[]).includes(searchParams.error) ? searchParams.error : "";

  const subnav = (
    <div className="row" style={{ gap: 6, flexWrap: "wrap", marginBottom: 16 }}>
      <Link className="btn btn-ghost small" href="/portal/payroll">{tr(dict, "payroll.worksheet")}</Link>
      <Link className="btn btn-primary small" href="/portal/payroll/config">{tr(dict, "payroll.config.title")}</Link>
      <Link className="btn btn-ghost small" href="/portal/payroll/advances">{tr(dict, "payroll.advances.title")}</Link>
      {session.role === "owner" && (
        <Link className="btn btn-ghost small" href="/portal/payroll/roles">{tr(dict, "payroll.roles.title")}</Link>
      )}
    </div>
  );

  const editForm = (config: Row, withStaffSelect: boolean, staffOptions: Row[]) => (
    <form action={upsertConfig} className="d-flex-col" style={{ gap: 6, marginTop: 6 }}>
      {withStaffSelect ? (
        <label className="small muted">{tr(dict, "payroll.columns.staff")}
          <select className="select small" name="staffId" required defaultValue="">
            <option value="" disabled>—</option>
            {staffOptions.map((s) => (
              <option key={String(s.id)} value={String(s.id)}>{String(s.full_name)}</option>
            ))}
          </select>
        </label>
      ) : (
        <input type="hidden" name="staffId" value={String(config.staff_id)} />
      )}
      <label className="small muted">{tr(dict, "payroll.columns.branch")}
        <select className="select small" name="branchId" required defaultValue={String(config.branch_id ?? "")}>
          {branches.map((b) => (
            <option key={String(b.id)} value={String(b.id)}>{String(b.name)}</option>
          ))}
        </select>
      </label>
      <label className="small muted">{tr(dict, "payroll.columns.salaryType")}
        <select className="select small" name="salaryType" required defaultValue={String(config.salary_type ?? "monthly")}>
          {SALARY_TYPES.map((t) => (
            <option key={t} value={t}>{tr(dict, `payroll.columns.${t}`)}</option>
          ))}
        </select>
      </label>
      <label className="small muted">{tr(dict, "payroll.columns.basePay")}
        <input className="input small" type="number" step="0.01" min="0" name="basePay" defaultValue={Number(config.base_pay ?? 0).toFixed(2)} required />
      </label>
      <label className="small muted">{tr(dict, "payroll.columns.allowances")}
        <input className="input small" type="number" step="0.01" min="0" name="fixedAllowance" defaultValue={Number(config.fixed_allowance ?? 0).toFixed(2)} />
      </label>
      <label className="small muted">{tr(dict, "payroll.config.overtimeRate")}
        <input className="input small" type="number" step="0.01" min="0" name="overtimeRate" defaultValue={config.overtime_rate == null ? "" : Number(config.overtime_rate).toFixed(2)} />
      </label>
      <label className="small muted">{tr(dict, "payroll.config.absenceDeduction")}
        <input className="input small" type="number" step="0.01" min="0" name="absenceDayDeduction" defaultValue={config.absence_day_deduction == null ? "" : Number(config.absence_day_deduction).toFixed(2)} />
      </label>
      <label className="small muted">{tr(dict, "payroll.config.lateDeduction")}
        <input className="input small" type="number" step="0.01" min="0" name="lateDeductionPerMinute" defaultValue={config.late_deduction_per_minute == null ? "" : Number(config.late_deduction_per_minute).toFixed(2)} />
      </label>
      <label className="small muted">{tr(dict, "payroll.config.startDate")}
        <input className="input small" type="date" name="startDate" defaultValue={String(config.start_date ?? "")} />
      </label>
      <label className="small muted">{tr(dict, "common.status")}
        <select className="select small" name="status" defaultValue={String(config.status ?? "active")}>
          <option value="active">{tr(dict, "payroll.config.active")}</option>
          <option value="inactive">{tr(dict, "payroll.config.inactive")}</option>
        </select>
      </label>
      <button className="btn btn-ghost small" type="submit">{tr(dict, "payroll.config.save")}</button>
    </form>
  );

  return (
    <div>
      <h1 className="title">{tr(dict, "payroll.config.title")}</h1>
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

      <div className="card">
        <table className="data">
          <thead>
            <tr>
              <th>{tr(dict, "payroll.columns.staff")}</th>
              <th>{tr(dict, "payroll.columns.branch")}</th>
              <th>{tr(dict, "payroll.columns.salaryType")}</th>
              <th>{tr(dict, "payroll.columns.basePay")}</th>
              <th>{tr(dict, "payroll.columns.allowances")}</th>
              <th>{tr(dict, "payroll.config.overtimeRate")}</th>
              <th>{tr(dict, "payroll.config.absenceDeduction")}</th>
              <th>{tr(dict, "payroll.config.lateDeduction")}</th>
              <th>{tr(dict, "payroll.config.startDate")}</th>
              <th>{tr(dict, "common.status")}</th>
              <th>{tr(dict, "common.actions")}</th>
            </tr>
          </thead>
          <tbody>
            {configs.length === 0 && <tr><td colSpan={11} className="muted small">{tr(dict, "payroll.config.empty")}</td></tr>}
            {configs.map((config) => (
              <tr key={String(config.staff_id)}>
                <td className="small"><strong>{String(config.staff_name ?? "—")}</strong></td>
                <td className="small">{String(config.branch_name ?? "—")}</td>
                <td className="small">{tr(dict, `payroll.columns.${String(config.salary_type)}`)}</td>
                <td className="small">{Number(config.base_pay ?? 0).toFixed(2)}</td>
                <td className="small">{Number(config.fixed_allowance ?? 0).toFixed(2)}</td>
                <td className="small">{config.overtime_rate == null ? "—" : Number(config.overtime_rate).toFixed(2)}</td>
                <td className="small">{config.absence_day_deduction == null ? "—" : Number(config.absence_day_deduction).toFixed(2)}</td>
                <td className="small">{config.late_deduction_per_minute == null ? "—" : Number(config.late_deduction_per_minute).toFixed(2)}</td>
                <td className="small">{String(config.start_date ?? "—")}</td>
                <td className="small">
                  <span className={`badge ${String(config.status) === "active" ? "badge-green" : "badge-gray"}`}>
                    {tr(dict, String(config.status) === "active" ? "payroll.config.active" : "payroll.config.inactive")}
                  </span>
                </td>
                <td>
                  <details>
                    <summary className="small">{tr(dict, "common.edit")}</summary>
                    {editForm(config, false, [])}
                  </details>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {staffWithoutConfig.length > 0 && (
        <div className="card mt-4">
          <p className="muted small">{tr(dict, "payroll.config.addHint")}</p>
          <details>
            <summary className="small">{tr(dict, "common.new")}</summary>
            {editForm({} as Row, true, staffWithoutConfig)}
          </details>
        </div>
      )}

      <div className="card mt-4">
        <h3 className="subtitle">{tr(dict, "payroll.config.branchRules")}</h3>
        <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))" }}>
          {branches.map((branch) => {
            const rule = ruleByBranch.get(String(branch.id));
            const ruleInputs: BranchRuleInput = {
              branchId: String(branch.id),
              overtimeMultiplier: ruleValue(rule, "overtime_multiplier", 1.5),
              standardDailyHours: ruleValue(rule, "standard_daily_hours", 8),
              lateGraceMinutes: Math.round(ruleValue(rule, "late_grace_minutes", 15)),
              lateDeductionPerMinute: ruleValue(rule, "late_deduction_per_minute", 0),
              absenceDayDeduction: ruleValue(rule, "absence_day_deduction", 0),
            };
            return (
              <div key={String(branch.id)} className="card" style={{ margin: 0 }}>
                <div style={{ fontWeight: 700 }}>{String(branch.name)}</div>
                <form action={upsertBranchRule} className="d-flex-col" style={{ gap: 6, marginTop: 8 }}>
                  <input type="hidden" name="branchId" value={String(branch.id)} />
                  <label className="small muted">{tr(dict, "payroll.config.overtimeMultiplier")}
                    <input className="input small" type="number" step="0.1" min="0" name="overtimeMultiplier" defaultValue={ruleInputs.overtimeMultiplier} required />
                  </label>
                  <label className="small muted">{tr(dict, "payroll.config.standardDailyHours")}
                    <input className="input small" type="number" step="0.5" min="0" name="standardDailyHours" defaultValue={ruleInputs.standardDailyHours} required />
                  </label>
                  <label className="small muted">{tr(dict, "payroll.config.lateGrace")}
                    <input className="input small" type="number" step="1" min="0" name="lateGraceMinutes" defaultValue={ruleInputs.lateGraceMinutes} required />
                  </label>
                  <label className="small muted">{tr(dict, "payroll.config.lateDeduction")}
                    <input className="input small" type="number" step="0.01" min="0" name="lateDeductionPerMinute" defaultValue={ruleInputs.lateDeductionPerMinute} required />
                  </label>
                  <label className="small muted">{tr(dict, "payroll.config.absenceDeduction")}
                    <input className="input small" type="number" step="0.01" min="0" name="absenceDayDeduction" defaultValue={ruleInputs.absenceDayDeduction} required />
                  </label>
                  <button className="btn btn-ghost small" type="submit">{tr(dict, "payroll.config.save")}</button>
                </form>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
