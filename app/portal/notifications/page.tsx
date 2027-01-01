import Link from "next/link";
import { resolveTenantInstituteId } from "@/lib/tenant";
import { requireSession } from "@/lib/require";
import { i18nForAccount } from "@/lib/i18n-session";
import { feedCopyFor, fmtDateFor, fmtDateTimeFor, tr, type Dict, type Locale } from "@/lib/i18n";
import {
  listNotificationsFor,
  notificationViewCopy,
  recentActivityFeed,
  type ActivityItem,
  type NotificationPayload,
} from "@/lib/store";
import NotificationsCenter from "@/components/NotificationsCenter";
import { staffNotificationHref } from "@/lib/notification-routes";

export const dynamic = "force-dynamic";

const TYPE_ICONS: Record<string, string> = {
  newsfeed: "📰",
  homework: "📝",
  supplies: "📦",
  billing: "💳",
  attendance: "⏰",
  incidents: "⚠️",
  messages: "💬",
  daily_report: "📋",
};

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

// KID-685/KID-2609: staff deep links land on the portal pages the role can
// actually open. The shared staffNotificationHref maps every durable kind
// (including consents, activities, observations, incidents, closures and
// surveys) so no row is ever a dead click; pickup_time keeps its explicit
// KID-1385 child-profile link here too.
function staffHrefFor(kind: string, parsed: NotificationPayload): string {
  // KID-1385: a pickup-time notification opens the child's portal profile.
  if (kind === "pickup_time") {
    const childId = parsed.childId ? String(parsed.childId) : "";
    return childId ? `/portal/children/${childId}` : "/portal/attendance";
  }
  return staffNotificationHref(kind, parsed);
}

function ActivityRow({ item, locale, dict, timeZone }: { item: ActivityItem; locale: Locale; dict: Dict; timeZone: string }) {
  const when = new Date(item.timestamp);
  const timeAgoText = timeAgo(locale, dict, when, timeZone);
  return (
    <div className="list-item" style={{ alignItems: "flex-start", gap: 12 }}>
      <span style={{ fontSize: 20 }} aria-hidden="true">{TYPE_ICONS[item.type] ?? "•"}</span>
      {/* KID-2609: the whole activity row opens its topic, not only its title. */}
      <Link
        href={item.link}
        style={{ flex: 1, minWidth: 0, display: "block", textDecoration: "none", color: "inherit" }}
      >
        <div className="row" style={{ justifyContent: "space-between", gap: 8 }}>
          <span className="small" style={{ fontWeight: 700, color: "var(--brand-primary)" }}>
            {item.title}
          </span>
          <span className="small muted" title={fmtDateTimeFor(locale, item.timestamp, timeZone)}>{timeAgoText}</span>
        </div>
        {item.body && <p className="small muted" style={{ margin: "4px 0 0", whiteSpace: "pre-line" }}>{item.body}</p>}
        {item.meta && <div className="small muted mt-1">{item.meta}</div>}
      </Link>
    </div>
  );
}

export default async function PortalNotificationsPage() {
  const session = await requireSession();
  const { locale, dict, timeZone } = await i18nForAccount(session.accountId);
  const t = (key: string, vars?: Record<string, string | number>) => tr(dict, key, vars);
  const iid = await resolveTenantInstituteId();

  // KID-685 (KID-488 D8): the bell counts the durable `notification` rows for
  // the signed-in account, so this page lists exactly those rows — newest
  // first, with per-row read state and a server-scoped Mark-all-as-read —
  // instead of only the derived activity feed. The tenant filter mirrors
  // /child/notifications: a row from another center never lands on the page,
  // and the count the bell shows is always clearable here.
  const [rows, feed] = await Promise.all([
    listNotificationsFor(session.accountId, 50),
    iid ? recentActivityFeed(String(iid), session.accountId, 50, feedCopyFor(locale, timeZone)) : [],
  ]);
  const filtered = rows.filter((r) => !r.institute_id || String(r.institute_id) === String(iid ?? ""));
  const copy = feedCopyFor(locale, timeZone);
  const viewRows = filtered.map((row) => {
    const unread = row.read_at === null || row.read_at === undefined;
    let parsed: NotificationPayload = {};
    try {
      parsed = JSON.parse(String(row.payload ?? "{}"));
    } catch (err) {
      console.error("KID-685 malformed notification payload:", err, String(row.id ?? ""));
    }
    const kind = String(row.kind ?? "");
    const view = notificationViewCopy(kind, parsed, copy);
    return {
      id: String(row.id),
      unread,
      title: view.title,
      body: view.body ?? "",
      meta: view.meta ?? "",
      href: staffHrefFor(kind, parsed),
      fullTime: fmtDateTimeFor(locale, String(row.created_at), timeZone),
      timeAgo: timeAgo(locale, dict, new Date(String(row.created_at)), timeZone),
    };
  });

  return (
    <div>
      <div className="row" style={{ alignItems: "center", justifyContent: "space-between" }}>
        <h1 className="title">{t("notifications.title")}</h1>
        <Link className="btn btn-ghost small" href="/portal/account">{t("notifications.managePrefs")}</Link>
      </div>
      <p className="subtitle">{t("notifications.subtitle")}</p>

      <NotificationsCenter rows={viewRows} dict={dict} internalLinks />

      <h2 className="title mt-4" style={{ fontSize: 20 }}>{t("notifications.activityTitle")}</h2>
      <div className="card">
        {feed.length === 0 ? (
          <p className="muted">{tr(dict, "notifications.noActivity")}</p>
        ) : (
          <div>
            {feed.map((item) => (
              <ActivityRow key={`${item.type}-${item.id}`} item={item} locale={locale} dict={dict} timeZone={timeZone} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
