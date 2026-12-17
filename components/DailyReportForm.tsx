"use client";

import { useState, useTransition } from "react";
import { saveDailyReportAction } from "@/lib/actions";
import { tr, type Dict } from "@/lib/i18n";

// KID-2590 fix: saving the staff daily report updates the form in place
// instead of redirecting back to the same daily tab (which reloaded the page
// and lost the scroll position).
export default function DailyReportForm({
  childId,
  reportDate,
  dict,
  moods,
  initial,
  labels,
}: {
  childId: string;
  reportDate: string;
  dict: Dict;
  moods: Array<{ value: string; label: string }>;
  initial: {
    summary: string;
    mood: string;
    sleep: string;
    diaper: string;
    breakfast: string;
    lunch: string;
    snack: string;
    observation: string;
    note: string;
    sick: boolean;
  };
  labels: {
    summary: string;
    mood: string;
    sleep: string;
    diaper: string;
    breakfast: string;
    lunch: string;
    snack: string;
    observation: string;
    note: string;
    markAsSick: string;
    saveReport: string;
  };
}) {
  const [pending, start] = useTransition();
  const [status, setStatus] = useState<"idle" | "saved" | "error">("idle");

  return (
    <form
      id="daily-report-form"
      action={(fd) => {
        if (pending) return;
        setStatus("idle");
        fd.set("inline", "1");
        start(async () => {
          try {
            const res = (await saveDailyReportAction(fd)) as { ok?: boolean } | undefined;
            if (res && res.ok === false) {
              setStatus("error");
              return;
            }
            setStatus("saved");
            const form = document.getElementById("daily-report-form");
            form?.dispatchEvent(new Event("daily-report-saved"));
          } catch (err) {
            console.error("Inline daily report save failed:", err);
            setStatus("error");
          }
        });
      }}
    >
      <input type="hidden" name="childId" value={childId} />
      <input type="hidden" name="reportDate" value={reportDate} />
      <div className="field">
        <label className="label">{labels.summary}</label>
        <textarea className="textarea" name="summary" defaultValue={initial.summary} />
      </div>
      <div className="row">
        <div className="col field">
          <label className="label">{labels.mood}</label>
          <select className="select" name="mood" defaultValue={initial.mood}>
            <option value="">—</option>
            {moods.map((m) => (
              <option key={m.value} value={m.value}>{m.label}</option>
            ))}
          </select>
        </div>
        <div className="col field">
          <label className="label">{labels.sleep}</label>
          <input className="input" name="sleep" defaultValue={initial.sleep} placeholder="12:30-14:00" />
        </div>
        <div className="col field">
          <label className="label">{labels.diaper}</label>
          <input className="input" name="diaper" defaultValue={initial.diaper} />
        </div>
      </div>
      <div className="row">
        <div className="col field">
          <label className="label">{labels.breakfast}</label>
          <input className="input" name="breakfast" defaultValue={initial.breakfast} />
        </div>
        <div className="col field">
          <label className="label">{labels.lunch}</label>
          <input className="input" name="lunch" defaultValue={initial.lunch} />
        </div>
        <div className="col field">
          <label className="label">{labels.snack}</label>
          <input className="input" name="snack" defaultValue={initial.snack} />
        </div>
      </div>
      <div className="field">
        <label className="label">{labels.observation}</label>
        <textarea className="textarea" name="observation" defaultValue={initial.observation} />
      </div>
      <div className="field">
        <label className="label">{labels.note}</label>
        <input className="input" name="note" defaultValue={initial.note} />
      </div>
      <label className="row" style={{ alignItems: "center", gap: 8 }}>
        <input type="checkbox" name="sick" defaultChecked={initial.sick} /> <span>{labels.markAsSick}</span>
      </label>
      <div className="mt-3 row" style={{ alignItems: "center", gap: 10 }}>
        <button className="btn btn-primary" type="submit" disabled={pending}>
          {pending ? tr(dict, "common.saving") : labels.saveReport}
        </button>
        {status === "saved" && (
          <span role="status" className="small" style={{ color: "#047857", fontWeight: 600 }}>
            {tr(dict, "common.saved")}
          </span>
        )}
        {status === "error" && (
          <span role="alert" className="small" style={{ color: "#dc2626", fontWeight: 600 }}>
            {tr(dict, "common.saveFailed")}
          </span>
        )}
      </div>
    </form>
  );
}
