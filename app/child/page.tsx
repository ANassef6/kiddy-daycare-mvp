import { requireSession } from "@/lib/require";
import { familiesForAccount, todayStatus, closingBannerFor } from "@/lib/store";
import { i18nForAccount } from "@/lib/i18n-session";
import { fmtTimeFor, tr } from "@/lib/i18n";
import ChildCard from "@/components/ChildCard";
import ClosingDayBanner from "@/components/ClosingDayBanner";
import { recordToolUsage } from "@/lib/tool-usage";

export const dynamic = "force-dynamic";

export default async function MyChildrenPage() {
  const session = await requireSession();
  await recordToolUsage({ instituteId: null, accountId: session.accountId, toolKey: "dashboard", source: "child", metadata: null });
  const { locale, dict, timeZone } = await i18nForAccount(session.accountId);
  const t = (key: string, vars?: Record<string, string | number>) => tr(dict, key, vars);
  const families = await familiesForAccount(session.accountId);

  if (families.length === 0) {
    return (
      <div className="card mt-5">
        <h1 className="title">{t("child.noChildrenLinked")}</h1>
        <p className="subtitle">
          {t("child.noChildrenHint")}
          <a className="mt-3 btn btn-primary" href="/register">{t("child.activateInvite")}</a>
        </p>
      </div>
    );
  }

  const withStatus = await Promise.all(
    families.map(async (child: any) => {
      const status = await todayStatus(child.id);
      return { child, status };
    })
  );

  const closingBanner = await closingBannerFor(
    String(families[0]?.institute_id ?? ""),
    families.map((c: any) => c.room_id)
  );
  return (
    <div>
      <h1 className="title">{t("child.myChildren")}</h1>
      <ClosingDayBanner data={closingBanner} dict={dict} />
      <div className="grid">
        {withStatus.map(({ child, status }: any) => {
          const seen = status.isCheckedIn;
          return (
            <ChildCard key={child.id} href={`/child/${child.id}`}>
              <div className="status-card">
                <div>
                  <div style={{ fontWeight: 700, fontSize: 18 }}>
                    {child.first_name} {child.last_name}
                  </div>
                  <div className="muted small">{child.room_name ?? t("child.noRoom")}</div>
                </div>
                {status.isCheckedIn ? (
                  <span className="badge badge-green">{t("attendees.checkedIn")}</span>
                ) : status.lastEvent?.type === "out" ? (
                  <span className="badge badge-gray">{t("attendees.checkedOut")}</span>
                ) : (
                  <span className="badge">{t("attendees.notCheckedInYet")}</span>
                )}
              </div>
              {status.lastEvent && (
                <div className="muted small mt-2">
                  {seen
                    ? t("attendees.checkedInAt", { time: time(status.checkedIn?.recorded_at, locale, timeZone) })
                    : t("attendees.checkedOutAt", { time: time(status.checkedOut?.recorded_at, locale, timeZone) })}
                </div>
              )}
            </ChildCard>
          );
        })}
      </div>
    </div>
  );
}

function time(iso: unknown, locale: "en" | "ar" = "en", timeZone: string = "Africa/Cairo"): string {
  if (!iso) return "—";
  return fmtTimeFor(locale, iso, timeZone) || "—";
}