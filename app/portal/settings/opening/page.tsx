// KID-2568: Center > Opening — the working-hours editor as its own page
// (moved out of the old combined /portal/settings page, content unchanged).
import { redirect } from "next/navigation";
import { resolveTenantInstituteId } from "@/lib/tenant";
import { requireSession } from "@/lib/require";
import { isAdminRole } from "@/lib/role";
import { getWorkingHours } from "@/lib/store";
import { i18nForAccount } from "@/lib/i18n-session";
import { tr } from "@/lib/i18n";
import { WorkingHoursEditor } from "@/components/WorkingHoursEditor";

export const dynamic = "force-dynamic";

export default async function PortalSettingsOpeningPage() {
  const session = await requireSession();
  if (!isAdminRole(session.role)) {
    redirect("/portal/dashboard");
  }
  const { dict } = await i18nForAccount(session.accountId);
  const iid = await resolveTenantInstituteId();
  const week = iid ? await getWorkingHours(iid) : {};

  return (
    <div>
      <h1 className="title">{tr(dict, "settings.title")}</h1>
      <div className="card mb-4" id="working-hours">
        <h3 className="subtitle">{tr(dict, "settings.workingHoursTitle")}</h3>
        <p className="small muted">{tr(dict, "settings.workingHoursHint")}</p>
        <WorkingHoursEditor
          week={week}
          t={{
            day: tr(dict, "settings.day"),
            open: tr(dict, "settings.open"),
            close: tr(dict, "settings.close"),
            closed: tr(dict, "settings.closed"),
            save: tr(dict, "settings.saveWorkingHours"),
            help: tr(dict, "settings.workingHoursHelp"),
            saved: tr(dict, "settings.workingHoursSaved"),
            // KID-221: localized day names (Sunday first, matching DAY_LABELS)
            // + the "today" marker so the table follows the account locale.
            dayLabels: [
              "daySunday", "dayMonday", "dayTuesday", "dayWednesday", "dayThursday", "dayFriday", "daySaturday",
            ].map((k) => tr(dict, `settings.${k}`)),
            today: tr(dict, "settings.today"),
          }}
        />
      </div>
    </div>
  );
}
