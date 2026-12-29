// KID-2646: the parent invite as a scannable QR code.
//
// Staff could already hand a parent the activation link (email fallback
// banner, Resend invite button), but a phone-scannable code is the enrollment
// surface: show it on screen or print the page and the parent's camera opens
// the exact same invite-accept page (`/register?code=...`) the email carries.
//
// Deliberately minimal:
//   - The deep link is the EXISTING activation URL — `activationUrlForCode`
//     with the public origin (KID-119) and the known email/name prefilled.
//     No new route, no new schema; activation still flows through
//     registerAction and marks the invite row accepted (KID-2644 slice).
//   - The QR is rendered server-side per render (SVG). Codes are single-use
//     registration tokens whose uniqueness matters, not secrecy — encoding
//     them in a picture on a staff page is the same exposure as printing the
//     link, which the pending banner already does.
//   - Every step is best-effort: a QR failure degrades to "no QR block",
//     never a 500 on the child profile page.

import { publicOrigin } from "./url";
import { activationUrlForCode, isValidInviteCode } from "./invite-email";

export type ParentInviteQr = {
  /** The full deep link encoded in the QR (same URL the email fallback shows). */
  url: string;
  /** SVG as a data-URL `<img>` src — crisp at any size, prints cleanly. */
  img: string;
  /** The single-use invite code, shown as a fallback under the QR. */
  code: string;
};

/** One invite-shaped row (invite table rows or plain literals). */
export type InviteLike = { code?: unknown; email?: unknown };

/** Build the parent-facing deep link for one pending invite row. Returns null
 *  when there is no public origin to encode or the row has no usable code —
 *  a QR pointing at localhost or an empty code would be worse than no QR. */
export async function parentInviteQrUrl(
  invite: InviteLike,
  requestOrigin: string,
  prefill?: { name?: string }
): Promise<string | null> {
  const code = String(invite?.code ?? "").trim();
  const email = String(invite?.email ?? "").trim().toLowerCase();
  if (!isValidInviteCode(code) || !email) return null;
  const origin = await publicOrigin(requestOrigin);
  if (!origin) return null;
  return activationUrlForCode(origin, code, { email, name: prefill?.name });
}

/** Render one URL as an inline SVG QR (quiet zone 2, EC level M — screens and
 *  paper scans both tolerate it). Never throws: callers degrade to no QR. */
export async function renderInviteQrSvg(url: string): Promise<string | null> {
  try {
    const QRCode = (await import("qrcode")).default;
    const svg = await QRCode.toString(url, {
      type: "svg",
      errorCorrectionLevel: "M",
      margin: 2,
      color: { dark: "#111827", light: "#ffffff" },
    });
    return svg.includes("<svg") ? svg : null;
  } catch (err) {
    console.error("KID-2646 invite QR render failed:", err);
    return null;
  }
}

/** SVG data-URL for an arbitrary URL (banner reuse) — null on failure. */
export async function inviteQrImgSrc(url: string): Promise<string | null> {
  const svg = await renderInviteQrSvg(url);
  if (!svg) return null;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

/** One call for the UI: deep link + QR image + code, or null when either the
 *  link or the picture cannot be built. */
export async function parentInviteQr(
  invite: InviteLike,
  requestOrigin: string,
  prefill?: { name?: string }
): Promise<ParentInviteQr | null> {
  const url = await parentInviteQrUrl(invite, requestOrigin, prefill);
  if (!url) return null;
  const img = await inviteQrImgSrc(url);
  if (!img) return null;
  return { url, img, code: String(invite.code ?? "").trim() };
}
