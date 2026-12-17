import Link from "next/link";
import { requireSession } from "@/lib/require";
import { listForms, formResponses, formResponseStatusCounts, formResponsesForInstitute, FORM_RESPONSE_STATUSES, listChildren, listRooms, staffRooms } from "@/lib/store";
import { firstInstituteId, cap } from "@/lib/helpers";
import { createFormAction } from "@/lib/actions";
import { recordToolUsage } from "@/lib/tool-usage";
import { i18nForAccount } from "@/lib/i18n-session";
import { tr, fmtDateTimeFor, type Dict } from "@/lib/i18n";
import { queryGet } from "@/lib/db";
import RecipientsPicker from "@/components/RecipientsPicker";
import { FormsTable, type FormRowView } from "@/components/FormsTable";
import { InquiriesList, type InquiryRowView, type InquiryFormPanelView } from "@/components/InquiriesList";
import { toFormSubmissionView, type FormSubmissionView } from "@/lib/form-submission-view";

export const dynamic = "force-dynamic";

function stripHtml(v: unknown): string {
  return String(v ?? "").replace(/<[^>]*>/g, "");
}

function statusLabelFor(dict: Dict, s: string): string {
  const map: Record<string, string> = {
    new: "formsAdmin.funnelNew",
    viewed: "formsAdmin.funnelViewed",
    contacted: "formsAdmin.funnelContacted",
    completed: "formsAdmin.funnelCompleted",
    archived: "formsAdmin.funnelArchived",
  };
  const key = map[s];
  return key ? tr(dict, key) : s;
}

function kindLabel(dict: Dict, kind: unknown): string {
  const k = String(kind ?? "");
  if (k === "form") return tr(dict, "forms.kindForm");
  if (k === "survey") return tr(dict, "forms.kindSurvey");
  if (k === "list") return tr(dict, "formsAdmin.typeList");
  return cap(k);
}

export default async function PortalFormsPage(
  props: {
    searchParams: Promise<{ view?: string; q?: string; status?: string; type?: string; form?: string; error?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const session = await requireSession();
  const { dict, locale, timeZone } = await i18nForAccount(session.accountId);
  const instituteId = await firstInstituteId();
  if (!instituteId) return <p className="muted">{tr(dict, "formsAdmin.noInstitute")}</p>;
  await recordToolUsage({ instituteId: String(instituteId ?? "") || null, accountId: session.accountId, toolKey: "forms", source: "portal", metadata: null });
  const forms = await listForms(instituteId);
  // KID-2587: searchParams.view is a string while f.id may be numeric on
  // Postgres; compare as strings so the submissions funnel actually renders.
  const viewId = searchParams.view ? String(searchParams.view) : undefined;
  const active = viewId ? forms.find((f: any) => String(f.id) === viewId) : undefined;

  // KID-86 #10: Inquiries live inside Smart Forms — every submission across all
  // forms, each row showing the source form title, with a filter by form.
  if (viewId === "inquiries") {
    const all = await formResponsesForInstitute(instituteId);
    const q = (searchParams.q ?? "").toLowerCase();
    const statusFilter = searchParams.status ?? "";
    const formFilter = searchParams.form ?? "";

    const byForm = new Map<string, number>();
    for (const r of all) {
      const key = String(r.form_id);
      byForm.set(key, (byForm.get(key) ?? 0) + 1);
    }

    let rows = all;
    if (formFilter) rows = rows.filter((r) => String(r.form_id) === formFilter);
    if (statusFilter) rows = rows.filter((r) => String(r.status ?? "new") === statusFilter);
    if (q) rows = rows.filter((r) => String(r.answers_json ?? "").toLowerCase().includes(q) || `${r.respondent_name ?? ""} ${r.first_name ?? ""} ${r.last_name ?? ""}`.toLowerCase().includes(q));

    const title = formFilter ? forms.find((f: any) => String(f.id) === formFilter)?.title : null;

    // KID-2589: inquiries form-title links expand inline, so each form's
    // submissions/funnel data is grouped once from the already-loaded rows.
    const submissionsByForm = new Map<string, any[]>();
    for (const r of all) {
      const key = String(r.form_id);
      const list = submissionsByForm.get(key);
      if (list) list.push(r);
      else submissionsByForm.set(key, [r]);
    }
    const panelForms: Record<string, InquiryFormPanelView> = {};
    for (const [formId, list] of submissionsByForm) {
      const form = forms.find((f: any) => String(f.id) === formId);
      if (!form) continue;
      const counts: Record<string, number> = {};
      for (const r of list) {
        const s = String(r.status ?? "new");
        counts[s] = (counts[s] ?? 0) + 1;
      }
      panelForms[formId] = {
        title: String(form.title ?? ""),
        shareToken: form.share_token ? String(form.share_token) : null,
        submissions: list.map((r) => toFormSubmissionView(r, locale, timeZone)),
        counts,
      };
    }
    const inquiryRows: InquiryRowView[] = rows.map((r: any) => {
      let snippet = "";
      try {
        const answers = JSON.parse(String(r.answers_json ?? "{}")) as Record<string, string>;
        snippet = Object.entries(answers)
          .slice(0, 2)
          .map(([k, v]) => `${stripHtml(k)}: ${String(v).slice(0, 60)}`)
          .join(" · ");
      } catch {
        snippet = "";
      }
      return {
        id: String(r.id),
        formId: String(r.form_id),
        formTitle: String(r.form_title ?? ""),
        kindLabel: kindLabel(dict, r.form_kind),
        respondentName: r.respondent_name == null ? null : String(r.respondent_name),
        firstName: r.first_name == null ? null : String(r.first_name),
        lastName: r.last_name == null ? null : String(r.last_name),
        createdAtLabel: fmtDateTimeFor(locale, r.created_at, timeZone),
        status: String(r.status ?? "new"),
        snippet,
      };
    });

    return (
      <div>
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
          <div>
            <h1 className="title" style={{ marginBottom: 0 }}>{tr(dict, "nav.inquiries")}</h1>
            <Link className="small muted" href="/portal/forms">{tr(dict, "formsAdmin.allFormsLink")}</Link>
          </div>
          <span className="muted small">{tr(dict, "formsAdmin.submissionsCount", { shown: rows.length, total: all.length })}</span>
        </div>

        <div className="card mb-4">
          <form method="get" className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <input type="hidden" name="view" value="inquiries" />
            <input className="input" name="q" defaultValue={searchParams.q ?? ""} placeholder={tr(dict, "formsAdmin.searchInquiriesPlaceholder")} style={{ minWidth: 200 }} />
            <select className="select" name="form" defaultValue={formFilter} style={{ maxWidth: 240 }}>
              <option value="">{tr(dict, "formsAdmin.allFormsOption")}</option>
              {forms.map((f: any) => (
                <option key={f.id} value={String(f.id)}>{f.title} ({byForm.get(String(f.id)) ?? 0})</option>
              ))}
            </select>
            <select className="select" name="status" defaultValue={statusFilter} style={{ maxWidth: 150 }}>
              <option value="">{tr(dict, "formsAdmin.anyStatusOption")}</option>
              {FORM_RESPONSE_STATUSES.map((s) => (
                <option key={s} value={s}>{statusLabelFor(dict, s)}</option>
              ))}
            </select>
            <button className="btn btn-ghost small" type="submit">{tr(dict, "formsAdmin.apply")}</button>
            <Link className="btn btn-ghost small" href="/portal/forms?view=inquiries">{tr(dict, "formsAdmin.clear")}</Link>
          </form>
        </div>

        <div className="card">
          {formFilter && <p className="small muted mt-0 mb-2">{tr(dict, "formsAdmin.filteredByForm", { title: title ?? "—" })}</p>}
          <InquiriesList rows={inquiryRows} forms={panelForms} dict={dict} />
        </div>
      </div>
    );
  }

  // KID-2589: deep link ?view=<id> loads that form's submissions so the
  // client table can start with its inline panel expanded under the row.
  const responses = active ? await formResponses(active.id) : [];
  const counts = active ? await formResponseStatusCounts(active.id) : {};
  const initialSubmissions: FormSubmissionView[] | undefined = active
    ? responses.map((r: any) => toFormSubmissionView(r, locale, timeZone))
    : undefined;
  const initialCounts: Record<string, number> | undefined = active ? counts : undefined;

  // KID-2485: the builder can create surveys too, so it receives the same
  // picker inputs as the dedicated Surveys composer.
  const [children, rooms] = await Promise.all([listChildren(instituteId), listRooms(instituteId)]);
  let assignedRoomIds: string[] = [];
  if (session.role === "staff") {
    const me = await queryGet("SELECT staff_id FROM account WHERE id = ?", session.accountId);
    if (me?.staff_id) {
      assignedRoomIds = (await staffRooms(String(me.staff_id))).map((r) => String(r.id));
    }
  }
  const q = (searchParams.q ?? "").toLowerCase();
  const statusFilter = searchParams.status ?? "";
  const typeFilter = searchParams.type ?? "";
  const rows = forms.filter((f: any) => {
    if (typeFilter && f.kind !== typeFilter) return false;
    const publish = f.share_token ? "live" : "draft";
    if (statusFilter && publish !== statusFilter) return false;
    if (q && !`${f.title} ${f.kind}`.toLowerCase().includes(q)) return false;
    return true;
  });
  const formRows: FormRowView[] = rows.map((f: any) => ({
    id: String(f.id),
    title: String(f.title ?? ""),
    description: String(f.description ?? ""),
    kindLabel: kindLabel(dict, f.kind),
    responseCount: Number(f.response_count ?? 0),
    createdByName: f.created_by_name ? String(f.created_by_name) : null,
    published: !!f.share_token,
    shareToken: f.share_token ? String(f.share_token) : null,
  }));

  return (
    <div>
      {searchParams.error === "form-title" && (
        <div role="alert" className="card mb-3" style={{ borderLeft: "4px solid #b91c1c" }}>
          <p className="small" style={{ margin: 0 }}>{tr(dict, "formsAdmin.titleRequired")}</p>
        </div>
      )}
      {searchParams.error === "form-recipients" && (
        <div role="alert" className="card mb-3" style={{ borderLeft: "4px solid #b91c1c" }}>
          <p className="small" style={{ margin: 0 }}>{tr(dict, "surveysAdmin.recipientsRequired")}</p>
        </div>
      )}
      <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
        <div>
          <h1 className="title" style={{ marginBottom: 0 }}>{tr(dict, "formsAdmin.pageTitle")}</h1>
          <p className="subtitle" style={{ marginBottom: 0 }}>{tr(dict, "formsAdmin.pageSubtitle")}</p>
        </div>
        <div className="row" style={{ gap: 8, alignItems: "center" }}>
          <Link className="btn btn-ghost" href="/portal/forms?view=inquiries">{tr(dict, "nav.inquiries")}</Link>
          <details style={{ position: "relative" }}>
            <summary className="btn btn-primary" style={{ cursor: "pointer", listStyle: "none" }}>{tr(dict, "formsAdmin.buildNewFormBtn")}</summary>
            <div style={{ position: "absolute", insetInlineEnd: 0, top: "calc(100% + 6px)", width: 560, maxWidth: "92vw", zIndex: 50 }}>
              <CreateFormCard
                dict={dict}
                role={session.role}
                assignedRoomIds={assignedRoomIds}
                childOptions={children}
                rooms={rooms}
              />
            </div>
          </details>
        </div>
      </div>

      <div className="card mb-4">
        <form method="get" className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <input className="input" name="q" defaultValue={searchParams.q ?? ""} placeholder={tr(dict, "formsAdmin.searchTitlePlaceholder")} style={{ minWidth: 240 }} />
          <select className="select" name="type" defaultValue={typeFilter} style={{ maxWidth: 160 }}>
            <option value="">{tr(dict, "formsAdmin.allTypesOption")}</option>
            <option value="form">{tr(dict, "forms.kindForm")}</option>
            <option value="survey">{tr(dict, "forms.kindSurvey")}</option>
            <option value="list">{tr(dict, "formsAdmin.typeList")}</option>
          </select>
          <select className="select" name="status" defaultValue={statusFilter} style={{ maxWidth: 150 }}>
            <option value="">{tr(dict, "formsAdmin.anyPublishStateOption")}</option>
            <option value="live">{tr(dict, "formsAdmin.stateLive")}</option>
            <option value="draft">{tr(dict, "formsAdmin.stateDraft")}</option>
          </select>
          <button className="btn btn-ghost small" type="submit">{tr(dict, "formsAdmin.apply")}</button>
          <Link className="btn btn-ghost small" href="/portal/forms">{tr(dict, "formsAdmin.clear")}</Link>
        </form>
      </div>

      <FormsTable
        rows={formRows}
        dict={dict}
        initialViewId={active ? String(active.id) : undefined}
        initialSubmissions={active ? initialSubmissions : undefined}
        initialCounts={active ? initialCounts : undefined}
      />
    </div>
  );
}

function CreateFormCard({
  dict,
  role,
  assignedRoomIds,
  childOptions,
  rooms,
}: {
  dict: Dict;
  role: string;
  assignedRoomIds: string[];
  childOptions: any[];
  rooms: any[];
}) {
  return (
    <div className="card">
      <form action={createFormAction}>
        <div className="row">
          <div className="col field"><label className="label">{tr(dict, "common.title")}</label><input className="input" name="title" required /></div>
          <div className="col field">
            <label className="label">{tr(dict, "formsAdmin.fieldKind")}</label>
            <select className="select" name="kind">
              <option value="form">{tr(dict, "forms.kindForm")}</option>
              <option value="survey">{tr(dict, "forms.kindSurvey")}</option>
              <option value="list">{tr(dict, "forms.kindList")}</option>
            </select>
          </div>
        </div>
        <div className="field"><label className="label">{tr(dict, "common.description")}</label><input className="input" name="description" /></div>
        <div className="field">
          <label className="label">{tr(dict, "surveysAdmin.recipientsLabel")}</label>
          <RecipientsPicker
            dict={dict}
            childOptions={childOptions.map((c: any) => ({ id: String(c.id), first_name: String(c.first_name), last_name: String(c.last_name), room_id: c.room_id ? String(c.room_id) : null, room_name: c.room_name ? String(c.room_name) : null }))}
            rooms={rooms.map((r: any) => ({ id: String(r.id), name: String(r.name) }))}
            role={role}
            assignedRoomIds={assignedRoomIds}
          />
          <span className="small muted">{tr(dict, "formsAdmin.recipientsSurveyHint")}</span>
        </div>
        <h4 className="subtitle">{tr(dict, "formsAdmin.questionsHeading")}</h4>
        {Array.from({ length: 3 }).map((_, i) => (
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
        <button className="btn btn-primary" type="submit">{tr(dict, "formsAdmin.createFormBtn")}</button>
      </form>
    </div>
  );
}