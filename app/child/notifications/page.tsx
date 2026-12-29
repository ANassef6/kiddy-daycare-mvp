import Link from "next/link";
import { resolveTenantInstituteId } from "@/lib/tenant";
import { requireSession } from "@/lib/require";
import { i18nForAccount } from "@/lib/i18n-session";
import { feedCopyFor, fmtDateFor, fmtDateTimeFor, tr, type Dict, type Locale } from "@/lib/i18n";
import {
  listNotificationsFor,
  notificationViewCopy,
  type NotificationPayload,
} from "@/lib/store";
import { markNotificationReadAction, respondReminderAction } from "@/lib/actions";
import { reminderResponsesForAccount } from "@/lib/reminders";
import { parentNotificationHref } from "@/lib/notification-routes";

export const dynamic = "force-dynamic";

// KID-474: the parent notification center — a chronological list over the
// durable `notification` table (0031) with per-account read state, served
// for any authenticated tenant account (parents get family/message/report
// emissions; staff keep the KID-221 derived feed at /portal/notifications).
function timeAgo(locale: Locale, dict: Dict, when: Date, timeZone: string): string {
  const diffMs = Date.now() - when.getTime();
  const diffMin = Math.floor(diffMs / 60000);
  const diffHour = Math.floor(diffMin / 60);
  const diffDay = Math.floor(diffHour / 24);
  if (diffMin < 1) return tr(dict, "parent.notificationsJustNow");
  if (diffMin < 60) return tr(dict, "parent.notificationsMinutesAgo", { count: diffMin });
  if (diffHour < 24) return tr(dict, "parent.notificationsHoursAgo", { count: diffHour });
  if (diffDay < 7) return tr(dict, "parent.notificationsDaysAgo", { count: diffDay });
  return fmtDateFor(locale, when, timeZone);
}

export default async function ChildNotificationsPage() {
  const session = await requireSession();
  const { locale, dict, timeZone } = await i18nForAccount(session.accountId);
  const t = (key: string, vars?: Record<string, string | number>) => tr(dict, key, vars);
  const iid = await resolveTenantInstituteId();
  const rows = await listNotificationsFor(session.accountId, 50);
  // KID-2644: this account's reminder answers, keyed by notification id, so
  // reminder cards render their answered state instead of the action buttons.
  const reminderRows = await reminderResponsesForAccount(session.accountId);
  const remindersAnswered = new Map(reminderRows.map((r) => [String(r.notification_id), r]));
  const filtered = rows.filter((r) => !r.institute_id || String(r.institute_id) === String(iid ?? ""));
  const copy = feedCopyFor(locale, timeZone);

  // KID-2644: localize a stored response value for the answered-state line.
  const reminderResponseLabel = (response: string, willPayDate: string | null): string => {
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
    return tr(dict, key, { date: willPayDate ?? "" });
  };

  return (
    <div>
      <div className="row" style={{ alignItems: "center", justifyContent: "space-between" }}>
        <h1 className="title">{t("parent.notificationsTitle")}</h1>
        <Link className="btn btn-ghost small" href="/child/settings">
          {t("parent.notifPrefsTitle")}
        </Link>
      </div>
      <p className="subtitle">{t("parent.notificationsSubtitle")}</p>

      {filtered.length > 0 && (
        <form action={markNotificationReadAction} className="mb-4">
          <input type="hidden" name="id" value="all" />
          <button className="btn btn-primary small" type="submit">
            {t("parent.notificationsMarkAll")}
          </button>
        </form>
      )}

      <div className="card">
        {filtered.length === 0 ? (
          <p className="muted">{t("parent.notificationsEmpty")}</p>
        ) : (
          <div>
            {filtered.map((row) => {
              const unread = row.read_at === null || row.read_at === undefined;
              let parsed: NotificationPayload = {};
              try {
                parsed = JSON.parse(String(row.payload ?? "{}"));
              } catch (err) {
                console.error("KID-474 malformed notification payload:", err, String(row.id ?? ""));
              }
              const view = notificationViewCopy(String(row.kind ?? ""), parsed, copy);
              const target = parentNotificationHref(String(row.kind ?? ""), parsed);
              const href = `/api/notifications/open?id=${encodeURIComponent(String(row.id))}`;
              const when = new Date(String(row.created_at));
              return (
                <div
                  key={String(row.id)}
                  className="list-item"
                  style={{
                    alignItems: "flex-start",
                    gap: 12,
                    borderLeft: unread ? "3px solid var(--brand-primary)" : undefined,
                    paddingLeft: unread ? 10 : 13,
                  }}
                >
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="row" style={{ justifyContent: "space-between", gap: 8 }}>
                      <a href={href} title={target} className="small" style={{ fontWeight: unread ? 700 : 500, color: "var(--brand-primary)" }}>
                        {view.title}
                      </a>
                      <span className="small muted" title={fmtDateTimeFor(locale, String(row.created_at), timeZone)}>
                        {timeAgo(locale, dict, when, timeZone)}
                      </span>
                    </div>
                    {view.body && <p className="small muted" style={{ margin: "4px 0 0", whiteSpace: "pre-line" }}>{view.body}</p>}
                    {view.meta && <div className="small muted mt-1">{view.meta}</div>}
                    {/* KID-2644: reminder response actions. A response records
                        the parent's answer only — it never marks the invoice
                        paid (only staff or the payment flow does that) and
                        never auto-marks the child absent. */}
                    {(String(row.kind) === "fee_reminder" || String(row.kind) === "attendance_exception") && (
                      (() => {
                        const answered = remindersAnswered.get(String(row.id));
                        const isFee = String(row.kind) === "fee_reminder";
                        if (answered) {
                          return (
                            <div className="small mt-1" style={{ color: "var(--brand-primary)", fontWeight: 600 }}>
                              {t("parent.reminderAnsweredPrefix")}{" "}
                              {reminderResponseLabel(
                                String(answered.response ?? ""),
                                answered.will_pay_date ? String(answered.will_pay_date) : null
                              )}
                            </div>
                          );
                        }
                        if (isFee) {
                          return (
                            <div className="row mt-2" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                              <form action={respondReminderAction} style={{ margin: 0 }}>
                                <input type="hidden" name="notificationId" value={String(row.id)} />
                                <input type="hidden" name="response" value="pay_now" />
                                <button className="btn btn-accent small" type="submit">
                                  {t("parent.reminderPayNow")}
                                </button>
                              </form>
                              <form action={respondReminderAction} className="row" style={{ margin: 0, gap: 6, alignItems: "center" }}>
                                <input type="hidden" name="notificationId" value={String(row.id)} />
                                <input type="hidden" name="response" value="will_pay" />
                                <label className="small muted" htmlFor={`willpay-${String(row.id)}`}>
                                  {t("parent.reminderWillPay")}
                                </label>
                                <input type="date" id={`willpay-${String(row.id)}`} name="willPayDate" required style={{ maxWidth: 160 }} />
                                <button className="btn btn-primary small" type="submit">
                                  {t("parent.reminderOk")}
                                </button>
                              </form>
                              <form action={respondReminderAction} style={{ margin: 0 }}>
                                <input type="hidden" name="notificationId" value={String(row.id)} />
                                <input type="hidden" name="response" value="call_me" />
                                <button className="btn btn-ghost small" type="submit">
                                  {t("parent.reminderCallMe")}
                                </button>
                              </form>
                            </div>
                          );
                        }
                        return (
                          <div className="row mt-2" style={{ gap: 8, flexWrap: "wrap" }}>
                            <form action={respondReminderAction} style={{ margin: 0 }}>
                              <input type="hidden" name="notificationId" value={String(row.id)} />
                              <input type="hidden" name="response" value="running_late" />
                              <button className="btn btn-primary small" type="submit">
                                {t("parent.reminderRunningLate")}
                              </button>
                            </form>
                            <form action={respondReminderAction} style={{ margin: 0 }}>
                              <input type="hidden" name="notificationId" value={String(row.id)} />
                              <input type="hidden" name="response" value="absent_today" />
                              <button className="btn btn-ghost small" type="submit">
                                {t("parent.reminderAbsentToday")}
                              </button>
                            </form>
                          </div>
                        );
                      })()
                    )}
                  </div>
                  {unread && (
                    <form action={markNotificationReadAction} style={{ margin: 0 }}>
                      <input type="hidden" name="id" value={String(row.id)} />
                      <button className="btn btn-ghost small" type="submit" aria-label={t("parent.notificationsUnreadAria")}>
                        {t("parent.notificationsMarkOne")}
                      </button>
                    </form>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
