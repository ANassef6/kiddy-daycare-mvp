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
import { reminderResponsesForAccount } from "@/lib/reminders";
import NotificationsCenter from "@/components/NotificationsCenter";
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
  const viewRows = filtered.map((row) => {
    const unread = row.read_at === null || row.read_at === undefined;
    let parsed: NotificationPayload = {};
    try {
      parsed = JSON.parse(String(row.payload ?? "{}"));
    } catch (err) {
      console.error("KID-474 malformed notification payload:", err, String(row.id ?? ""));
    }
    const view = notificationViewCopy(String(row.kind ?? ""), parsed, copy);
    const href = `/api/notifications/open?id=${encodeURIComponent(String(row.id))}`;
    // KID-2609: keep the entity target on the row (used as the link title)
    // while the open route marks the row read and performs the redirect.
    const targetHint = parentNotificationHref(String(row.kind ?? ""), parsed);
    const when = new Date(String(row.created_at));
    const rowKind = String(row.kind ?? "");
    const isReminder = rowKind === "fee_reminder" || rowKind === "attendance_exception";
    const answered = remindersAnswered.get(String(row.id));
    return {
      id: String(row.id),
      unread,
      title: view.title,
      body: view.body ?? "",
      meta: view.meta ?? "",
      href,
      targetHint,
      fullTime: fmtDateTimeFor(locale, String(row.created_at), timeZone),
      timeAgo: timeAgo(locale, dict, when, timeZone),
      reminder: isReminder
        ? {
            kind: rowKind === "fee_reminder" ? ("fee" as const) : ("attendance" as const),
            answered: answered
              ? {
                  response: String(answered.response ?? ""),
                  willPayDate: answered.will_pay_date ? String(answered.will_pay_date) : null,
                }
              : null,
          }
        : undefined,
    };
  });

  return (
    <div>
      <div className="row" style={{ alignItems: "center", justifyContent: "space-between" }}>
        <h1 className="title">{t("parent.notificationsTitle")}</h1>
        <Link className="btn btn-ghost small" href="/child/settings">
          {t("parent.notifPrefsTitle")}
        </Link>
      </div>
      <p className="subtitle">{t("parent.notificationsSubtitle")}</p>

      <NotificationsCenter rows={viewRows} dict={dict} />
    </div>
  );
}
