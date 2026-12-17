"use client";

import { useState } from "react";
import { setFormResponseStatusAction } from "@/lib/actions";
import { tr, type Dict } from "@/lib/i18n";
import type { FormSubmissionView } from "@/lib/form-submission-view";
import { FormSubmissionsPanel } from "@/components/FormSubmissionsPanel";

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

export type InquiryRowView = {
  id: string;
  formId: string;
  formTitle: string;
  kindLabel: string;
  respondentName: string | null;
  firstName: string | null;
  lastName: string | null;
  createdAtLabel: string;
  status: string;
  snippet: string;
};

export type InquiryFormPanelView = {
  title: string;
  shareToken: string | null;
  submissions: FormSubmissionView[];
  counts: Record<string, number>;
};

// KID-2589: form-title links in Inquiries expand that form's submissions
// inline under the clicked inquiry row instead of navigating to the funnel.
export function InquiriesList({
  rows,
  forms,
  dict,
}: {
  rows: InquiryRowView[];
  forms: Record<string, InquiryFormPanelView>;
  dict: Dict;
}) {
  const [openRowId, setOpenRowId] = useState<string | null>(null);
  return (
    <>
      {rows.length === 0 && <p className="muted small">{tr(dict, "formsAdmin.noInquiriesMatch")}</p>}
      {rows.map((r) => {
        const open = openRowId === r.id;
        const form = forms[r.formId];
        return (
          <div key={r.id}>
            <div className="list-item">
              <div className="small" style={{ flex: 1, minWidth: 0 }}>
                <button
                  type="button"
                  aria-expanded={open}
                  aria-controls={open ? "responses-panel" : undefined}
                  onClick={() => setOpenRowId((prev) => (prev === r.id ? null : r.id))}
                  style={{
                    fontWeight: 700,
                    color: "inherit",
                    background: "none",
                    border: 0,
                    padding: 0,
                    font: "inherit",
                    cursor: "pointer",
                  }}
                >
                  {r.formTitle}
                </button>
                <span className="badge badge-gray" style={{ marginInlineStart: 8 }}>{r.kindLabel}</span>
                <div>
                  <strong>{r.respondentName ?? tr(dict, "formsAdmin.anonymous")}</strong>
                  {r.firstName
                    ? ` ${tr(dict, "formsAdmin.forChild", { first: r.firstName, last: r.lastName ?? "" })}`
                    : ""}
                  <span className="muted"> · {r.createdAtLabel}</span>
                  <span className="badge" style={{ marginInlineStart: 8 }}>{statusLabelFor(dict, r.status)}</span>
                </div>
                {r.snippet && <div className="muted mt-1">{r.snippet}</div>}
              </div>
              <form action={setFormResponseStatusAction} className="row" style={{ gap: 6, alignItems: "center" }}>
                <input type="hidden" name="responseId" value={r.id} />
                <input type="hidden" name="formId" value={r.formId} />
                <select className="select small" name="status" defaultValue={r.status} style={{ maxWidth: 140 }}>
                  {FORM_RESPONSE_STATUSES.map((s) => (
                    <option key={s} value={s}>{statusLabelFor(dict, s)}</option>
                  ))}
                </select>
                <button className="btn btn-ghost small" type="submit">{tr(dict, "formsAdmin.set")}</button>
              </form>
            </div>
            {open && form && (
              <div className="mb-3">
                <FormSubmissionsPanel
                  dict={dict}
                  formId={r.formId}
                  title={form.title}
                  shareToken={form.shareToken}
                  submissions={form.submissions}
                  counts={form.counts}
                  onClose={() => setOpenRowId(null)}
                />
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}
