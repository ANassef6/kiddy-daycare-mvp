// KID-2638: deep links delivered to the Capacitor shell are App Links for the
// shell's own origin (sunshine.kiddyapp.net, verified through the assetlinks
// registry). Only same-origin links are allowed to steer the WebView; foreign
// URLs are rejected so an unexpected intent can never load another site into
// the shell.
export function resolveCapacitorDeepLink(url: string | null | undefined, currentOrigin: string): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.origin !== currentOrigin) return null;
    return parsed.href;
  } catch {
    return null;
  }
}
