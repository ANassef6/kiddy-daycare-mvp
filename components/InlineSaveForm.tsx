"use client";

import { useState, useTransition } from "react";
import { tr, type Dict } from "@/lib/i18n";

// KID-2590 fix: a settings/preferences save form that runs the action with
// inline=1, shows a saved/error message in place, and never navigates.
export default function InlineSaveForm({
  action,
  dict,
  className,
  style,
  children,
  successMessage,
}: {
  action: (formData: FormData) => Promise<unknown>;
  dict: Dict;
  className?: string;
  style?: React.CSSProperties;
  children: React.ReactNode;
  successMessage?: string;
}) {
  const [pending, start] = useTransition();
  const [status, setStatus] = useState<"idle" | "saved" | "error">("idle");

  return (
    <form
      className={className}
      style={style}
      aria-busy={pending}
      action={(fd) => {
        if (pending) return;
        setStatus("idle");
        fd.set("inline", "1");
        start(async () => {
          try {
            const res = (await action(fd)) as { ok?: boolean } | undefined;
            if (res && res.ok === false) {
              setStatus("error");
              return;
            }
            setStatus("saved");
          } catch (err) {
            console.error("Inline save failed:", err);
            setStatus("error");
          }
        });
      }}
    >
      {children}
      {status === "saved" && (
        <p role="status" className="small" style={{ color: "#047857", fontWeight: 600, marginTop: 8 }}>
          {successMessage ?? tr(dict, "common.saved")}
        </p>
      )}
      {status === "error" && (
        <p role="alert" className="small" style={{ color: "#dc2626", fontWeight: 600, marginTop: 8 }}>
          {tr(dict, "common.saveFailed")}
        </p>
      )}
    </form>
  );
}
