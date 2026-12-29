"use client";

import { useState, useTransition } from "react";
import { loadFormResponsesAction } from "@/lib/actions";
import { tr, type Dict } from "@/lib/i18n";
import type { FormSubmissionView } from "@/lib/form-submission-view";

export type SurveyCardView = {
  id: string;
  title: string;
  description: string;
  audienceText: string;
  createdByName: string | null;
  responseCount: number;
  shareToken: string | null;
};

function syncViewParam(id: string | null): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (id) url.searchParams.set("view", id);
  else url.searchParams.delete("view");
  url.hash = "";
  window.history.replaceState(window.history.state, "", url.pathname + url.search);
}

function parseAnswers(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(String(raw ?? "{}"));
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

// KID-2589: responses expand directly beneath the clicked survey card with
// client state only — no navigation, no reload. Deep links (?view=<id>) start
// with that card expanded, and Clear / clicking the card's button collapses it.
export function SurveysList({
  surveys,
  dict,
  initialViewId,
  initialResponses,
}: {
  surveys: SurveyCardView[];
  dict: Dict;
  initialViewId?: string;
  initialResponses?: FormSubmissionView[];
}) {
  const initialOpen =
    initialViewId && surveys.some((s) => s.id === initialViewId) ? initialViewId : null;
  const [openId, setOpenId] = useState<string | null>(initialOpen);
  const [responsesByForm, setResponsesByForm] = useState<Record<string, FormSubmissionView[]>>(
    initialOpen && initialResponses ? { [initialOpen]: initialResponses } : {}
  );
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [errorIds, setErrorIds] = useState<Record<string, boolean>>({});
  const [, start] = useTransition();

  function close() {
    setOpenId(null);
    syncViewParam(null);
  }

  function toggle(id: string) {
    if (openId === id) {
      close();
      return;
    }
    setOpenId(id);
    syncViewParam(id);
    if (responsesByForm[id]) return;
    setErrorIds((prev) => {
      if (!prev[id]) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setLoadingId(id);
    start(async () => {
      const res = await loadFormResponsesAction(id);
      if (res && "responses" in res && res.responses) {
        const loaded = res.responses;
        setResponsesByForm((prev) => ({ ...prev, [id]: loaded }));
      } else {
        setErrorIds((prev) => ({ ...prev, [id]: true }));
      }
      setLoadingId((current) => (current === id ? null : current));
    });
  }

  return (
    <>
      {surveys.map((f) => {
        const open = openId === f.id;
        const loading = open && loadingId === f.id && !responsesByForm[f.id];
        const error = open && !!errorIds[f.id];
        const responses = responsesByForm[f.id];
        return (
          <div key={f.id}>
            <div className="card mb-4">
              <div className="row" style={{ alignItems: "center", justifyContent: "space-between" }}>
                <div style={{ fontWeight: 700, fontSize: 17 }}>{f.title}</div>
                <span className="badge">
                  {tr(dict, "surveysAdmin.responseCount", { count: f.responseCount })}
                </span>
              </div>
              {f.description && <p className="small muted mt-1">{f.description}</p>}
              <div className="small muted mt-1">
                {tr(dict, "surveysAdmin.audienceLabel")}: {f.audienceText}
              </div>
              {f.createdByName && (
                <div className="small muted mt-1">
                  {tr(dict, "surveysAdmin.askedBy", { name: f.createdByName })}
                </div>
              )}
              <div className="mt-3 row" style={{ gap: 6 }}>
                <button
                  type="button"
                  className="btn btn-ghost small"
                  aria-expanded={open}
                  aria-controls={open ? "responses-panel" : undefined}
                  onClick={() => toggle(f.id)}
                >
                  {tr(dict, "surveysAdmin.viewResponsesBtn")}
                </button>
                {f.shareToken && (
                  <span className="small muted">
                    {tr(dict, "surveysAdmin.parentLinkLabel")}{" "}
                    <a href={`/forms/f/${f.shareToken}`}>{`/forms/f/${f.shareToken}`}</a>
                  </span>
                )}
              </div>
            </div>

            {open && (
              <div className="card mb-4" id="responses-panel" style={{ scrollMarginTop: 16 }}>
                <div className="row" style={{ justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                  <h3 className="subtitle" style={{ margin: 0 }}>
                    {tr(dict, "surveysAdmin.responsesToTitle", { title: f.title })}
                  </h3>
                  <button type="button" className="btn btn-ghost small" onClick={close}>
                    {tr(dict, "formsAdmin.clear")}
                  </button>
                </div>
                {loading && <p className="muted small">{tr(dict, "common.loading")}</p>}
                {error && <p className="muted small">{tr(dict, "common.loadFailed")}</p>}
                {!loading && !error && responses && (
                  <>
                    {responses.length === 0 && (
                      <p className="muted small">{tr(dict, "surveysAdmin.noResponsesYet")}</p>
                    )}
                    {responses.map((r) => {
                      const answers = parseAnswers(r.answers_json);
                      return (
                        <div className="list-item" key={r.id}>
                          <div className="small">
                            <strong>{r.respondent_name ?? tr(dict, "surveysAdmin.anonymous")}</strong>
                            {r.first_name
                              ? ` ${tr(dict, "surveysAdmin.forChild", { first: r.first_name, last: r.last_name ?? "" })}`
                              : ""}
                            <div className="muted">
                              {Object.entries(answers)
                                .map(([k, v]) => `${k}: ${String(v)}`)
                                .join(" · ")}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </>
                )}
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}
