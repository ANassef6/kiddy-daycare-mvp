// KID-2569: Settings > Communication > Messenger. Three center switches:
// staff<->parent messaging, staff<->staff messaging, and owner/admin
// monitoring of staff<->parent threads. Monitoring defaults OFF; when it is on,
// the read-only monitoring view and its audit log are reachable from here.
import { redirect } from "next/navigation";
import InlineSaveForm from "@/components/InlineSaveForm";
import Link from "next/link";
import { resolveTenantInstituteId } from "@/lib/tenant";
import { requireSession } from "@/lib/require";
import { isAdminRole } from "@/lib/role";
import { customPageGranted } from "@/lib/roles-store";
import { getInstitute, listThreadViewLog } from "@/lib/store";
import { saveMessengerSettingsAction } from "@/lib/actions";
import { i18nForAccount } from "@/lib/i18n-session";
import { fmtDateTimeFor, tr } from "@/lib/i18n";
import { messagingFlagsFromInstitute } from "@/lib/messaging-policy";

export const dynamic = "force-dynamic";

export default async function PortalSettingsMessengerPage(
  props: {
    searchParams?: Promise<{ saved?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const session = await requireSession();
  if (!isAdminRole(session.role) && !(await customPageGranted(session.accountId, "settings-messenger"))) {
    redirect("/portal/dashboard");
  }
  const { dict, locale, timeZone } = await i18nForAccount(session.accountId);
  const iid = await resolveTenantInstituteId();
  if (!iid) {
    redirect("/portal/dashboard");
  }
  const institute = await getInstitute(iid);
  const flags = messagingFlagsFromInstitute(institute);
  const log = flags.monitoring ? await listThreadViewLog(iid) : [];
  const t = (key: string) => tr(dict, key);

  return (
    <div>
      <h1 className="title">{t("settings.messengerSettingsTitle")}</h1>
      {searchParams?.saved === "1" && (
        <div
          role="status"
          className="card"
          style={{ padding: "10px 12px", marginBottom: 16, borderLeft: "4px solid #047857" }}
          dir="auto"
        >
          <bdi>{t("settings.communicationSaved")}</bdi>
        </div>
      )}
      <p className="subtitle">{t("settings.messengerSettingsHint")}</p>

      <InlineSaveForm className="card mb-4" action={saveMessengerSettingsAction} dict={dict} successMessage={t("settings.communicationSaved")}>
        <div className="field">
          <label className="label" htmlFor="messaging-staff-parent">
            {t("settings.messengerStaffParentEnabled")}
          </label>
          <input type="hidden" name="messagingStaffParentEnabled" value="0" />
          <div className="row" style={{ alignItems: "center", gap: 10 }}>
            <input
              id="messaging-staff-parent"
              name="messagingStaffParentEnabled"
              type="checkbox"
              value="1"
              style={{ width: 20, height: 20, flex: "none" }}
              defaultChecked={flags.staffParent}
            />
            <span className="small muted">{t("settings.messengerStaffParentEnabledHint")}</span>
          </div>
        </div>
        <div className="field">
          <label className="label" htmlFor="messaging-staff-staff">
            {t("settings.messengerStaffStaffEnabled")}
          </label>
          <input type="hidden" name="messagingStaffStaffEnabled" value="0" />
          <div className="row" style={{ alignItems: "center", gap: 10 }}>
            <input
              id="messaging-staff-staff"
              name="messagingStaffStaffEnabled"
              type="checkbox"
              value="1"
              style={{ width: 20, height: 20, flex: "none" }}
              defaultChecked={flags.staffStaff}
            />
            <span className="small muted">{t("settings.messengerStaffStaffEnabledHint")}</span>
          </div>
        </div>
        <div className="field">
          <label className="label" htmlFor="messaging-monitoring">
            {t("settings.messengerMonitoringEnabled")}
          </label>
          <input type="hidden" name="messagingMonitoringEnabled" value="0" />
          <div className="row" style={{ alignItems: "center", gap: 10 }}>
            <input
              id="messaging-monitoring"
              name="messagingMonitoringEnabled"
              type="checkbox"
              value="1"
              style={{ width: 20, height: 20, flex: "none" }}
              defaultChecked={flags.monitoring}
            />
            <span className="small muted">{t("settings.messengerMonitoringEnabledHint")}</span>
          </div>
        </div>
        <div className="mt-3">
          <button className="btn btn-primary" type="submit">
            {t("settings.saveCenterDetails")}
          </button>
        </div>
      </InlineSaveForm>

      {flags.monitoring && (
        <div className="card">
          <div className="row" style={{ justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <h3 className="subtitle" style={{ margin: 0 }}>
              {t("settings.messengerMonitoringTitle")}
            </h3>
            <Link className="btn btn-ghost small" href="/portal/settings/messenger/monitor">
              {t("settings.messengerMonitoringLink")}
            </Link>
          </div>
          <h4 className="subtitle" style={{ marginTop: 16 }}>
            {t("settings.messengerMonitoringLog")}
          </h4>
          {log.length === 0 ? (
            <p className="muted small">{t("settings.messengerMonitoringLogEmpty")}</p>
          ) : (
            <table className="data">
              <thead>
                <tr>
                  <th>{t("settings.messengerMonitoringThread")}</th>
                  <th>{t("settings.messengerMonitoringViewedBy")}</th>
                  <th>{t("settings.messengerMonitoringViewedAt")}</th>
                </tr>
              </thead>
              <tbody>
                {log.map((entry: Record<string, unknown>) => (
                  <tr key={String(entry.id)}>
                    <td style={{ fontWeight: 600 }}>
                      {String(entry.thread_title ?? "—")}
                    </td>
                    <td>{String(entry.viewer_name ?? "—")}</td>
                    <td>{fmtDateTimeFor(locale, String(entry.viewed_at ?? ""), timeZone)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}
