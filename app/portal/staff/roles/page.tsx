import Link from "next/link";
import { redirect } from "next/navigation";
import { requireSession } from "@/lib/require";
import { isAdminRole } from "@/lib/role";
import { resolveTenantInstituteId } from "@/lib/tenant";
import { i18nForAccount } from "@/lib/i18n-session";
import { tr, type Dict } from "@/lib/i18n";
import { firstInstituteId } from "@/lib/helpers";
import { ensureSchema } from "@/lib/db";
import {
  countAccountsByRole,
  listRoles,
} from "@/lib/roles-store";
import {
  PAGE_CATALOG,
  OWNER_EXCLUSIVE_PAGES,
  builtInDefaultPages,
} from "@/lib/permissions";
import {
  createRoleAction,
  deleteRoleAction,
  updateRoleAction,
} from "@/lib/actions";
import RoleBuilderForm, { type BuilderGroup } from "./RoleBuilderForm";

// KID-2571: Staff > Roles — the list view plus the grouped role-builder
// checklist (founder decision 2, KID-215). Built-in admin/owner surface ONLY:
// a custom role can never grant the builder itself, so no role can edit its
// own permissions. The page accepts ?new=1 and ?edit=<id>; the list view
// shows both immutable built-ins (Administrator / Staff — the assignable
// defaults) and the center's custom roles with member counts.

export const dynamic = "force-dynamic";

export default async function PortalRolesPage(
  props: {
    searchParams?: Promise<Record<string, string | undefined>>;
  }
) {
  const searchParams = (await props.searchParams) ?? {};
  const session = await requireSession();
  // Built-in admins (and the owner) only — the exact same gate the other
  // Staff admin surfaces use before the KID-2571 custom bypasses.
  if (!isAdminRole(session.role)) {
    redirect("/portal/dashboard");
  }
  await ensureSchema();
  const { dict } = await i18nForAccount(session.accountId);
  const t = (key: string, vars?: Record<string, string | number>) => tr(dict, key, vars);
  const iid = (await resolveTenantInstituteId()) ?? (await firstInstituteId());
  if (!iid) {
    return (
      <div>
        <h1 className="title">{t("rolesMgmt.title")}</h1>
        <p className="muted">{t("learning.noInstitute")}</p>
      </div>
    );
  }

  const [roles, members] = await Promise.all([
    listRoles(String(iid)),
    countAccountsByRole(String(iid)),
  ]);
  const membersByRole = new Map(members);

  // Builder mode: ?new=1 or ?edit=<id> (custom roles only — a built-in has no
  // row to edit and its permission set is a constant).
  const editId = searchParams.edit ?? "";
  const editing = editId ? roles.find((r) => r.id === editId && r.is_system === 0) : undefined;
  const builderMode = searchParams.new === "1" || !!editing;

  // The checklist mirrors the sidebar (founder decision 2): groups in sidebar
  // order, pages in sidebar order, owner-exclusive surfaces never offered.
  const groups: BuilderGroup[] = PAGE_CATALOG.map((g) => ({
    label: t(g.labelKey),
    pages: g.pages
      .filter((p) => !OWNER_EXCLUSIVE_PAGES.has(p.key))
      .map((p) => ({ key: p.key, label: t(p.labelKey) })),
  }));

  const banner =
    searchParams.error === "name" ? t("rolesMgmt.errorName")
    : searchParams.error === "system-locked" ? t("rolesMgmt.errorSystemLocked")
    : searchParams.error === "not-found" ? t("rolesMgmt.errorNotFound")
    : searchParams.error === "invalid" ? t("rolesMgmt.errorInvalid")
    : searchParams.error === "no-center" ? t("learning.noInstitute")
    : searchParams.saved ? t("rolesMgmt.savedBanner")
    : searchParams.deleted ? t("rolesMgmt.deletedBanner")
    : null;

  return (
    <div>
      <Link className="small muted" href="/portal/staff">← {t("nav.staff")}</Link>
      <h1 className="title">{t("rolesMgmt.title")}</h1>
      <p className="small muted">{t("rolesMgmt.subtitle")}</p>
      {banner && (
        <div role="status" className="card mb-3" style={{ borderLeft: "4px solid #10b981" }}>
          <p className="small" style={{ margin: 0 }}>{banner}</p>
        </div>
      )}

      {builderMode ? (
        <>
          <h2 className="subtitle">{editing ? t("rolesMgmt.editHeading", { name: editing.name }) : t("rolesMgmt.newHeading")}</h2>
          <RoleBuilderForm
            dict={dict}
            groups={groups}
            role={editing ? { id: editing.id, name: editing.name, permissions: editing.permissions } : undefined}
            action={editing ? updateRoleAction : createRoleAction}
            cancelHref="/portal/staff/roles"
          />
        </>
      ) : (
        <>
          <div className="row mb-3" style={{ gap: 8 }}>
            <Link className="btn btn-primary" href="/portal/staff/roles?new=1">{t("rolesMgmt.newRole")}</Link>
          </div>

          <div className="card mb-3">
            <div className="small" style={{ fontWeight: 700 }}>{t("rolesMgmt.builtInHeading")}</div>
            <p className="small muted" style={{ margin: "4px 0 8px" }}>{t("rolesMgmt.builtInNote")}</p>
            {(["admin", "staff"] as const).map((roleKey) => (
              <div key={roleKey} className="row" style={{ justifyContent: "space-between", borderTop: "1px solid #e5e7eb", padding: "8px 0" }}>
                <div>
                  <div>{roleKey === "admin" ? t("rolesMgmt.builtInAdmin") : t("rolesMgmt.builtInStaff")}</div>
                  <div className="small muted">{t("rolesMgmt.pageCount", { n: builtInDefaultPages(roleKey).size })}</div>
                </div>
                <span className="badge badge-gray">{t("rolesMgmt.builtInBadge")}</span>
              </div>
            ))}
          </div>

          {roles.length === 0 ? (
            <p className="muted">{t("rolesMgmt.empty")}</p>
          ) : (
            <div className="card mb-3">
              <div className="small" style={{ fontWeight: 700 }}>{t("rolesMgmt.customHeading")}</div>
              {roles.map((role) => (
                <div key={role.id} className="row" style={{ justifyContent: "space-between", borderTop: "1px solid #e5e7eb", padding: "8px 0", alignItems: "center" }}>
                  <div>
                    <div>{role.name}</div>
                    <div className="small muted">
                      {t("rolesMgmt.pageCount", { n: role.permissions.length })}
                      {" · "}
                      {t("rolesMgmt.memberCount", { n: membersByRole.get(role.id) ?? 0 })}
                    </div>
                  </div>
                  <div className="row" style={{ gap: 6 }}>
                    <Link className="btn btn-ghost small" href={`/portal/staff/roles?edit=${role.id}`}>{t("rolesMgmt.edit")}</Link>
                    <form action={deleteRoleAction}>
                      <input type="hidden" name="roleId" value={role.id} />
                      <button className="btn btn-ghost small" type="submit">{t("rolesMgmt.delete")}</button>
                    </form>
                  </div>
                </div>
              ))}
            </div>
          )}
          <p className="small muted">{t("rolesMgmt.assignHint")}</p>
        </>
      )}
    </div>
  );
}
