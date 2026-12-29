"use client";

import { useState, useTransition } from "react";
import { submitFormAction } from "@/lib/actions";
import { tr, type Dict } from "@/lib/i18n";

export type ParentFormField = {
  id: string;
  label: string;
  type: string;
  required?: boolean;
  options?: string[];
};

// KID-2590 fix: opening and submitting a form/survey happens on the same
// card in place — no ?open= / ?sent= navigation and no document reload.
export default function ParentFormCard({
  formId,
  title,
  kindLabel,
  description,
  responseCount,
  fields,
  initiallyOpen,
  initiallyResponded,
  initiallyAlready = false,
  dict,
}: {
  formId: string;
  title: string;
  kindLabel: string;
  description: string;
  responseCount: number;
  fields: ParentFormField[];
  initiallyOpen: boolean;
  initiallyResponded: boolean;
  initiallyAlready?: boolean;
  dict: Dict;
}) {
  const [responded, setResponded] = useState(initiallyResponded);
  const [already, setAlready] = useState(initiallyAlready);
  const [open, setOpen] = useState(initiallyOpen && !initiallyResponded);
  const [sent, setSent] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const t = (key: string, vars?: Record<string, string | number>) => tr(dict, key, vars);

  return (
    <div className="card mb-4" id={`form-${formId}`}>
      <div className="status-card">
        <div>
          <div style={{ fontWeight: 700, fontSize: 17 }}>{title}</div>
          <div className="muted small" dir="auto">
            {kindLabel} · {t("forms.responsesSoFar", { count: responseCount })}
            {description ? ` — ${description}` : ""}
          </div>
        </div>
        {responded ? (
          <span className="badge badge-green">{t("forms.alreadyRespondedBadge")}</span>
        ) : fields.length > 0 && !open ? (
          <button
            className="btn btn-primary"
            type="button"
            onClick={() => {
              setOpen(true);
              setError(null);
              try {
                const url = new URL(window.location.href);
                url.searchParams.set("open", formId);
                window.history.replaceState(null, "", url.toString());
              } catch (err) {
                console.error("Parent form URL update failed:", err);
              }
            }}
          >
            {t("forms.fillIn")}
          </button>
        ) : null}
      </div>
      {sent && (
        <p className="badge badge-green mt-2" style={{ display: "inline-block" }}>
          {t("forms.sent")}
        </p>
      )}
      {already && !sent && (
        <div role="alert" className="card mt-2" style={{ borderLeft: "4px solid #b45309" }}>
          <p className="small" style={{ margin: 0 }}>{t("forms.alreadyResponded")}</p>
        </div>
      )}
      {responded && !already && (
        <p className="small muted mt-2" style={{ margin: 0 }}>{t("forms.alreadyResponded")}</p>
      )}
      {fields.length > 0 && open && !responded && (
        <form
          className="mt-3"
          action={(fd) => {
            if (pending) return;
            setError(null);
            fd.set("inline", "1");
            start(async () => {
              try {
                const res = (await submitFormAction(fd)) as
                  | { ok: true; formId: string }
                  | { ok: false; error: string }
                  | undefined;
                if (res && "ok" in res && res.ok) {
                  setSent(true);
                  setResponded(true);
                  setOpen(false);
                  try {
                    const url = new URL(window.location.href);
                    url.searchParams.delete("open");
                    window.history.replaceState(null, "", url.toString());
                  } catch (err) {
                    console.error("Parent form URL update failed:", err);
                  }
                  return;
                }
                if (res && "error" in res && res.error === "already") {
                  setAlready(true);
                  setResponded(true);
                  setOpen(false);
                  return;
                }
                setError(t("common.saveFailed"));
              } catch (err) {
                console.error("Inline form submit failed:", err);
                setError(t("common.saveFailed"));
              }
            });
          }}
        >
          <input type="hidden" name="formId" value={formId} />
          {fields.map((field, i) => (
            <div className="field" key={field.id}>
              <label className="label">
                {field.label}
                {field.required ? " *" : ""}
              </label>
              <input type="hidden" name={`field_${i}_key`} value={field.id} />
              <input type="hidden" name={`field_${i}_label`} value={field.label} />
              {field.type === "textarea" ? (
                <textarea className="textarea" name={`field_${i}`} required={field.required} />
              ) : field.type === "select" ? (
                <select className="select" name={`field_${i}`} required={field.required}>
                  <option value="">—</option>
                  {(field.options ?? []).map((o) => (
                    <option key={o} value={o}>{o}</option>
                  ))}
                </select>
              ) : field.type === "checkbox" ? (
                <label className="row small" style={{ alignItems: "center", gap: 8 }}>
                  <input type="checkbox" name={`field_${i}`} value="yes" /> {t("forms.yes")}
                </label>
              ) : (
                <input
                  className="input"
                  name={`field_${i}`}
                  required={field.required}
                  placeholder={field.label}
                />
              )}
            </div>
          ))}
          <button className="btn btn-primary" type="submit" disabled={pending}>
            {pending ? t("common.saving") : t("forms.submit")}
          </button>{" "}
          <button
            className="btn btn-ghost"
            type="button"
            disabled={pending}
            onClick={() => {
              setOpen(false);
              try {
                const url = new URL(window.location.href);
                url.searchParams.delete("open");
                window.history.replaceState(null, "", url.toString());
              } catch (err) {
                console.error("Parent form URL update failed:", err);
              }
            }}
          >
            {t("common.cancel")}
          </button>
          {error && (
            <p role="alert" className="small" style={{ color: "#dc2626", fontWeight: 600 }}>
              {error}
            </p>
          )}
        </form>
      )}
    </div>
  );
}
