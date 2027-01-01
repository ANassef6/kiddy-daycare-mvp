import { requireSession } from "@/lib/require";
import { listHomework, homeworkStatusesForStaffView } from "@/lib/store";
import { firstInstituteId } from "@/lib/helpers";
import { assignHomeworkAction, setHomeworkStatusAction } from "@/lib/actions";
import { i18nForAccount } from "@/lib/i18n-session";
import { fmtDateFor, tr } from "@/lib/i18n";
import { recordToolUsage } from "@/lib/tool-usage";
import RecipientsPicker from "@/components/RecipientsPicker";
import { recipientPickerData } from "@/lib/recipients";
import ExpandableText from "@/components/ExpandableText";
import type { Row } from "@/lib/db";

export const dynamic = "force-dynamic";

// KID-221: the Homework page (Learning group) was entirely English inside the
// translated shell — heading, assign form, placeholders and the per-item
// "for {child} · due {date}" lines. Localized with localized dates.
//
// KID-2660: homework no longer broadcasts to the parent newsfeed — families
// read it on their own Homework tab. The staff list gains the per-child
// status (No reply yet is the automatic start state) and the same Done /
// Pending controls parents have; last update wins. Center-wide homework
// shows the status per active child, exactly how the reminder fan-out and
// the parent tab resolve it.
export default async function PortalHomeworkPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const session = await requireSession();
  const { locale, dict, timeZone } = await i18nForAccount(session.accountId);
  const t = (key: string, vars?: Record<string, string | number>) => tr(dict, key, vars);
  const params = (await searchParams) ?? {};
  const instituteId = await firstInstituteId();
  if (!instituteId) return <p className="muted">{t("homework.noInstitute")}</p>;
  await recordToolUsage({ instituteId: String(instituteId ?? "") || null, accountId: session.accountId, toolKey: "learning", source: "portal", metadata: { view: "homework" } });
  // KID-103: homework list and recipients are scoped to assigned classrooms.
  // KID-2482: the composer uses the same classroom-aware picker as the
  // newsfeed and activities surfaces, so a teacher assigns to a room without
  // picking children one by one.
  const [items, picker] = await Promise.all([
    listHomework(instituteId, session.accountId),
    recipientPickerData(instituteId, session.accountId, session.role),
  ]);
  const statuses = await homeworkStatusesForStaffView(String(instituteId), items as Row[], session.accountId);

  return (
    <div>
      <h1 className="title">{t("homework.title")}</h1>
      <p className="subtitle">{t("homework.subtitle")}</p>

      {params.error === "scope" && (
        <div role="alert" className="card mb-4" style={{ borderInlineStart: "4px solid #b91c1c" }}>
          <p className="small" style={{ margin: 0 }}>{t("homework.errorScope")}</p>
        </div>
      )}

      <div className="card mb-4">
        <h3 className="subtitle">{t("homework.assignTitle")}</h3>
        <form action={assignHomeworkAction}>
          <div className="row">
            <div className="col field">
              <label className="label">{t("activities.recipients")}</label>
              <RecipientsPicker
                dict={dict}
                childOptions={picker.children}
                rooms={picker.rooms}
                role={session.role}
                assignedRoomIds={picker.assignedRoomIds}
              />
            </div>
            <div className="col field"><label className="label">{t("homework.dueDate")}</label><input className="input" type="date" name="dueDate" /></div>
          </div>
          <div className="col field"><label className="label">{t("homework.titleLabel")}</label><input className="input" name="title" required placeholder={t("homework.titlePlaceholder")} /></div>
          <div className="field"><label className="label">{t("homework.instructions")}</label><textarea className="textarea" name="description" placeholder={t("homework.instructionsPlaceholder")} /></div>
          <button className="btn btn-primary" type="submit">{t("homework.assign")}</button>
        </form>
      </div>

      {(items as any[]).length === 0 && (
        <div className="card"><p className="muted small">{t("homework.noHomework")}</p></div>
      )}
      {(items as any[]).map((h: any) => {
        const perChild = statuses.get(String(h.id)) ?? [];
        return (
          <div className="card mb-2" key={h.id}>
            <div style={{ fontWeight: 700 }}>{h.title}</div>
            <div className="small muted">
              {h.first_name ? t("homework.forChild", { name: `${h.first_name} ${h.last_name}` }) : t("homework.forAll")}
              {h.due_date ? ` · ${t("homework.dueOn", { date: fmtDateFor(locale, h.due_date, timeZone) })}` : ""}
            </div>
            {h.description && <ExpandableText className="small mt-1" text={h.description} seeMore={t("common.seeMore")} seeLess={t("common.seeLess")} />}
            {perChild.length > 0 && (
              <div className="mt-1">
                {perChild.map((s: Row) => (
                  <div key={String(s.child_id)} style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", padding: "4px 0" }}>
                    <span className="small" style={{ minWidth: 140 }}>{String(s.child_name)}</span>
                    <StatusChip t={t} status={String(s.status ?? "no_reply")} />
                    {s.status_updated_at && String(s.status) !== "no_reply" && (
                      <span className="small muted">
                        {t("homework.statusUpdated", {
                          by: String(s.status_updated_by_role) === "parent" ? t("homework.byParent") : t("homework.byStaff"),
                          date: fmtDateFor(locale, String(s.status_updated_at).slice(0, 10), timeZone),
                        })}
                      </span>
                    )}
                    <form action={setHomeworkStatusAction} style={{ display: "inline" }}>
                      <input type="hidden" name="homeworkId" value={String(h.id)} />
                      <input type="hidden" name="childId" value={String(s.child_id)} />
                      <input type="hidden" name="status" value="done" />
                      <input type="hidden" name="returnTo" value="/portal/learning/homework" />
                      <button className="btn btn-secondary" type="submit" style={{ padding: "2px 10px" }}>{t("homework.markDone")}</button>
                    </form>
                    <form action={setHomeworkStatusAction} style={{ display: "inline" }}>
                      <input type="hidden" name="homeworkId" value={String(h.id)} />
                      <input type="hidden" name="childId" value={String(s.child_id)} />
                      <input type="hidden" name="status" value="pending" />
                      <input type="hidden" name="returnTo" value="/portal/learning/homework" />
                      <button className="btn btn-secondary" type="submit" style={{ padding: "2px 10px" }}>{t("homework.markPending")}</button>
                    </form>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function StatusChip({ t, status }: { t: (key: string, vars?: Record<string, string | number>) => string; status: string }) {
  const label = status === "done" ? t("homework.statusDone") : status === "pending" ? t("homework.statusPending") : t("homework.statusNoReply");
  const cls = status === "done" ? "badge badge-green" : status === "pending" ? "badge" : "badge badge-gray";
  return <span className={cls}>{label}</span>;
}
