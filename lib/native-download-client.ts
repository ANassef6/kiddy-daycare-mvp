"use client";

// KID-2652: export delivery inside the Capacitor WebView.
// The Capacitor shell loads the live site in an Android WebView that has no
// download handling, so the `Content-Disposition: attachment` navigation every
// portal export relies on is silently swallowed and exports appear dead. Inside
// the shell we fetch the export with the signed-in session, save the blob to
// the app cache and hand it to the Android share sheet, so the user can save it
// to Drive/mail/Files. On the plain web this module is inert and links keep
// their original anchor navigation (zero regression).

type CapacitorGlobal = {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
};

export function isNativeShell(): boolean {
  if (typeof window === "undefined") return false;
  const cap = (window as unknown as { Capacitor?: CapacitorGlobal }).Capacitor;
  return !!cap?.isNativePlatform?.();
}

/** Pull the filename out of a `Content-Disposition: attachment; filename="x"` header. */
export function exportFilenameFromDisposition(header: string | null | undefined, fallback: string): string {
  const match = header?.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i);
  if (!match?.[1]) return fallback;
  try {
    return decodeURIComponent(match[1].trim()) || fallback;
  } catch {
    return match[1].trim() || fallback;
  }
}

async function blobToBase64(blob: Blob): Promise<string> {
  // Chunked btoa: big XLSX/CSV exports exceed String.fromCharCode / btoa
  // argument limits when converted in one call.
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * Download an export URL inside the native shell: fetch with the session
 * cookie, write the blob into the app cache directory and open the share sheet
 * so the file can be saved or sent. Throws on fetch/save failure; callers show
 * feedback and fall back to the plain navigation.
 */
export async function downloadExportInShell(href: string): Promise<void> {
  const res = await fetch(href, { credentials: "same-origin" });
  if (!res.ok) throw new Error(`Export failed with HTTP ${res.status}`);
  const filename = exportFilenameFromDisposition(
    res.headers.get("Content-Disposition"),
    `export-${new Date().toISOString().slice(0, 10)}`
  );
  const data = await blobToBase64(await res.blob());
  const [{ Directory, Filesystem }, { Share }] = await Promise.all([
    import("@capacitor/filesystem"),
    import("@capacitor/share"),
  ]);
  const file = await Filesystem.writeFile({
    path: filename,
    data,
    directory: Directory.Cache,
    recursive: true,
  });
  await Share.share({ title: filename, url: file.uri, dialogTitle: "Save or send export" });
}
