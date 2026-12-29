import type { ReactNode } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireSessionWithWithdrawalCheck } from "@/lib/require";
import { listRolePermissions, payrollScopeForSession, PAYROLL_PERMISSION } from "@/lib/payroll";
import { queryAll, type Row } from "@/lib/db";
import { i18nForAccount } from "@/lib/i18n-session";
import { tr } from "@/lib/i18n";
import { setRolePermissionAction } from "@/lib/payroll-actions";

export const dynamic = "force-dynamic";

const ERROR_CODES = ["forbidden", "outOfScope", "runLocked", "notDraft", "notApproved", "reasonRequired", "generic"] as const;

// The daycare roles that can be granted Payroll & HR — never parent, and the
// owner is always fully enabled by definition (lib/payroll.ts).
const GRANTABLE_ROLES = ["admin", "staff", "carer"] as const;

const ROLE_LABEL_KEY: Record<string, string> = {
  admin: "roles.admin",
  staff: "roles.staff",
  carer: "roles.carer",
};

// KID-2643: OWNER-ONLY permission screen. Direct URLs from admins/staff/parents
// 404 — the sidebar hides the link AND the page refuses to render; the server
// action re-verifies the owner role a third time.
export default async function PortalPayrollRolesPage(
  props: {
    searchParams?: Promise<{ error?: string; ok?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const session = await requireSessionWithWithdrawalCheck();
  const scope = await payrollScopeForSession(session);
  if (!scope.instituteId) notFound();
  if (session.role !== "owner") notFound();
  const instituteId = scope.instituteId;
  const { dict } = await i18nForAccount(session.accountId);

  const [branches, permissions] = await Promise.all([
    queryAll("SELECT id, name FROM branch WHERE institute_id = ? ORDER BY name", instituteId),
    listRolePermissions(instituteId),
  ]);
  // key: `${role}|${branchId ?? ""}` for the payroll permission only.
  const stateByKey = new Map<string, number>();
  for (const perm of permissions as Row[]) {
    if (String(perm.permission ?? "") !== PAYROLL_PERMISSION) continue;
    stateByKey.set(`${String(perm.role)}|${perm.branch_id == null ? "" : String(perm.branch_id)}`, Number(perm.enabled ?? 1));
  }

  const errorCode = searchParams?.error && (ERROR_CODES as readonly string[]).includes(searchParams.error) ? searchParams.error : "";

  const subnav = (
    <div className="row" style={{ gap: 6, flexWrap: "wrap", marginBottom: 16 }}>
      <Link className="btn btn-ghost small" href="/portal/payroll">{tr(dict, "payroll.worksheet")}</Link>
      <Link className="btn btn-ghost small" href="/portal/payroll/config">{tr(dict, "payroll.config.title")}</Link>
      <Link className="btn btn-ghost small" href="/portal/payroll/advances">{tr(dict, "payroll.advances.title")}</Link>
      <Link className="btn btn-primary small" href="/portal/payroll/roles">{tr(dict, "payroll.roles.title")}</Link>
    </div>
  );

  const toggleForm = (role: string, branchId: string, enabled: boolean) => (
    <form action={setRolePermissionAction} className="row" style={{ gap: 6 }}>
      <input type="hidden" name="role" value={role} />
      <input type="hidden" name="branchId" value={branchId} />
      <input type="hidden" name="enabled" value={enabled ? "0" : "1"} />
      <button className="btn btn-ghost small" type="submit">
        {tr(dict, enabled ? "payroll.roles.disabled" : "payroll.roles.enabled")}
      </button>
    </form>
  );

  const stateBadge = (enabled: boolean, hasRow: boolean) => (
    <span className={`badge ${enabled ? "badge-green" : hasRow ? "badge-red" : "badge-gray"}`}>
      {tr(dict, enabled ? "payroll.roles.enabled" : "payroll.roles.disabled")}
    </span>
  );

  return (
    <div>
      <h1 className="title">{tr(dict, "payroll.roles.title")}</h1>
      <p className="subtitle">{tr(dict, "payroll.roles.subtitle")}</p>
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
        <div className="table-scroll">
          <table className="data">
            <thead>
              <tr>
                <th>{tr(dict, "payroll.roles.roleLabel")}</th>
                <th>{tr(dict, "payroll.columns.branch")}</th>
                <th>{tr(dict, "payroll.roles.enabled")}</th>
                <th>{tr(dict, "common.actions")}</th>
              </tr>
            </thead>
            <tbody>
              {GRANTABLE_ROLES.map((role) => {
                const roleLabel = tr(dict, ROLE_LABEL_KEY[role] ?? "payroll.roles.roleLabel");
                const allEnabled = stateByKey.get(`${role}|`) === 1;
                const allHasRow = stateByKey.has(`${role}|`);
                const rows: ReactNode[] = [
                  <tr key={`${role}-all`}>
                    <td className="small"><strong>{roleLabel}</strong></td>
                    <td className="small">{tr(dict, "payroll.roles.allBranches")}</td>
                    <td className="small">{stateBadge(allEnabled, allHasRow)}</td>
                    <td>{toggleForm(role, "", allEnabled)}</td>
                  </tr>,
                ];
                for (const branch of branches) {
                  const key = `${role}|${String(branch.id)}`;
                  const branchEnabled = stateByKey.get(key) === 1;
                  const branchHasRow = stateByKey.has(key);
                  rows.push(
                    <tr key={key}>
                      <td className="small muted">{roleLabel}</td>
                      <td className="small">{String(branch.name)} · {tr(dict, "payroll.roles.singleBranch")}</td>
                      <td className="small">{stateBadge(branchEnabled, branchHasRow)}</td>
                      <td>{toggleForm(role, String(branch.id), branchEnabled)}</td>
                    </tr>
                  );
                }
                return rows;
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
