import { requireSession } from "@/lib/require";
import InlineSaveForm from "@/components/InlineSaveForm";
import { ensureSchema } from "@/lib/db";
import { getAccount, mustChangePasswordFor } from "@/lib/auth";
import { i18nForAccount } from "@/lib/i18n-session";
import { tr } from "@/lib/i18n";
import { getNotificationPrefs, PARENT_NOTIFICATION_ACTIVITIES } from "@/lib/store";
import { getReminderPref } from "@/lib/reminders";
import { saveParentNotificationPrefsAction, saveReminderPrefsAction } from "@/lib/actions";
import LanguageSettingsCard from "@/components/LanguageSettingsCard";
import ChangePasswordCard from "@/components/ChangePasswordCard";
import PushNotificationsCard from "@/components/PushNotificationsCard";

export const dynamic = "force-dynamic";

// KID-474: parent notification settings — one toggle per activity that can
// reach a parent, persisted in notification_pref (server-enforced: the emit
// path skips in-app delivery for disabled rows; no row defaults to enabled).
const PARENT_ACTIVITY_LABEL_KEYS: Record<string, string> = {
  messages: "parent.prefMessages",
  daily_report: "parent.prefDailyReport",
  newsfeed: "parent.prefNewsfeed",
  events: "parent.prefEvents",
  attendance: "parent.prefAttendance",
  incidents: "parent.prefIncidents",
  billing: "parent.prefBilling",
  consents: "parent.prefConsents",
  activities: "parent.prefActivities",
  observations: "parent.prefObservations",
};

export default async function ParentSettingsPage(
  props: {
    searchParams: Promise<{ saved?: string; pw?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const session = await requireSession();
  const { locale, dict } = await i18nForAccount(session.accountId);
  await ensureSchema();
  const prefs = await getNotificationPrefs(session.accountId);
  // KID-2644: digest + quiet-hours state for the reminder prefs card.
  const reminderPrefs = await getReminderPref(session.accountId);
  // KID-495: temp-password parents get the same non-blocking hint + change
  // password card as staff/admin (pw= rides the action's redirect feedback).
  const tempPasswordFlagged = mustChangePasswordFor(await getAccount(session.accountId));
  const pwStatus = searchParams.pw;

  const on = (activity: string, channel: string) => {
    const hit = (prefs as { activity: string; channel: string; enabled: unknown }[]).find(
      (p) => p.activity === activity && p.channel === channel
    );
    // KID-480: a missing row defaults to enabled for inapp AND push (browser
    // permission is the push consent); email stays opt-in.
    return hit ? Number(hit.enabled) !== 0 : channel !== "email";
  };

  const pushLabels = {
    title: tr(dict, "parent.pushTitle"),
    hint: tr(dict, "parent.pushHint"),
    enable: tr(dict, "parent.pushEnable"),
    disable: tr(dict, "parent.pushDisable"),
    enabled: tr(dict, "parent.pushEnabled"),
    denied: tr(dict, "parent.pushDenied"),
    unsupported: tr(dict, "parent.pushUnsupported"),
    notConfigured: tr(dict, "parent.pushNotConfigured"),
    testButton: tr(dict, "parent.pushTestButton"),
    testSent: tr(dict, "parent.pushTestSent"),
    stale: tr(dict, "parent.pushStale"),
    soundLabel: tr(dict, "parent.soundLabel"),
    soundHint: tr(dict, "parent.soundHint"),
  };

  return (
    <div>
      <h1 className="title">{tr(dict, "account.settingsTitle")}</h1>
      <LanguageSettingsCard locale={locale} dict={dict} />

      {/* KID-495: change-password card for parent accounts (same action as
          staff/admin; GoTrue + app hash both updated, flag cleared). */}
      <ChangePasswordCard dict={dict} status={pwStatus} />
      {tempPasswordFlagged && pwStatus !== "changed" && (
        <div
          className="card mb-4"
          role="alert"
          style={{ borderLeft: "4px solid #b45309", background: "#fffbeb" }}
        >
          <strong>{tr(dict, "account.tempPasswordFlagged")}</strong>
        </div>
      )}
      <div className="card mb-4">
        <PushNotificationsCard labels={pushLabels} />
      </div>

      <div className="card mb-4">
        <h3 className="subtitle">{tr(dict, "parent.notifPrefsTitle")}</h3>
        <p className="small muted">{tr(dict, "parent.notifPrefsHint")}</p>
        {searchParams.saved && (
          <div className="card mb-3" role="status">
            <strong>{tr(dict, "parent.notifPrefsSaved")}</strong>
          </div>
        )}
        <InlineSaveForm action={saveParentNotificationPrefsAction} dict={dict} successMessage={tr(dict, "parent.notifPrefsSaved")}>
          <table className="data">
            <thead>
              <tr>
                <th scope="col">{tr(dict, "account.activity")}</th>
                <th scope="col" title={tr(dict, "parent.notifChannelEmailHint")}>{tr(dict, "account.email")}</th>
                <th scope="col" title={tr(dict, "parent.notifChannelInAppHint")}>{tr(dict, "account.inApp")}</th>
                <th scope="col" title={tr(dict, "parent.notifChannelPushHint")}>{tr(dict, "account.push")}</th>
              </tr>
            </thead>
            <tbody>
              {(PARENT_NOTIFICATION_ACTIVITIES as readonly string[]).map((a) => {
                const activityLabel = tr(dict, PARENT_ACTIVITY_LABEL_KEYS[a] ?? a);
                const emailLabel = tr(dict, "account.email");
                const inAppLabel = tr(dict, "account.inApp");
                const pushLabel = tr(dict, "account.push");
                return (
                  <tr key={a}>
                    <td data-label={tr(dict, "account.activity")} style={{ fontWeight: 600 }}>{activityLabel}</td>
                    <td data-label={emailLabel}>
                      <input
                        type="checkbox"
                        name={`${a}_email`}
                        defaultChecked={on(a, "email")}
                        aria-label={tr(dict, "parent.notifToggleAria", { activity: activityLabel, channel: emailLabel })}
                      />
                    </td>
                    <td data-label={inAppLabel}>
                      <input
                        type="checkbox"
                        name={`${a}_inapp`}
                        defaultChecked={on(a, "inapp")}
                        aria-label={tr(dict, "parent.notifToggleAria", { activity: activityLabel, channel: inAppLabel })}
                      />
                    </td>
                    <td data-label={pushLabel}>
                      <input
                        type="checkbox"
                        name={`${a}_push`}
                        defaultChecked={on(a, "push")}
                        aria-label={tr(dict, "parent.notifToggleAria", { activity: activityLabel, channel: pushLabel })}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <button className="btn btn-primary mt-3" type="submit">
            {tr(dict, "parent.savePrefs")}
          </button>
        </InlineSaveForm>
      </div>

      {/* KID-2644: digest + quiet hours for reminders. The in-app inbox always
          receives every reminder; these only gate the immediate push for
          non-urgent kinds. Urgent reminders (attendance exceptions, due and
          overdue fees) ignore both settings by design. */}
      <div className="card mb-4">
        <h3 className="subtitle">{tr(dict, "parent.reminderPrefsTitle")}</h3>
        <p className="small muted">{tr(dict, "parent.reminderPrefsHint")}</p>
        {searchParams.saved === "reminders" && (
          <div className="card mb-3" role="status">
            <strong>{tr(dict, "parent.reminderPrefsSaved")}</strong>
          </div>
        )}
        <form action={saveReminderPrefsAction}>
          <div className="row" style={{ gap: 8, alignItems: "center" }}>
            <input type="checkbox" id="digestEnabled" name="digestEnabled" value="1" defaultChecked={reminderPrefs.digestEnabled} />
            <label htmlFor="digestEnabled" className="small" style={{ fontWeight: 600 }}>
              {tr(dict, "parent.reminderPrefsDigest")}
            </label>
          </div>
          <div className="row mt-3" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <label className="small" style={{ fontWeight: 600 }} htmlFor="quietStart">
              {tr(dict, "parent.reminderPrefsQuietFrom")}
            </label>
            <input type="time" id="quietStart" name="quietStart" defaultValue={reminderPrefs.quietStart ?? ""} />
            <label className="small" htmlFor="quietEnd">
              {tr(dict, "parent.reminderPrefsQuietUntil")}
            </label>
            <input type="time" id="quietEnd" name="quietEnd" defaultValue={reminderPrefs.quietEnd ?? ""} />
          </div>
          <button className="btn btn-primary mt-3" type="submit">
            {tr(dict, "parent.savePrefs")}
          </button>
        </form>
      </div>
    </div>
  );
}
