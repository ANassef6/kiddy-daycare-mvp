"use client";

import { useState, useTransition } from "react";
import { respondConsentAction } from "@/lib/actions";
import { tr, type Dict } from "@/lib/i18n";

// KID-2590 fix: approve/deny a consent request in place — the badge flips
// without a route reload.
export default function ConsentDecision({
  consentId,
  initialStatus,
  dict,
  labels,
}: {
  consentId: string;
  initialStatus: string;
  dict: Dict;
  labels: { approved: string; denied: string; pending: string; approve: string; deny: string };
}) {
  const [status, setStatus] = useState(initialStatus);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const tone =
    status === "approved" ? "badge badge-green" : status === "denied" ? "badge badge-red" : "badge";
  const label =
    status === "approved" ? labels.approved : status === "denied" ? labels.denied : labels.pending;

  const respond = (next: "approved" | "denied") => {
    if (pending) return;
    setError(null);
    start(async () => {
      const fd = new FormData();
      fd.set("id", consentId);
      fd.set("status", next);
      fd.set("inline", "1");
      try {
        const res = (await respondConsentAction(fd)) as
          | { ok: true; status: string }
          | { ok: false; error: string }
          | undefined;
        if (res && res.ok === true) setStatus(res.status);
        else setError(tr(dict, "common.saveFailed"));
      } catch (err) {
        console.error("Inline consent response failed:", err);
        setError(tr(dict, "common.saveFailed"));
      }
    });
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 6 }}>
      <span className={tone}>{label}</span>
      {status === "pending" && (
        <div className="row" style={{ gap: 8 }}>
          <button
            className="btn btn-accent"
            type="button"
            disabled={pending}
            onClick={() => respond("approved")}
          >
            {labels.approve}
          </button>
          <button
            className="btn btn-ghost"
            type="button"
            disabled={pending}
            onClick={() => respond("denied")}
          >
            {labels.deny}
          </button>
        </div>
      )}
      {error && (
        <span role="alert" className="small" style={{ color: "#dc2626", fontWeight: 600 }}>
          {error}
        </span>
      )}
    </div>
  );
}
