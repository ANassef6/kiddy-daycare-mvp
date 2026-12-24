import { requireSession } from "@/lib/require";
import { listObservations, listChildren } from "@/lib/store";
import { curriculumTree, ensureCurriculumSeeded } from "@/lib/curriculum";
import { firstInstituteId } from "@/lib/helpers";
import { queryGet } from "@/lib/db";
import ObservationModalTrigger from "@/components/ObservationModalTrigger";
import { i18nForAccount } from "@/lib/i18n-session";
import { fmtDateTimeFor, tr } from "@/lib/i18n";
import { recordToolUsage } from "@/lib/tool-usage";
import ExpandableText from "@/components/ExpandableText";
import { signedUrlsForRefs } from "@/lib/storage";
import {
  parseObservationAttachments,
  type ObservationAttachment,
} from "@/lib/observation-attachments";
import ObservationAttachments from "@/components/ObservationAttachments";

export const dynamic = "force-dynamic";

export default async function PortalLearningPage({
  searchParams,
}: {
  searchParams?: Promise<{ error?: string }>;
} = {}) {
  const session = await requireSession();
  const params = (await searchParams) ?? {};
  const { locale, dict, timeZone } = await i18nForAccount(session.accountId);
  const t = (key: string, vars?: Record<string, string | number>) => tr(dict, key, vars);
  // KID-221: the kind badge showed the raw DB enum ("observation" etc.) in
  // whatever locale the account chose. Translate through the dictionaries and
  // keep the raw value as fallback for unknown kinds.
  const kindLabel = (kind: string) => {
    if (!kind) return "";
    const v = tr(dict, kind === "assessment" ? "learning.assessment" : "learning.observation");
    return v || kind.charAt(0).toUpperCase() + kind.slice(1);
  };
  // KID-47 fix: seeding must never 500 the page on the live DB — a seeding
  // hiccup falls back to whatever curriculum already exists (dev pages already
  // use this pattern).
  try {
    await ensureCurriculumSeeded();
  } catch {}
  const instituteId = await firstInstituteId();
  if (!instituteId) return <p className="muted">{t("learning.noInstitute")}</p>;
  await recordToolUsage({ instituteId: String(instituteId ?? "") || null, accountId: session.accountId, toolKey: "learning", source: "portal", metadata: null });
  // KID-103: observations and the child picker are scoped to assigned classrooms.
  const [observations, children] = await Promise.all([
    listObservations(instituteId, session.accountId),
    listChildren(instituteId, { accountId: session.accountId }),
  ]);
  let areas: any[] = [];
  try {
    areas = await curriculumTree();
  } catch {
    areas = [];
  }

  const me = await queryGet("SELECT full_name, email FROM account WHERE id = ?", session.accountId);
  const byName = String(me?.full_name ?? me?.email ?? session.accountId);
  // KID-2618: sign stored observation attachment REFs for this staff view.
  const attachmentsByObservation = new Map<string, ObservationAttachment[]>();
  const refs: string[] = [];
  for (const observation of observations as any[]) {
    const list = parseObservationAttachments(observation.attachments);
    if (list.length === 0) continue;
    attachmentsByObservation.set(String(observation.id), list);
    for (const attachment of list) refs.push(attachment.ref);
  }
  const attachmentSrcs = await signedUrlsForRefs(refs);

  return (
    <div>
      <h1 className="title">{t("learning.development")}</h1>
      <div className="subtitle">{t("learning.centerSubtitle")}</div>
      {(params.error === "observationAttachment" || params.error === "observation") && (
        <div role="alert" className="card mb-4" style={{ borderInlineStart: "4px solid #b91c1c" }}>
          <p className="small" style={{ margin: 0 }}>{t("learning.attachmentError")}</p>
        </div>
      )}
      <div className="mb-4 row" style={{ gap: 8, alignItems: "center" }}>
        {/* KID-53 #4: observation modal with curriculum-goals picker */}
        <ObservationModalTrigger
          childChoices={(children as any[]).map((c) => ({
            id: String(c.id),
            first_name: String(c.first_name ?? ""),
            last_name: String(c.last_name ?? ""),
          }))}
          areas={areas}
          byName={byName}
          locale={locale}
          dict={dict}
        />
        <a className="small" href="/portal/learning/curriculum">{t("learning.viewCurriculum")} →</a>
      </div>

      <div className="card">
        <h3 className="subtitle">{t("learning.allObservations")}</h3>
        {observations.length === 0 && <p className="muted small">{t("learning.nothingRecorded")}</p>}
        {observations.map((o: any) => (
          <div className="list-item" key={o.id} id={`observation-${String(o.id)}`}>
            <div className="small">
              <span className="badge">{kindLabel(String(o.kind ?? ""))}</span>{" "}
              <strong>{o.first_name} {o.last_name}</strong> · {fmtDateTimeFor(locale, o.recorded_at ?? o.created_at, timeZone)}
              {o.title ? ` — ${o.title}` : ""}
              {(o.learning_point_name || o.age_group || o.milestone_name) && (
                <div className="mt-1" style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {o.learning_point_name && <span className="badge badge-gray">{o.area_name} · {o.learning_point_name}</span>}
                  {o.age_group && <span className="badge badge-gray">{o.age_group}</span>}
                  {o.milestone_name && <span className="badge badge-green">{o.milestone_name}</span>}
                </div>
              )}
              <ExpandableText className="muted mt-1" text={o.body ?? ""} seeMore={t("common.seeMore")} seeLess={t("common.seeLess")} />
              <ObservationAttachments
                attachments={attachmentsByObservation.get(String(o.id)) ?? []}
                srcs={attachmentSrcs}
              />
            </div>
            <span className="muted small">{o.recorded_by ?? "—"}</span>
          </div>
        ))}
      </div>
    </div>
  );
}