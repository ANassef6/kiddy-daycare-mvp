// KID-2407 → KID-2564: what happens when a public "Book a demo / Contact us"
// submission arrives.
//
// Delivery target and public display address are deliberately separate:
//   - PLATFORM_CONTACT_EMAIL (lib/site.ts, the board-set public address) is
//     the ONLY contact address rendered anywhere in the UI: /contact, the
//     disabled/blocked banners, and localized strings.
//   - PLATFORM_CONTACT_NOTIFY_EMAIL (this server-only module, default
//     bluen.dev@gmail.com per the board decision in KID-215) is delivery-only
//     and must never be displayed. Keeping the literal here — reachable only
//     from the server action — keeps it out of client bundles and rendered
//     pages; a test pins that.
//
// KID-2564 (founder decision, 2026-12-08): the EMAIL NOTIFICATION CHANNEL IS
// DROPPED. The former channel called Supabase GoTrue admin inviteUserByEmail
// on every submission; because the notify mailbox's GoTrue user stays
// unconfirmed, GoTrue re-sent its templated invite mail on EVERY contact/demo
// request — repeated empty emails to the founder that carried no inquiry
// content. Every submission is already recorded in the portal inbox, so the
// mail added nothing. This module now:
//
//   1. builds the full notification content (unchanged), and
//   2. logs it for MANUAL forwarding to the notify address.
//
// It never touches the network. Real-content email delivery comes back only
// when a proper mail provider is added to the platform — deliberately NOT in
// this change.
//
// Degradation contract (same as KID-238): nothing here throws or blocks the
// visitor's submission; the outcome is recorded on the contact_request row
// via recordContactMailAttempt and logged.

import type { Row } from "./db";

export type ContactNotifyStatus = "sent" | "pending" | "failed" | "skipped";

export type ContactNotifyOutcome = {
  status: ContactNotifyStatus;
  // Human-readable, safe for logs and the database (never includes secrets).
  detail: string;
};

// Manual-forward target (KID-215). It is NEVER displayed in the UI —
// PLATFORM_CONTACT_EMAIL (lib/site.ts) is the only public contact address.
// Kept in this server-only module so it cannot be pulled into a client bundle.
export const DEFAULT_CONTACT_NOTIFY_EMAIL = "bluen.dev@gmail.com";

export function contactNotifyEmail(): string {
  return process.env.PLATFORM_CONTACT_NOTIFY_EMAIL?.trim() || DEFAULT_CONTACT_NOTIFY_EMAIL;
}

// The notification we would forward to the platform team. Pure so tests can
// assert the content; also the logged/forwardable body.
export function buildContactNotificationEmail(request: Row): {
  to: string;
  subject: string;
  text: string;
} {
  const name = String(request.name ?? "").trim();
  const email = String(request.email ?? "").trim();
  const phone = String(request.phone ?? "").trim();
  const interest = String(request.interest ?? "").trim();
  const message = String(request.message ?? "").trim();
  const lines = [
    `New contact request on the Kiddy marketing site:`,
    ``,
    `Name: ${name || "(none given)"}`,
    `Email: ${email || "(none given)"}`,
    `Phone: ${phone || "(none given)"}`,
    `Interest: ${interest || "(none given)"}`,
    `Message: ${message || "(none given)"}`,
    ``,
    `This row (id ${String(request.id ?? "?")}) is also in the daycare portal inbox.`,
  ];
  return {
    to: contactNotifyEmail(),
    subject: `New Kiddy contact request — ${name || email || "unknown"}`,
    text: lines.join("\n"),
  };
}

// KID-2564: no email is sent. Build the content, log it for manual
// forwarding, and record a "skipped" outcome. Never throws and never touches
// the network — the submission itself is saved to the portal inbox by the
// caller regardless.
export async function notifyPlatformInbox(request: Row): Promise<ContactNotifyOutcome> {
  const preview = buildContactNotificationEmail(request);
  const detail =
    "email notification channel disabled (KID-2564); request saved to the portal inbox, content logged for manual forwarding";
  console.log(`KID-2564 contact ${String(request.id ?? "?")}: ${detail}\n${preview.text}`);
  return { status: "skipped", detail };
}
