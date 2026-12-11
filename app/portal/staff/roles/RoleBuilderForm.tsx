"use client";

import Link from "next/link";
import { useState } from "react";
import { tr, type Dict } from "@/lib/i18n";

// KID-2571: the role builder — one name field plus the permission checklist
// grouped by the sidebar's main label (founder decision 2, KID-215). The
// Dashboard checkbox is locked on: every role keeps the dashboard because it
// is the denial landing page for a custom-role account. Owner-exclusive
// surfaces (Account billing, Enhancement requests) are not offered at all.

export type BuilderGroup = {
  label: string;
  pages: { key: string; label: string }[];
};

export default function RoleBuilderForm({
  dict,
  groups,
  role,
  action,
  cancelHref,
}: {
  dict: Dict;
  groups: BuilderGroup[];
  role?: { id: string; name: string; permissions: string[] };
  action: (formData: FormData) => void | Promise<void>;
  cancelHref: string;
}) {
  const t = (key: string, vars?: Record<string, string | number>) => tr(dict, key, vars);
  const granted = new Set(role?.permissions ?? []);
  // Always render the dashboard checked, even for a legacy row that lost it.
  granted.add("dashboard");
  const [selected, setSelected] = useState<Set<string>>(granted);

  const toggle = (key: string, locked: boolean) => () => {
    if (locked) return;
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const grantedCount = selected.size;

  return (
    <form action={action} className="card mb-4">
      {role ? <input type="hidden" name="roleId" value={role.id} /> : null}
      <div className="row">
        <div className="col field">
          <label className="label" htmlFor="role-name">{t("rolesMgmt.nameLabel")}</label>
          <input
            id="role-name"
            className="input"
            name="name"
            required
            maxLength={80}
            defaultValue={role?.name ?? ""}
            placeholder={t("rolesMgmt.namePlaceholder")}
          />
        </div>
      </div>

      <div className="label" style={{ marginTop: 8 }}>{t("rolesMgmt.permissionsHeading")}</div>
      <p className="small muted" style={{ marginTop: 0 }}>{t("rolesMgmt.permissionsHint")}</p>

      {groups.map((group) => (
        <div key={group.label} className="card mb-3" style={{ padding: "12px 14px" }}>
          <div className="small" style={{ fontWeight: 700, marginBottom: 6 }}>{group.label}</div>
          {group.pages.map((page) => {
            const locked = page.key === "dashboard";
            const checked = selected.has(page.key);
            return (
              <label
                key={page.key}
                className="small"
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  padding: "3px 0",
                  cursor: locked ? "default" : "pointer",
                  opacity: locked ? 0.7 : 1,
                }}
              >
                <input
                  type="checkbox"
                  name="permissions"
                  value={page.key}
                  checked={checked}
                  onChange={toggle(page.key, locked)}
                  disabled={locked}
                  style={{ width: 16, height: 16 }}
                />
                <span>{page.label}</span>
                {locked && <span className="badge badge-gray small">{t("rolesMgmt.dashboardLocked")}</span>}
              </label>
            );
          })}
        </div>
      ))}

      <div className="row" style={{ gap: 8, alignItems: "center" }}>
        <button className="btn btn-primary" type="submit">{t("rolesMgmt.save")}</button>
        <Link className="btn btn-ghost" href={cancelHref}>{t("rolesMgmt.cancel")}</Link>
        <span className="small muted">{t("rolesMgmt.grantedCount", { n: grantedCount })}</span>
      </div>
    </form>
  );
}
