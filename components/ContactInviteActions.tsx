// KID-171 (D1): the family-contact row's invite affordance.
//
// Presentational only: the state comes from `contactInviteState`
// (lib/contact-invite-state.ts) and this component maps it to exactly one
// outcome. The mapping used to be inline arithmetic in the child profile page,
// where a confirmed account and a missing account were indistinguishable — so an
// active parent was offered "Send invite". Keeping the mapping here makes each
// state assertable without a browser (tests/unit/kid171-*.test.ts).
//
// `activatedLabel` is passed in rather than imported from the i18n dictionaries
// so the caller owns the active locale.

import type { ContactInviteState } from "@/lib/contact-invite-state";
import type { ParentInviteQr } from "@/lib/invite-qr";
import InviteQrImage from "./InviteQrImage";
import ResendActivationButton from "./ResendActivationButton";
import ResendInviteButton from "./ResendInviteButton";
import SendInviteButton from "./SendInviteButton";

/** KID-2646: localized copy for the QR invite block (the caller owns the
 *  active locale, same convention as `activatedLabel`). */
export type InviteQrLabels = { show: string; hint: string; code: string };

export default function ContactInviteActions({
  state,
  childId,
  relationship,
  activatedLabel,
  qr,
  qrLabels,
}: {
  state: ContactInviteState;
  childId: string;
  relationship: string;
  activatedLabel: string;
  /** KID-2646: scannable invite for a contact with a pending invite row. */
  qr?: ParentInviteQr | null;
  qrLabels?: InviteQrLabels;
}) {
  switch (state.kind) {
    case "resend_activation":
      return (
        <>
          <br />
          <ResendActivationButton email={state.email} />
        </>
      );
    case "resend_invite": {
      const labels = qrLabels ?? { show: "Show QR invite", hint: "Parents scan this code with their phone camera to open the activation page.", code: "Invite code" };
      return (
        <>
          <br />
          <ResendInviteButton inviteId={state.inviteId} />
          {qr && (
            <details data-testid="invite-qr" className="small" style={{ marginTop: 4 }}>
              <summary style={{ cursor: "pointer" }}>{labels.show}</summary>
              <div style={{ marginTop: 8, display: "flex", gap: 12, alignItems: "flex-start", flexWrap: "wrap" }}>
                {/* Data-URL SVG QR (KID-2646): next/image cannot optimize it. */}
                <InviteQrImage src={qr.img} size={180} alt={labels.show} />
                <div style={{ minWidth: 0 }}>
                  <p className="muted" style={{ margin: "0 0 8px", maxWidth: 320 }}>{labels.hint}</p>
                  <p style={{ margin: 0, overflowWrap: "anywhere" }}>
                    <a href={qr.url}>{qr.url}</a>
                  </p>
                  <p className="muted" style={{ margin: "8px 0 0" }}>{labels.code}: <strong>{qr.code}</strong></p>
                </div>
              </div>
            </details>
          )}
        </>
      );
    }
    case "send_invite":
      return (
        <>
          <br />
          <SendInviteButton childId={childId} email={state.email} relationship={relationship} />
        </>
      );
    case "activated":
      // KID-171: an explicit state, not the absence of a button. An activated
      // parent's contact now says so, so "no affordance" can never again be
      // read as "we forgot to check".
      return (
        <>
          <br />
          <span className="muted" data-testid="contact-activated" style={{ fontSize: 12 }}>
            {activatedLabel}
          </span>
        </>
      );
    default:
      return null;
  }
}