import { requireSession } from "@/lib/require";
import { listForms, formResponses, listChildren, listRooms, staffRooms } from "@/lib/store";
import { firstInstituteId } from "@/lib/helpers";
import { createFormAction } from "@/lib/actions";
import { recordToolUsage } from "@/lib/tool-usage";
import { i18nForAccount } from "@/lib/i18n-session";
import { tr } from "@/lib/i18n";
import { queryGet } from "@/lib/db";
import RecipientsPicker from "@/components/RecipientsPicker";
import { describeSurveyAudience } from "@/lib/survey-audience";
import { SurveysList, type SurveyCardView } from "@/components/SurveysList";
import { toFormSubmissionView } from "@/lib/form-submission-view";

export const dynamic = "force-dynamic";

export default async function PortalSurveysPage({ searchParams }: { searchParams: Promise<{ view?: string; error?: string }> }) {
  const session = await requireSession();
  const { dict, locale, timeZone } = await i18nForAccount(session.accountId);
  const params = await searchParams;
  const instituteId = await firstInstituteId();
  if (!instituteId) return <p className="muted">{tr(dict, "formsAdmin.noInstitute")}</p>;
  await recordToolUsage({ instituteId: String(instituteId ?? "") || null, accountId: session.accountId, toolKey: "surveys", source: "portal", metadata: null });
  // KID-2485: the composer uses the same picker inputs as activities/newsfeed,
  // and each survey card names the audience it was sent to.
  const [surveys, children, rooms] = await Promise.all([
    listForms(instituteId, "survey"),
    listChildren(instituteId),
    listRooms(instituteId),
  ]);
  let assignedRoomIds: string[] = [];
  if (session.role === "staff") {
    const me = await queryGet("SELECT staff_id FROM account WHERE id = ?", session.accountId);
    if (me?.staff_id) {
      assignedRoomIds = (await staffRooms(String(me.staff_id))).map((r) => String(r.id));
    }
  }
  const roomNames = new Map(rooms.map((r: any) => [String(r.id), String(r.name)]));
  const childNames = new Map(
    children.map((c: any) => [String(c.id), `${String(c.first_name)} ${String(c.last_name)}`.trim()])
  );
  // KID-2587: viewId is a string from searchParams while f.id may be numeric
  // on Postgres; compare as strings so the responses panel actually renders.
  const viewId = params.view ? String(params.view) : undefined;
  const active = viewId ? surveys.find((f: any) => String(f.id) === viewId) : undefined;
  const responses = active ? await formResponses(active.id) : [];
  const cards: SurveyCardView[] = surveys.map((f: any) => ({
    id: String(f.id),
    title: String(f.title ?? ""),
    description: String(f.description ?? ""),
    audienceText: describeSurveyAudience(f, dict, roomNames, childNames),
    createdByName: f.created_by_name ? String(f.created_by_name) : null,
    responseCount: Number(f.response_count ?? 0),
    shareToken: f.share_token ? String(f.share_token) : null,
  }));
  const initialResponses = active
    ? responses.map((r: any) => toFormSubmissionView(r, locale, timeZone))
    : undefined;

  return (
    <div>
      {params.error === "form-title" && (
        <div role="alert" className="card mb-3" style={{ borderLeft: "4px solid #b91c1c" }}>
          <p className="small" style={{ margin: 0 }}>{tr(dict, "formsAdmin.titleRequired")}</p>
        </div>
      )}
      {params.error === "form-recipients" && (
        <div role="alert" className="card mb-3" style={{ borderLeft: "4px solid #b91c1c" }}>
          <p className="small" style={{ margin: 0 }}>{tr(dict, "surveysAdmin.recipientsRequired")}</p>
        </div>
      )}
      <h1 className="title">{tr(dict, "nav.surveys")}</h1>
      <p className="subtitle">
        {tr(dict, "surveysAdmin.pageSubtitle")}
      </p>

      {/* KID-52 #10: create + access surveys directly from the Surveys tab. */}
      <div className="card mb-4">
        <h3 className="subtitle">{tr(dict, "surveysAdmin.createHeading")}</h3>
        <form action={createFormAction}>
          <input type="hidden" name="kind" value="survey" />
          <input type="hidden" name="returnTo" value="/portal/surveys" />
          <div className="row">
            <div className="col field"><label className="label">{tr(dict, "common.title")}</label><input className="input" name="title" required placeholder={tr(dict, "surveysAdmin.titlePlaceholder")} /></div>
          </div>
          <div className="field"><label className="label">{tr(dict, "common.description")}</label><input className="input" name="description" placeholder={tr(dict, "surveysAdmin.descriptionPlaceholder")} /></div>
          <div className="field" style={{ maxWidth: 480 }}>
            <label className="label">{tr(dict, "surveysAdmin.recipientsLabel")}</label>
            <RecipientsPicker
              dict={dict}
              childOptions={children.map((c: any) => ({ id: String(c.id), first_name: String(c.first_name), last_name: String(c.last_name), room_id: c.room_id ? String(c.room_id) : null, room_name: c.room_name ? String(c.room_name) : null }))}
              rooms={rooms.map((r: any) => ({ id: String(r.id), name: String(r.name) }))}
              role={session.role}
              assignedRoomIds={assignedRoomIds}
            />
            <span className="small muted">{tr(dict, "surveysAdmin.recipientsHint")}</span>
          </div>
          <h4 className="subtitle">{tr(dict, "surveysAdmin.questionsHeading")}</h4>
          {Array.from({ length: 5 }).map((_, i) => (
            <div className="row" key={i}>
              <div className="col field"><label className="label">{tr(dict, "formsAdmin.questionLabel", { n: i + 1 })}</label><input className="input" name={`field_${i}_label`} placeholder={tr(dict, "formsAdmin.questionPlaceholder")} /></div>
              <div className="field">
                <label className="label">{tr(dict, "formsAdmin.fieldType")}</label>
                <select className="select" name={`field_${i}_type`} style={{ minWidth: 110 }}>
                  <option value="text">{tr(dict, "formsAdmin.optText")}</option>
                  <option value="textarea">{tr(dict, "formsAdmin.optLongText")}</option>
                  <option value="select">{tr(dict, "formsAdmin.optChoice")}</option>
                  <option value="checkbox">{tr(dict, "formsAdmin.optYesNo")}</option>
                </select>
              </div>
              <div className="field">
                <label className="label">{tr(dict, "formsAdmin.optionsLabel")}</label>
                <input className="input" name={`field_${i}_options`} placeholder={tr(dict, "formsAdmin.optionsPlaceholder")} />
              </div>
              <div className="field" style={{ marginTop: 24 }}><label className="label small"><input type="checkbox" name={`field_${i}_required`} /> {tr(dict, "formsAdmin.requiredCheckbox")}</label></div>
            </div>
          ))}
          <button className="btn btn-primary" type="submit">{tr(dict, "surveysAdmin.createSurveyBtn")}</button>
        </form>
      </div>

      <h3 className="subtitle">{tr(dict, "surveysAdmin.createdHeading")}</h3>
      {surveys.length === 0 && (
        <div className="card">
          <p className="muted small">{tr(dict, "surveysAdmin.noSurveysYet")}</p>
        </div>
      )}
      <SurveysList
        surveys={cards}
        dict={dict}
        initialViewId={active ? String(active.id) : undefined}
        initialResponses={active ? initialResponses : undefined}
      />
    </div>
  );
}
