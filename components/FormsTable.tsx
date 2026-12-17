"use client";

import { Fragment, useState, useTransition } from "react";
import { generateFormShareLinkAction, loadFormResponsesAction } from "@/lib/actions";
import { tr, type Dict } from "@/lib/i18n";
import type { FormSubmissionView } from "@/lib/form-submission-view";
import { FormSubmissionsPanel } from "@/components/FormSubmissionsPanel";

export type FormRowView = {
  id: string;
  title: string;
  description: string;
  kindLabel: string;
  responseCount: number;
  createdByName: string | null;
  published: boolean;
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

type FormSubmissionsData = {
  submissions: FormSubmissionView[];
  counts: Record<string, number>;
};

// KID-2589: "View submissions" (and the submissions count badge) expand the
// submission funnel inline directly beneath that form's table row, with no
// navigation. Deep links (?view=<id>) keep working by starting expanded.
export function FormsTable({
  rows,
  dict,
  initialViewId,
  initialSubmissions,
  initialCounts,
}: {
  rows: FormRowView[];
  dict: Dict;
  initialViewId?: string;
  initialSubmissions?: FormSubmissionView[];
  initialCounts?: Record<string, number>;
}) {
  const initialOpen =
    initialViewId && rows.some((r) => r.id === initialViewId) ? initialViewId : null;
  const [openId, setOpenId] = useState<string | null>(initialOpen);
  const [data, setData] = useState<Record<string, FormSubmissionsData>>(
    initialOpen && initialSubmissions
      ? { [initialOpen]: { submissions: initialSubmissions, counts: initialCounts ?? {} } }
      : {}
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
    if (data[id]) return;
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
        const loadedCounts = res.counts ?? {};
        setData((prev) => ({
          ...prev,
          [id]: { submissions: loaded, counts: loadedCounts },
        }));
      } else {
        setErrorIds((prev) => ({ ...prev, [id]: true }));
      }
      setLoadingId((current) => (current === id ? null : current));
    });
  }

  return (
    <div className="card">
      <table className="data table-wide">
        <thead>
          <tr>
            <th>{tr(dict, "common.title")}</th>
            <th>{tr(dict, "formsAdmin.colPayment")}</th>
            <th>{tr(dict, "formsAdmin.colFormType")}</th>
            <th>{tr(dict, "formsAdmin.colSubmissions")}</th>
            <th>{tr(dict, "formsAdmin.colCreatedBy")}</th>
            <th>{tr(dict, "formsAdmin.colPublish")}</th>
            <th>{tr(dict, "common.status")}</th>
            <th>{tr(dict, "common.actions")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr>
              <td colSpan={8} className="muted small">{tr(dict, "formsAdmin.noFormsMatch")}</td>
            </tr>
          )}
          {rows.map((f) => {
            const open = openId === f.id;
            const entry = data[f.id];
            const loading = open && loadingId === f.id && !entry;
            const error = open && !!errorIds[f.id];
            return (
              <Fragment key={f.id}>
                <tr>
                  <td data-label={tr(dict, "common.title")}>
                    <strong>{f.title}</strong>
                    {f.description ? <div className="muted small">{f.description}</div> : null}
                  </td>
                  <td className="small muted" data-label={tr(dict, "formsAdmin.colPayment")}>—</td>
                  <td className="small" data-label={tr(dict, "formsAdmin.colFormType")}>{f.kindLabel}</td>
                  <td className="small" data-label={tr(dict, "formsAdmin.colSubmissions")}>
                    <button
                      type="button"
                      className="badge"
                      aria-expanded={open}
                      aria-controls={open ? "responses-panel" : undefined}
                      style={{ textDecoration: "none", cursor: "pointer" }}
                      onClick={() => toggle(f.id)}
                    >
                      {f.responseCount}
                    </button>
                  </td>
                  <td className="small" data-label={tr(dict, "formsAdmin.colCreatedBy")}>
                    {f.createdByName ?? "—"}
                  </td>
                  <td className="small" data-label={tr(dict, "formsAdmin.colPublish")}>
                    <span className={f.published ? "badge badge-green" : "badge badge-gray"}>
                      {f.published ? tr(dict, "formsAdmin.stateLive") : tr(dict, "formsAdmin.stateDraft")}
                    </span>
                  </td>
                  <td className="small" data-label={tr(dict, "common.status")}>
                    {f.published && f.shareToken ? (
                      <a className="small muted" href={`/forms/f/${f.shareToken}`} target="_blank" rel="noreferrer">
                        /forms/f/{f.shareToken.slice(0, 10)}…
                      </a>
                    ) : (
                      tr(dict, "formsAdmin.notPublished")
                    )}
                  </td>
                  <td data-label={tr(dict, "common.actions")}>
                    <div className="row" style={{ gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-ghost small"
                        aria-expanded={open}
                        aria-controls={open ? "responses-panel" : undefined}
                        onClick={() => toggle(f.id)}
                      >
                        {tr(dict, "formsAdmin.viewSubmissionsBtn")}
                      </button>
                      <form action={generateFormShareLinkAction}>
                        <input type="hidden" name="formId" value={f.id} />
                        <button className="btn btn-ghost small" type="submit">
                          {f.published
                            ? tr(dict, "formsAdmin.regenerateLinkBtn")
                            : tr(dict, "formsAdmin.publishBtn")}
                        </button>
                      </form>
                    </div>
                  </td>
                </tr>
                {open && (
                  <tr>
                    <td colSpan={8} style={{ padding: 0, border: 0, background: "transparent" }}>
                      <FormSubmissionsPanel
                        dict={dict}
                        formId={f.id}
                        title={f.title}
                        shareToken={f.shareToken}
                        submissions={entry?.submissions ?? []}
                        counts={entry?.counts ?? null}
                        loading={loading}
                        error={error}
                        onClose={close}
                      />
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
