import { requireFamilyPage } from "@/lib/require";
import { familiesForAccount, listHomeworkForChild, familyAccessForAccount, listHomeworkStatusHistory } from "@/lib/store";
import { i18nForAccount } from "@/lib/i18n-session";
import { fmtDateFor, tr, type Locale } from "@/lib/i18n";
import { recordToolUsage } from "@/lib/tool-usage";
import { setHomeworkStatusAction } from "@/lib/actions";
import type { Row } from "@/lib/db";
import ExpandableText from "@/components/ExpandableText";

export const dynamic = "force-dynamic";

// KID-2660: homework is its own parent surface, not a newsfeed post. Every
// section is one of the account's children; each card carries the child's
// own status (no_reply is the automatic "No reply yet" start state) and the
// Done / Pending buttons parent-type links may use — last update wins.
export default async function ParentHomeworkPage() {
  const session = await requireFamilyPage("/child/homework");
  const { locale, dict, timeZone } = await i18nForAccount(session.accountId);
  const t = (key: string, vars?: Record<string, string | number>) => tr(dict, key, vars);
  const families = await familiesForAccount(session.accountId);
  const usageInstituteId = String((families[0] as Row)?.institute_id ?? "") || null;
  await recordToolUsage({ instituteId: usageInstituteId, accountId: session.accountId, toolKey: "learning", source: "child", metadata: { view: "homework" } });
  // KID-112: family/pickup links are view-only — only parent-type links get
  // the status buttons (the action re-checks server-side).
  const access = session.role === "parent" ? await familyAccessForAccount(session.accountId) : null;
  const canSetStatus = access === "parent";

  const children = await Promise.all(
    families.map(async (c: any) => ({
      child: c,
      homework: await listHomeworkForChild(String(c.id)),
    }))
  );

  return (
    <div>
      <h1 className="title">{t("homework.parentTitle")}</h1>
      <div className="subtitle">{t("homework.parentSubtitle")}</div>
      {children.length === 0 && <p className="muted">{t("learning.noChildrenLinked")}</p>}
      {children.map(({ child, homework }: any) => (
        <div className="card mb-4" key={child.id}>
          <h3 className="subtitle">{child.first_name} {child.last_name}</h3>
          {homework.length === 0 && <p className="muted small">{t("homework.parentNoHomework")}</p>}
          {homework.map((h: any) => (
            <div className="list-item" key={h.id}>
              <div>
                <div style={{ fontWeight: 700 }}>{h.title}</div>
                <div className="small muted">
                  {h.due_date ? t("homework.dueOn", { date: fmtDateFor(locale, h.due_date, timeZone) }) : t("homework.noDueDate")}
                </div>
                {h.description && (
                  <ExpandableText className="small mt-1" text={h.description} seeMore={t("common.seeMore")} seeLess={t("common.seeLess")} />
                )}
                <HomeworkStatusBlock
                  t={t}
                  locale={locale}
                  timeZone={timeZone}
                  homeworkId={String(h.id)}
                  childId={String(child.id)}
                  status={String(h.status ?? "no_reply")}
                  statusUpdatedAt={h.status_updated_at ? String(h.status_updated_at) : null}
                  statusUpdatedByRole={h.status_updated_by_role ? String(h.status_updated_by_role) : null}
                  canSetStatus={canSetStatus}
                />
              </div>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

async function HomeworkStatusBlock({
  t,
  locale,
  timeZone,
  homeworkId,
  childId,
  status,
  statusUpdatedAt,
  statusUpdatedByRole,
  canSetStatus,
}: {
  t: (key: string, vars?: Record<string, string | number>) => string;
  locale: Locale;
  timeZone: string;
  homeworkId: string;
  childId: string;
  status: string;
  statusUpdatedAt: string | null;
  statusUpdatedByRole: string | null;
  canSetStatus: boolean;
}) {
  const statusLabel =
    status === "done" ? t("homework.statusDone") : status === "pending" ? t("homework.statusPending") : t("homework.statusNoReply");
  const badgeClass = status === "done" ? "badge badge-green" : status === "pending" ? "badge" : "badge badge-gray";
  // KID-2660: a short trail rides the card — who set the current status and
  // when, plus the recent history rows (newest first, capped small).
  const history = canSetStatus ? await listHomeworkStatusHistory(homeworkId, childId) : [];
  return (
    <div className="mt-1">
      <span className={badgeClass}>{statusLabel}</span>
      {statusUpdatedAt && status !== "no_reply" && (
        <span className="small muted" style={{ marginInlineStart: 8 }}>
          {t("homework.statusUpdated", {
            by: statusUpdatedByRole === "parent" ? t("homework.byParent") : t("homework.byStaff"),
            date: fmtDateFor(locale, String(statusUpdatedAt).slice(0, 10), timeZone),
          })}
        </span>
      )}
      {canSetStatus && (
        <div className="row mt-1" style={{ gap: 8 }}>
          <form action={setHomeworkStatusAction}>
            <input type="hidden" name="homeworkId" value={homeworkId} />
            <input type="hidden" name="childId" value={childId} />
            <input type="hidden" name="status" value="done" />
            <input type="hidden" name="returnTo" value="/child/homework" />
            <button className="btn btn-primary" type="submit">{t("homework.markDone")}</button>
          </form>
          <form action={setHomeworkStatusAction}>
            <input type="hidden" name="homeworkId" value={homeworkId} />
            <input type="hidden" name="childId" value={childId} />
            <input type="hidden" name="status" value="pending" />
            <input type="hidden" name="returnTo" value="/child/homework" />
            <button className="btn btn-secondary" type="submit">{t("homework.markPending")}</button>
          </form>
        </div>
      )}
      {history.length > 0 && (
        <details className="small muted mt-1">
          <summary style={{ cursor: "pointer" }}>{t("homework.statusHistory")}</summary>
          <ul style={{ margin: "6px 0 0", paddingInlineStart: 18 }}>
            {history.map((row: Row) => (
              <li key={String(row.id)}>
                {row.status === "done" ? t("homework.statusDone") : row.status === "pending" ? t("homework.statusPending") : t("homework.statusNoReply")}
                {" · "}
                {row.updated_by_role === "parent" ? t("homework.byParent") : t("homework.byStaff")}
                {" · "}
                {fmtDateFor(locale, String(row.updated_at).slice(0, 10), timeZone)}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
