"use client";

import { useState, useTransition } from "react";
import { acknowledgeIncidentAction } from "@/lib/actions";
import { tr, type Dict } from "@/lib/i18n";

// KID-2590 fix: acknowledging an incident updates the card in place instead
// of redirecting back to the incidents page.
export default function AcknowledgeIncidentButton({
  incidentId,
  acknowledged,
  portal = false,
  dict,
  ackedLabel,
  openLabel,
  buttonLabel,
  buttonClassName = "btn btn-ghost small",
}: {
  incidentId: string;
  acknowledged: boolean;
  portal?: boolean;
  dict: Dict;
  ackedLabel: string;
  openLabel: string;
  buttonLabel: string;
  buttonClassName?: string;
}) {
  const [acked, setAcked] = useState(acknowledged);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  if (acked) return <span className="badge badge-green">{ackedLabel}</span>;
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
      <span className="badge badge-red">{openLabel}</span>
      <form
        action={(fd) => {
          start(async () => {
            setError(null);
            fd.set("id", incidentId);
            fd.set("inline", "1");
            if (portal) fd.set("portal", "1");
            try {
              const res = (await acknowledgeIncidentAction(fd)) as
                | { ok: true }
                | { ok: false; error: string }
                | undefined;
              if (res && "ok" in res && res.ok) setAcked(true);
              else setError(tr(dict, "common.saveFailed"));
            } catch (err) {
              console.error("Inline incident acknowledgement failed:", err);
              setError(tr(dict, "common.saveFailed"));
            }
          });
        }}
      >
        <button className={buttonClassName} type="submit" disabled={pending}>
          {pending ? tr(dict, "common.saving") : buttonLabel}
        </button>
      </form>
      {error && (
        <span role="alert" className="small" style={{ color: "#dc2626", fontWeight: 600 }}>
          {error}
        </span>
      )}
    </span>
  );
}
