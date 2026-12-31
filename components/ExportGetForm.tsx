"use client";

// KID-2652: report-center export form that also works inside the Capacitor
// WebView. The form stays a plain GET navigation to /api/export on the web; in
// the native shell the submit is intercepted, the fields are serialized into
// the action URL and the export is fetched to the share sheet (the WebView
// swallows attachment navigations — see lib/native-download-client.ts).

import { useCallback, type FormEvent, type ReactNode } from "react";
import { downloadExportInShell, isNativeShell } from "@/lib/native-download-client";

type ExportGetFormProps = {
  action: string;
  children: ReactNode;
};

export default function ExportGetForm({ action, children }: ExportGetFormProps) {
  const onSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      if (!isNativeShell()) return;
      event.preventDefault();
      const form = event.currentTarget;
      const params = new URLSearchParams();
      for (const [key, value] of new FormData(form).entries()) {
        params.append(key, typeof value === "string" ? value : value.name);
      }
      downloadExportInShell(`${action}?${params.toString()}`).catch((err) => {
        console.error("KID-2652 export download failed:", err);
        window.alert("Export failed. Please try again.");
        form.submit();
      });
    },
    [action]
  );
  return (
    <form method="get" action={action} className="row" style={{ gap: 10, alignItems: "flex-end", flexWrap: "wrap" }} onSubmit={onSubmit}>
      {children}
    </form>
  );
}
