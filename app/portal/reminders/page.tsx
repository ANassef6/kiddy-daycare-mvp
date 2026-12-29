import { redirect } from "next/navigation";
import { resolveTenantInstituteId } from "@/lib/tenant";
import { requireSession } from "@/lib/require";
import { isAdminRole } from "@/lib/role";
import { i18nForAccount } from "@/lib/i18n-session";
import { tr, fmtDateTimeFor } from "@/lib/i18n";
import {
  getReminderSetting,
  listReminderFollowUps,
  reminderAnalytics,
  reminderPushDeliveryStats,
} from "@/lib/reminders";
import { saveReminderSettingAction } from "@/lib/actions";
import type { NotificationPayload } from "@/lib/store";

export const dynamic = "force-dynamic";

// KID-2644: the staff/owner reminders surface. Every staff member sees who
// read or answered each reminder for their assigned children; unanswered
// items are the follow-up list (call the family — no external messaging).
// Owner/admin additionally configure reminder timing + the attendance cutoff
// and read the analytics block. Permission split mirrors KID-105: page for
// all staff, settings/analytics admin-only.

function parsePayload(raw: unknown): NotificationPayload {
  try {
    return JSON.parse(String(raw ?? "{}")) as NotificationPayload;
  } catch {
    return {};
  }
}

function reminderResponseLabel(
  t: (key: string, vars?: Record<string, string | number>) => string,
  response: string,
  willPayDate: string | null
): string {
  const key =
    response === "pay_now"
      ? "parent.reminderResponsePayNow"
      : response === "will_pay"
        ? "parent.reminderResponseWillPay"
        : response === "call_me"
          ? "parent.reminderResponseCallMe"
          : response === "running_late"
            ? "parent.reminderResponseRunningLate"
            : response === "absent_today"
              ? "parent.reminderResponseAbsentToday"
              : null;
  if (!key) return response;
  return t(key, { date: willPayDate ?? "" });
}

export default async function PortalRemindersPage(
  props: {
    searchParams?: Promise<{ saved?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const session = await requireSession();
  const { locale, dict, timeZone } = await i18nForAccount(session.accountId);
  const t = (key: string, vars?: Record<string, string | number>) => tr(dict, key, vars);
  const iid = await resolveTenantInstituteId();
  if (!iid) redirect("/portal/dashboard");
  const admin = isAdminRole(session.role);
  const setting = await getReminderSetting(iid);
  const followUps = await listReminderFollowUps(iid, 100, { accountId: session.accountId });
  const analytics = admin ? await reminderAnalytics(iid, 30) : null;
  // KID-2647: plain staff see a short delivery-health line (7-day window);
  // owners read the full rate in the analytics block below (30-day window).
  const staffPushStats = admin ? null : await reminderPushDeliveryStats(iid, 7);
  const pct = (num: number, den: number): string =>
    den > 0 ? `${Math.round((num / den) * 100)}%` : "—";

  return (
    <div>
      <h1 className="title">{t("parent.remindersPageTitle")}</h1>
      <p className="subtitle">{t("parent.remindersPageSubtitle")}</p>
      {!admin && (
        <p className="small muted">{t("parent.remindersStaffNote")}</p>
      )}
      {!admin && staffPushStats && (
        <p className="small muted">
          {t("parent.remindersPushFailuresStaff", {
            failures: staffPushStats.failures,
            attempts: staffPushStats.attempts,
            rate: pct(staffPushStats.failures, staffPushStats.attempts),
          })}
        </p>
      )}
      {searchParams?.saved === "settings" && (
        <div className="card mb-4" role="status">
          <strong>{t("parent.remindersSettingsSaved")}</strong>
        </div>
      )}

      {admin && (
        <div className="card mb-4">
          <h3 className="subtitle">{t("parent.remindersSettingsTitle")}</h3>
          <form action={saveReminderSettingAction}>
            <div className="row" style={{ gap: 16, flexWrap: "wrap" }}>
              <div>
                <label className="label small" htmlFor="feeBeforeDays">
                  {t("parent.remindersFeeBefore")}
                </label>
                <input
                  type="number" id="feeBeforeDays" name="feeBeforeDays" min={0} max={30}
                  defaultValue={setting.feeBeforeDays} style={{ maxWidth: 90 }}
                />
              </div>
              <div className="row" style={{ gap: 6, alignItems: "center" }}>
                <input
                  type="checkbox" id="feeOnDue" name="feeOnDue" value="1"
                  defaultChecked={setting.feeOnDue}
                />
                <label htmlFor="feeOnDue" className="small" style={{ fontWeight: 600 }}>
                  {t("parent.remindersFeeOnDue")}
                </label>
              </div>
              <div>
                <label className="label small" htmlFor="feeAfterDays">
                  {t("parent.remindersFeeAfter")}
                </label>
                <input
                  type="number" id="feeAfterDays" name="feeAfterDays" min={0} max={60}
                  defaultValue={setting.feeAfterDays} style={{ maxWidth: 90 }}
                />
              </div>
              <div>
                <label className="label small" htmlFor="attendanceCutoff">
                  {t("parent.remindersCutoff")}
                </label>
                <input
                  type="time" id="attendanceCutoff" name="attendanceCutoff"
                  defaultValue={setting.attendanceCutoff}
                />
              </div>
            </div>
            <p className="small muted mt-2">{t("parent.remindersCutoffHint")}</p>
            <button className="btn btn-primary mt-3" type="submit">
              {t("parent.remindersSave")}
            </button>
          </form>
        </div>
      )}

      <div className="card mb-4">
        <h3 className="subtitle">{t("parent.remindersFollowUp")}</h3>
        {followUps.length === 0 ? (
          <p className="muted">{t("parent.notificationsEmpty")}</p>
        ) : (
          <table className="data">
            <thead>
              <tr>
                <th>{t("parent.remindersColChild")}</th>
                <th>{t("parent.remindersColResponse")}</th>
                <th>{t("parent.reminderAnsweredPrefix")}</th>
                <th>{t("parent.remindersColWhen")}</th>
              </tr>
            </thead>
            <tbody>
              {followUps.map((row) => {
                const payload = parsePayload(row.payload);
                const answered = row.response !== null && row.response !== undefined;
                const isFee = String(row.kind) === "fee_reminder";
                const childName = String(payload.childName ?? "");
                const title = isFee
                  ? `${String(payload.description ?? "")} · ${String(payload.amount ?? "")}`
                  : t("feed.attendanceExceptionTitle", {
                      child: childName,
                      cutoff: String(payload.cutoff ?? ""),
                    });
                return (
                  <tr key={String(row.notification_id)}>
                    <td>
                      <div style={{ fontWeight: 600 }}>{childName}</div>
                      <div className="small muted">{title}</div>
                    </td>
                    <td>
                      <span className={`small ${row.read_at ? "muted" : ""}`} style={{ fontWeight: row.read_at ? 400 : 700 }}>
                        {row.read_at ? t("parent.remindersReadLabel") : t("parent.remindersUnreadLabel")}
                      </span>
                    </td>
                    <td>
                      {answered ? (
                        <div>
                          <div className="small">{t("parent.remindersAnsweredBy", { name: String(row.parent_name ?? "") })}</div>
                          <div className="small muted">
                            {reminderResponseLabel(
                              t,
                              String(row.response),
                              row.will_pay_date ? String(row.will_pay_date) : null
                            )}
                          </div>
                        </div>
                      ) : (
                        <span className="small" style={{ color: "#b45309", fontWeight: 700 }}>
                          {t("parent.remindersNoResponse")}
                        </span>
                      )}
                    </td>
                    <td className="small muted">
                      {fmtDateTimeFor(locale, String(row.created_at), timeZone)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {followUps.some((r) => r.response === null || r.response === undefined) && (
          <p className="small muted mt-2">
            {t("parent.remindersFollowUp")}: {followUps.filter((r) => r.response === null || r.response === undefined).length}
          </p>
        )}
      </div>

      {analytics && (
        <div className="card mb-4">
          <h3 className="subtitle">{t("parent.remindersAnalyticsTitle")}</h3>
          <table className="data">
            <tbody>
              <tr>
                <td>{t("parent.remindersActivation")}</td>
                <td style={{ fontWeight: 600 }}>
                  {t("parent.remindersInvitesAccepted", {
                    accepted: analytics.invitesAccepted,
                    total: analytics.invitesTotal,
                  })}
                  {" · "}
                  {pct(analytics.invitesAccepted, analytics.invitesTotal)}
                </td>
              </tr>
              <tr>
                <td>{t("parent.remindersActiveParents")}</td>
                <td style={{ fontWeight: 600 }}>
                  {analytics.activeParents7d} / {analytics.parentAccountsTotal}
                  {" · "}
                  {pct(analytics.activeParents7d, analytics.parentAccountsTotal)}
                </td>
              </tr>
              <tr>
                <td>{t("parent.remindersRemindersSent")}</td>
                <td style={{ fontWeight: 600 }}>{analytics.remindersSent}</td>
              </tr>
              <tr>
                <td>{t("parent.remindersOpenRate")}</td>
                <td style={{ fontWeight: 600 }}>{pct(analytics.remindersRead, analytics.remindersSent)}</td>
              </tr>
              <tr>
                <td>{t("parent.remindersAckRate")}</td>
                <td style={{ fontWeight: 600 }}>{pct(analytics.remindersAnswered, analytics.remindersSent)}</td>
              </tr>
              <tr>
                <td>{t("parent.remindersPushFailureRate")}</td>
                <td style={{ fontWeight: 600 }}>
                  {analytics.pushDeliveryAttempts > 0
                    ? t("parent.remindersPushFailuresValue", {
                        failures: analytics.pushDeliveryFailures,
                        attempts: analytics.pushDeliveryAttempts,
                        rate: pct(analytics.pushDeliveryFailures, analytics.pushDeliveryAttempts),
                      })
                    : "—"}
                </td>
              </tr>
              <tr>
                <td>{t("parent.remindersCollect")}</td>
                <td style={{ fontWeight: 600 }}>
                  {analytics.avgDaysToCollect === null ? "—" : analytics.avgDaysToCollect.toFixed(1)}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
