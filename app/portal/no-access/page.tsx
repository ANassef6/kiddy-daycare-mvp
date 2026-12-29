import { requirePortalPage, requireSession } from "@/lib/require";
import { NO_ACCESS_PATH } from "@/lib/permissions";
import { i18nForAccount } from "@/lib/i18n-session";
import { tr } from "@/lib/i18n";

// KID-2576: the strict-access landing screen. The portal layout renders the
// actual "contact your admin" card without a sidebar; this page exists so the
// route resolves instead of 404ing, and the central guard still sends an
// account that DOES have access back to its dashboard.
export const dynamic = "force-dynamic";

export default async function NoAccessPage() {
  await requirePortalPage(NO_ACCESS_PATH);
  const session = await requireSession();
  const { dict } = await i18nForAccount(session.accountId);
  return (
    <div className="card" style={{ maxWidth: 520, margin: "10vh auto" }}>
      <h1 className="title" style={{ marginTop: 0 }}>{tr(dict, "noAccess.title")}</h1>
      <p className="muted">{tr(dict, "noAccess.message")}</p>
      <a className="btn btn-ghost small" href="/api/logout">{tr(dict, "topbar.logout")}</a>
    </div>
  );
}
