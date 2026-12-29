// KID-2570: Settings > Parents — four center-wide permissions that control
// what a parent account may do for its own child. All default ON so existing
// centers keep their behavior; every switch is enforced on the server in the
// write paths (web + mobile), never only hidden in the UI.
import { redirect } from "next/navigation";
import InlineSaveForm from "@/components/InlineSaveForm";
import { resolveTenantInstituteId } from "@/lib/tenant";
import { requireSession } from "@/lib/require";
import { isAdminRole } from "@/lib/role";
import { customPageGranted } from "@/lib/roles-store";
import { getInstitute, parentPermissionsForInstitute } from "@/lib/store";
import { saveParentSettingsAction } from "@/lib/actions";
import { i18nForAccount } from "@/lib/i18n-session";
import { tr } from "@/lib/i18n";
import { brandingFromInstitute } from "@/lib/theme";
import type { ParentPermissions } from "@/lib/store";

export const dynamic = "force-dynamic";

function ToggleRow(props: {
  id: string;
  name: string;
  checked: boolean;
  label: string;
  hint: string;
  accent: string;
}) {
  return (
    <div className="field">
      <label className="label" htmlFor={props.id}>{props.label}</label>
      {/* Hidden 0 + checkbox 1: saving without the checkbox is an explicit
          OFF, the same contract KID-1329 used. */}
      <input type="hidden" name={props.name} value="0" />
      <div className="row" style={{ alignItems: "flex-start", gap: 10 }}>
        <input
          id={props.id}
          name={props.name}
          type="checkbox"
          value="1"
          defaultChecked={props.checked}
          style={{ width: 20, height: 20, flex: "none", accentColor: props.accent, marginTop: 2 }}
        />
        <span className="small muted">{props.hint}</span>
      </div>
    </div>
  );
}

export default async function PortalSettingsParentsPage(
  props: { searchParams?: Promise<{ saved?: string }> }
) {
  const searchParams = await props.searchParams;
  const session = await requireSession();
  if (!isAdminRole(session.role) && !(await customPageGranted(session.accountId, "settings-parents"))) {
    redirect("/portal/dashboard");
  }
  const { dict } = await i18nForAccount(session.accountId);
  const iid = await resolveTenantInstituteId();
  const institute = iid ? await getInstitute(iid) : undefined;
  const permissions: ParentPermissions = iid
    ? await parentPermissionsForInstitute(iid)
    : { checkInOut: true, mediaTagging: true, childData: true, childContacts: true };
  const b = brandingFromInstitute(institute as any);

  return (
    <div>
      <h1 className="title">{tr(dict, "settings.parentsTitle")}</h1>
      <p className="subtitle">{tr(dict, "settings.parentsSubtitle")}</p>

      {searchParams?.saved === "1" && (
        <div role="status" className="card" style={{ padding: "10px 12px", marginBottom: 16, borderLeft: "4px solid #047857" }} dir="auto">
          <bdi>{tr(dict, "settings.parentsSaved")}</bdi>
        </div>
      )}

      <InlineSaveForm className="card" action={saveParentSettingsAction} dict={dict} successMessage={tr(dict, "settings.parentsSaved")}>
        <ToggleRow
          id="allowParentCheckInout"
          name="allowParentCheckInout"
          checked={permissions.checkInOut}
          label={tr(dict, "settings.parentsCheckInOut")}
          hint={tr(dict, "settings.allowParentCheckInOutHint")}
          accent={b.primaryColor}
        />
        <ToggleRow
          id="allowParentMediaTagging"
          name="allowParentMediaTagging"
          checked={permissions.mediaTagging}
          label={tr(dict, "settings.parentsMediaTagging")}
          hint={tr(dict, "settings.parentsMediaTaggingHint")}
          accent={b.primaryColor}
        />
        <ToggleRow
          id="allowParentChildData"
          name="allowParentChildData"
          checked={permissions.childData}
          label={tr(dict, "settings.parentsChildData")}
          hint={tr(dict, "settings.parentsChildDataHint")}
          accent={b.primaryColor}
        />
        <ToggleRow
          id="allowParentChildContacts"
          name="allowParentChildContacts"
          checked={permissions.childContacts}
          label={tr(dict, "settings.parentsChildContacts")}
          hint={tr(dict, "settings.parentsChildContactsHint")}
          accent={b.primaryColor}
        />
        <div className="mt-3">
          <button className="btn btn-primary" type="submit">{tr(dict, "common.save")}</button>
        </div>
      </InlineSaveForm>
    </div>
  );
}
