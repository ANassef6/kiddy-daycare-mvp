// KID-2569: Settings > Communication > Messenger > Monitoring. Owner/admin
// read-only view of staff<->parent threads. Every opened thread is written to
// the monitoring audit log (who viewed which thread, when). No composer is
// rendered here — monitoring never sends or replies.
import { redirect } from "next/navigation";
import Link from "next/link";
import { resolveTenantInstituteId } from "@/lib/tenant";
import { requireSession } from "@/lib/require";
import { isAdminRole } from "@/lib/role";
import { customPageGranted } from "@/lib/roles-store";
import {
  getInstitute,
  listStaffParentThreads,
  threadForMonitor,
  threadMessages,
  recordThreadView,
} from "@/lib/store";
import { getAccount } from "@/lib/auth";
import { i18nForAccount } from "@/lib/i18n-session";
import { fmtTimeFor, tr } from "@/lib/i18n";
import { messagingFlagsFromInstitute } from "@/lib/messaging-policy";
import { storageSrcFor } from "@/lib/storage";
import MessageAttachment from "@/components/MessageAttachment";

export const dynamic = "force-dynamic";

export default async function MessengerMonitorPage(
  props: {
    searchParams?: Promise<{ thread?: string; error?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const session = await requireSession();
  if (!isAdminRole(session.role) && !(await customPageGranted(session.accountId, "settings-messenger"))) {
    redirect("/portal/dashboard");
  }
  const { dict, locale, timeZone } = await i18nForAccount(session.accountId);
  const t = (key: string) => tr(dict, key);
  const iid = await resolveTenantInstituteId();
  if (!iid) {
    redirect("/portal/dashboard");
  }
  const institute = await getInstitute(iid);
  const flags = messagingFlagsFromInstitute(institute);
  // Monitoring is opt-in: off means this surface does not exist.
  if (!flags.monitoring) {
    redirect("/portal/settings/messenger");
  }

  const threadId = searchParams?.thread;
  let thread: Record<string, unknown> | undefined;
  let rows: Record<string, unknown>[] = [];
  const attachmentSrcById: Record<string, string> = {};
  if (threadId) {
    thread = await threadForMonitor(threadId, iid);
    if (!thread) {
      redirect("/portal/settings/messenger/monitor?error=thread");
    }
    rows = await threadMessages(threadId);
    for (const row of rows) {
      if (!row.attachment_url) continue;
      const src = await storageSrcFor(String(row.attachment_url));
      if (src) attachmentSrcById[String(row.id)] = src;
    }
    // KID-2569: every monitoring read is recorded (who, which thread, when).
    const me = await getAccount(session.accountId);
    await recordThreadView({
      instituteId: iid,
      threadId,
      viewerAccountId: session.accountId,
      viewerName: me?.full_name ? String(me.full_name) : null,
    });
  } else {
    const threads = await listStaffParentThreads(iid);
    return (
      <div>
        <h1 className="title">{t("settings.messengerMonitoringTitle")}</h1>
        <p className="subtitle">{t("settings.messengerMonitoringHint")}</p>
        <p className="badge" style={{ marginBottom: 12 }}>
          {t("settings.messengerMonitoringViewOnly")}
        </p>
        {searchParams?.error === "thread" && (
          <p className="badge badge-red" style={{ marginBottom: 12 }}>
            {t("settings.messengerMonitoringNone")}
          </p>
        )}
        <div className="card">
          {threads.length === 0 ? (
            <p className="muted small">{t("settings.messengerMonitoringNone")}</p>
          ) : (
            <table className="data">
              <thead>
                <tr>
                  <th>{t("settings.messengerMonitoringThread")}</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {threads.map((th: Record<string, unknown>) => {
                  const names = (th.participant_names as string[] | undefined) ?? [];
                  return (
                    <tr key={String(th.id)}>
                      <td style={{ fontWeight: 600 }}>
                        {String(th.title ?? th.thread_title ?? names.join(", ") ?? "—")}
                        {names.length > 0 && th.title ? (
                          <span className="small muted" style={{ display: "block" }}>
                            {names.join(", ")}
                          </span>
                        ) : null}
                      </td>
                      <td>
                        <Link
                          className="btn btn-ghost small"
                          href={`/portal/settings/messenger/monitor?thread=${encodeURIComponent(String(th.id))}`}
                        >
                          {t("settings.messengerMonitoringSelect")}
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
        <p className="mt-3">
          <Link className="small muted" href="/portal/settings/messenger">
            ← {t("settings.messengerSettingsTitle")}
          </Link>
        </p>
      </div>
    );
  }

  const participants = (thread.participant_ids as string[] | undefined) ?? [];
  const names = (thread.participant_names as Record<string, string> | undefined) ?? {};
  return (
    <div>
      <div className="row" style={{ justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <h1 className="title" style={{ margin: 0 }}>
          {String(thread.title ?? thread.thread_title ?? t("settings.messengerMonitoringTitle"))}
        </h1>
        <span className="badge">{t("settings.messengerMonitoringViewOnly")}</span>
      </div>
      <p className="muted small">
        {participants.map((pid) => names[pid] ?? pid).join(", ")}
      </p>
      <p className="badge" style={{ marginBottom: 12 }}>
        {t("settings.messengerMonitoringHint")}
      </p>
      <div className="card mb-4" style={{ minHeight: 200, maxHeight: 460, overflowY: "auto" }}>
        {rows.length === 0 && <p className="muted small">{t("messages.noMessagesInThread")}</p>}
        {rows.map((m: Record<string, unknown>) => (
          <div key={String(m.id)} style={{ marginBottom: 10 }}>
            <div
              className="small"
              style={{ background: "#f1f5f9", padding: "8px 12px", borderRadius: 12, maxWidth: "85%" }}
            >
              <div style={{ fontWeight: 700, fontSize: 11 }}>{String(m.from_name ?? "")}</div>
              {String(m.body ?? "")}
              {attachmentSrcById[String(m.id)] && (
                <MessageAttachment
                  src={attachmentSrcById[String(m.id)]}
                  name={String(m.attachment_name ?? t("messages.attachment"))}
                  url={m.attachment_url as string | null | undefined}
                  downloadLabel={t("messages.downloadAttachment")}
                />
              )}
              <div className="small" style={{ opacity: 0.75, marginTop: 2 }}>
                {fmtTimeFor(locale, String(m.created_at ?? ""), timeZone)}
              </div>
            </div>
          </div>
        ))}
      </div>
      <div className="row" style={{ gap: 12 }}>
        <Link className="btn btn-ghost small" href="/portal/settings/messenger/monitor">
          ← {t("settings.messengerMonitoringBack")}
        </Link>
        <Link className="btn btn-ghost small" href="/portal/settings/messenger">
          {t("settings.messengerSettingsTitle")}
        </Link>
      </div>
    </div>
  );
}
