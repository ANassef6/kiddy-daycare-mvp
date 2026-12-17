"use client";

import { setFormResponseStatusAction } from "@/lib/actions";
import { tr, type Dict } from "@/lib/i18n";
import type { FormSubmissionView } from "@/lib/form-submission-view";

const FORM_RESPONSE_STATUSES = ["new", "viewed", "contacted", "completed", "archived"] as const;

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

function stripHtml(v: unknown): string {
  return String(v ?? "").replace(/<[^>]*>/g, "");
}

function parseAnswers(raw: string): Record<string, any> {
  try {
    const parsed = JSON.parse(String(raw ?? "{}"));
    return parsed && typeof parsed === "object" ? (parsed as Record<string, any>) : {};
  } catch {
    return {};
  }
}

// KID-2589: the submission funnel rendered inline under the clicked form row
// (or inquiry row) instead of navigating to a separate ?view= page.
export function FormSubmissionsPanel({
  dict,
  formId,
  title,
  shareToken,
  submissions,
  counts,
  loading = false,
  error = false,
  onClose,
}: {
  dict: Dict;
  formId: string;
  title: string;
  shareToken?: string | null;
  submissions: FormSubmissionView[];
  counts: Record<string, number> | null;
  loading?: boolean;
  error?: boolean;
  onClose: () => void;
}) {
  const funnel = [
    ["new", tr(dict, "formsAdmin.funnelNew"), counts?.new ?? 0],
    ["viewed", tr(dict, "formsAdmin.funnelViewed"), counts?.viewed ?? 0],
    ["contacted", tr(dict, "formsAdmin.funnelContacted"), counts?.contacted ?? 0],
    ["completed", tr(dict, "formsAdmin.funnelCompleted"), counts?.completed ?? 0],
    ["archived", tr(dict, "formsAdmin.funnelArchived"), counts?.archived ?? 0],
  ] as const;
  const entered = submissions.reduce((n, r) => n + (r.status !== "archived" ? 1 : 0), 0);
  return (
    <div className="card" id="responses-panel" style={{ scrollMarginTop: 16 }}>
      <div className="row" style={{ justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <h3 className="subtitle" style={{ margin: 0 }}>{tr(dict, "formsAdmin.funnelTitle", { title })}</h3>
        <div className="row" style={{ gap: 6, alignItems: "center" }}>
          {shareToken ? (
            <a className="btn btn-ghost small" href={`/forms/f/${shareToken}`} target="_blank" rel="noreferrer">
              {tr(dict, "formsAdmin.openParentLink")}
            </a>
          ) : null}
          <button type="button" className="btn btn-ghost small" onClick={onClose}>
            {tr(dict, "formsAdmin.clear")}
          </button>
        </div>
      </div>
      {loading ? (
        <p className="muted small">{tr(dict, "common.loading")}</p>
      ) : error ? (
        <p className="muted small">{tr(dict, "common.loadFailed")}</p>
      ) : (
        <>
          <div className="card mb-4 mt-3">
            <h3 className="subtitle">{tr(dict, "formsAdmin.submissionFunnel")}</h3>
            <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
              {funnel.map(([key, label, n], idx) => (
                <div key={key} className="row" style={{ alignItems: "center", gap: 6 }}>
                  <div className="card" style={{ minWidth: 130, textAlign: "center", padding: "12px 16px" }}>
                    <div style={{ fontSize: 24, fontWeight: 800 }}>{n}</div>
                    <div className="muted small">{label}</div>
                  </div>
                  {idx < funnel.length - 1 && <span className="muted">→</span>}
                </div>
              ))}
            </div>
            <p className="small muted mt-2">
              {tr(dict, "formsAdmin.openTotalSubmissions", { open: entered, total: submissions.length })}
            </p>
          </div>

          <div className="card">
            <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
              <h3 className="subtitle">{tr(dict, "formsAdmin.submissionsHeading")}</h3>
              <span className="muted small">{tr(dict, "formsAdmin.totalCount", { count: submissions.length })}</span>
            </div>
            {submissions.length === 0 && <p className="muted small">{tr(dict, "formsAdmin.noSubmissionsYet")}</p>}
            {submissions.map((r) => {
              const answers = parseAnswers(r.answers_json) as Record<string, string>;
              const snippet = Object.entries(answers)
                .slice(0, 3)
                .map(([k, v]) => `${stripHtml(k)}: ${String(v).slice(0, 60)}`)
                .join(" · ");
              return (
                <div className="list-item" key={r.id}>
                  <div className="small" style={{ flex: 1 }}>
                    <strong>{r.respondent_name ?? tr(dict, "formsAdmin.anonymous")}</strong>
                    {r.first_name
                      ? ` ${tr(dict, "formsAdmin.forChild", { first: r.first_name, last: r.last_name ?? "" })}`
                      : ""}
                    <span className="muted"> · {r.created_at_label}</span>
                    <div className="muted mt-1">{snippet}</div>
                  </div>
                  <form action={setFormResponseStatusAction} className="row" style={{ gap: 6, alignItems: "center" }}>
                    <input type="hidden" name="responseId" value={r.id} />
                    <input type="hidden" name="formId" value={formId} />
                    <select className="select small" name="status" defaultValue={r.status} style={{ maxWidth: 140 }}>
                      {FORM_RESPONSE_STATUSES.map((s) => (
                        <option key={s} value={s}>{statusLabelFor(dict, s)}</option>
                      ))}
                    </select>
                    <button className="btn btn-ghost small" type="submit">{tr(dict, "formsAdmin.set")}</button>
                  </form>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
