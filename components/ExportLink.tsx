"use client";

// KID-2652: portal export link that also works inside the Capacitor WebView.
// In plain browsers the plain anchor navigation is preserved untouched; inside
// the native shell the click is intercepted and the export is fetched to the
// share sheet instead (the WebView swallows attachment navigations — see
// lib/native-download-client.ts). Drop-in replacement for the export <a>/<Link>
// anchors pointing at /api/export.

import { useCallback, type CSSProperties, type ReactNode } from "react";
import { downloadExportInShell, isNativeShell } from "@/lib/native-download-client";

type ExportLinkProps = {
  href: string;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
};

export default function ExportLink({ href, className, style, children }: ExportLinkProps) {
  const onClick = useCallback(
    (event: React.MouseEvent<HTMLAnchorElement>) => {
      if (!isNativeShell()) return;
      event.preventDefault();
      const anchor = event.currentTarget;
      downloadExportInShell(href).catch((err) => {
        console.error("KID-2652 export download failed:", err);
        window.alert("Export failed. Please try again.");
        anchor.click();
      });
    },
    [href]
  );
  return (
    <a className={className} style={style} href={href} onClick={onClick}>
      {children}
    </a>
  );
}
