"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { LANG_COOKIE, tenancyDisabledMessage, getDictionary, localeOf, tr, type Dict, type Locale, type TenancyDisabledReason } from "@/lib/i18n";
import { i18nForAccount } from "@/lib/i18n-session";
import {
  createAccount,
  findAccountByEmail,
  getAccount,
  mustChangePasswordFor,
  updateAccountPassword,
  verifyPassword,
  createSessionToken,
  setPin,
  verifyToken,
  setEmailConfirmed,
  emailConfirmedFor,
  staffIdForAccount,
  homeForRole,
  readSessionFromCookieValue,
} from "@/lib/auth";
import { sessionCookieOptions } from "@/lib/auth";
import {
  FORM_RESPONDENT_COOKIE,
  formRespondentAccountKey,
  formRespondentAnonKey,
  readFormRespondentId,
} from "@/lib/form-responses";
import { queryGet, queryRun, queryAll, ensureSchema, isForeignKeyViolation } from "@/lib/db";
import { normalizeCurrency } from "@/lib/currency";
import { isValidTimeZone, zonedDateKey } from "@/lib/timezone";
import { parsePaymentLink } from "@/lib/instapay";
import { validatePaymentProof, paymentProofFilename } from "@/lib/payment-proof";
import { validateContract, contractStorageFilename } from "@/lib/contract";
import {
  DOCUMENT_MIME_EXT,
  MAX_DRIVE_FILE_BYTES,
  MAX_MESSAGE_ATTACHMENT_BYTES,
  MAX_MESSAGE_VIDEO_DURATION_SECONDS,
  MAX_VIDEO_DURATION_SECONDS,
  mediaKind,
  validateBrandingFile,
  validateMediaAttachment,
  validatePhotoFile,
} from "@/lib/media-limits";
import { mp4DurationSeconds } from "@/lib/video-duration";
import { configuredReportDate, isIsoDate, todayIso } from "@/lib/report-dates";
// KID-1178/F-06: brute-force + abuse throttling (see lib/rate-limit.ts).
import {
  authAttemptGuard,
  recordAuthFailure,
  recordAuthSuccess,
  throttle,
  RATE_LIMIT_RULES,
  clientIpFrom,
} from "@/lib/rate-limit";
import {
  isAccountAccessWithdrawn,
  runWithdrawalSweep,
  isChildInScope,
  isChildVisibleToAccount,
  scopedRoomIds,
  messagingRoomIds,
  setBusStatus,
  canTargetWholeCenter,
  canTargetClassroom,
  eventEditableBy,
  BusCycleError,
  type BusCycleErrorCode,
} from "@/lib/store";
// KID-2552: typed plan-limit errors from the data layer, mapped to clear
// messages with the limit and the upgrade path.
import { PlanLimitError } from "@/lib/plan-limits";
import {
  getInviteByCode,
  linkFamily,
  linkSiblingsByParentEmail,
  registerCheckInOut,
  upsertDailyReport,
  createNewsfeedPost,
  addComment,
  createConsents,
  respondConsentForAccount,
  createIncident,
  acknowledgeIncidentForAccount,
  createChild,
  createStaff,
  createRoom,
  updateRoom,
  getRoom,
  getChild,
  addContact,
  logChildStatus,
  ChildStatusGuardError,
  createInvite,
  updateInstitute,
  createContactRequest,
  createEvent,
  getEvent,
  updateEvent,
  addEventMedia,
  createForm,
  saveFormResponse,
  findFormResponseForRespondent,
  DuplicateFormResponseError,
  createTag,
  setChildTags,
  addDriveFile,
  createObservation,
  createSupportTicket,
  setTicketStatus,
  sendMessage,
  markRead,
  createChildBilling,
  updateChildBilling,
  setChildBillingPaymentProof,
  updateChildPhoto,
  updateChildDetails,
  updateStaffPhoto,
  updateRoomPhoto,
  toggleLike,
  listPostLikers,
  newsfeedPostVisibleToAccount,
  setNewsfeedPhotoTags,
  saveWorkingHours,
  checkInAllowed,
  parentCheckInOutAllowed,
  // KID-2570: the three other Parents settings toggles and the per-child
  // family role they are enforced against.
  parentMediaTaggingAllowed,
  parentChildDataAllowed,
  parentChildContactsAllowed,
  familyRoleForChild,
  upsertChildHealth,
  deleteContact,
  createDaycare,
  setInstituteActive,
  getInstitute,
  getClosingDay,
  createClosingDay,
  updateClosingDay,
  deleteClosingDay,
  notifyClosingDay,
  closingDayGateForChild,
  closingDayGateForDaycare,
  threadParticipantRoles,
  threadParticipantIds,
} from "@/lib/store";
import {
  messagingFlagsFromInstitute,
  messagingKindAllowed,
  pairMessagingKind,
  threadMessagingKind,
} from "@/lib/messaging-policy";
import type { WorkingWeek } from "@/lib/working-hours";
import { evaluatePickupTime } from "@/lib/pickup-policy";
import {
  checkInRefusalMessage,
  geofenceRefusalMessage,
  pickupRefusalMessage,
  closingRefusalMessage,
} from "@/lib/policy-messages";
import {
  geofenceFromInstitute,
  evaluateGeofence,
  isGeofenceRadius,
  parseLatitude,
  parseLongitude,
} from "@/lib/geofence";
import { supabaseConfigured, getSupabase, isGoTrueAlreadyRegisteredError, isGoTrueServerError } from "@/lib/supabase";
import {
  storageAdminConfigured,
  uploadPrivateObject,
  uploadPublicObject,
} from "@/lib/storage";
import { isAllowedPurposeMime, maxUploadBytesFor, validateUploadIntent } from "@/lib/media-upload";
import { finalizeUploadedRef } from "@/lib/media-finalize";
import {
  observationAttachmentKind,
  type ObservationAttachment,
} from "@/lib/observation-attachments";
import { activationStepError } from "@/lib/activation";
import { requestOrigin, publicOrigin, resetRedirectOrigin } from "@/lib/url";
import { sendContactInvite, contactNameForInvite } from "@/lib/contact-invite";
import { PLATFORM_CONTACT_EMAIL } from "@/lib/site";
import { accountRoleForStaffRole, isAdminRole, isOwnerRole } from "@/lib/role";
import { customPageGranted, createRole, updateRole, deleteRole, setStaffAccountRole } from "@/lib/roles-store";
import { sanitizePermissionKeys, settingsSavePageKey } from "@/lib/permissions";
import { requireSession } from "@/lib/require";
import { recordAuditEvent } from "@/lib/audit";
import { recordToolUsage } from "@/lib/tool-usage";
import { createEnhancementRequest } from "@/lib/enhancements";
import { syncChatwootContactForAccount } from "@/lib/chatwoot-contacts";
import {
  PLATFORM_OPERATOR_ROLE,
  defaultThemeTokens,
  isPlatformOperator,
  isPlatformOperatorEmail,
  isPlatformOperatorRole,
} from "@/lib/platform";
import {
  DEFAULT_ACCOUNT_PASSWORD,
  resetAccountPasswordToDefault,
  syncGoTruePassword,
} from "@/lib/platform-accounts";
import { resolveTenantInstituteId, loginHostGate } from "@/lib/tenant";
import { mintOperatorEntryGrant, operatorEntryUrl } from "@/lib/operator-view";
import {
  buildParentInviteEmail,
  getInviteById,
  getPendingInvitesByEmail,
  isValidInviteCode,
  isValidInviteEmail,
  sendParentInviteEmail,
} from "@/lib/invite-email";

const SESSION_COOKIE = "kiddy_sess";

type SessionCookie = {
  accountId: string;
  role: string;
  email: string;
  emailConfirmed: boolean;
  // KID-236: carried on the RAW payload of an operator-view token (its signed
  // role stays the platform sentinel; verifyToken returns the payload as
  // stored). Only requireAdmin consults these, and only while the token is
  // unexpired and the request's tenant is the bound institute.
  operatorViewInstituteId?: string;
  exp?: number;
};

async function setSession(email: string) {
  const account = await findAccountByEmail(email);
  if (!account) throw new Error("account not found");
  const confirmed = emailConfirmedFor(account);
  const token = createSessionToken({
    accountId: account.id,
    role: account.role,
    email: account.email,
    emailConfirmed: confirmed,
  });
  // KID-199.3r: no explicit `domain` — the cookie is host-only, so a session
  // issued on sunshine.<apex> is never SENT to mapletree.<apex> by the
  // browser. The app-level host gates (loginHostGate + requireTenantForPage)
  // are the second line of defense for anything that does arrive cross-host.
  // KID-199.3r: no explicit `domain` — the cookie is host-only, so a session
  // issued on sunshine.<apex> is never SENT to mapletree.<apex> by the
  // browser. The app-level host gates (loginHostGate + requireTenantForPage)
  // are the second line of defense for anything that does arrive cross-host.
  // KID-686: the attributes (httpOnly / Secure on HTTPS / SameSite=Lax /
  // 30-day max-age) come from the shared helper in lib/auth so the test
  // suite pins the browser-visible cookie surface exactly once.
  (await cookies()).set(SESSION_COOKIE, token, sessionCookieOptions(30 * 24 * 3600));
  return account;
}

// KID-199.3: a disabled daycare blocks its staff and parents at login with a
// friendly message, in the family `no_access` style. The platform operator
// role is exempt — it is the role that re-enables daycares. Re-enabling the
// institute restores access; nothing is deleted by the gate.
// KID-238: the message names the platform contact inbox so the blocked user
// has a direct channel that works even while the daycare is disabled.
// KID-245: the gate now distinguishes WHY the daycare is blocked — a manual
// disable by the platform team, or a billing block (an invoice past its due
// date and unpaid). The EN/AR wording lives in lib/i18n.ts (tenancyDisabledMessage)
// because this "use server" module may only export async functions — the
// login page renders the identical wording from there for the mid-session
// guard redirect. The language follows the same precedence the root layout
// uses: the kiddy_lang cookie first, then the account's own preference.
/** The locale for a login gate message: the kiddy_lang cookie wins (same
 *  precedence as app/layout.tsx resolveLocale), then the account's own
 *  preference, then English. */
async function gateLocale(accountLanguage: unknown): Promise<string> {
  try {
    const cookie = (await cookies()).get(LANG_COOKIE)?.value;
    if (cookie === "en" || cookie === "ar") return cookie;
  } catch {
    // no request scope (tests) — fall through to the account preference
  }
  return String(accountLanguage ?? "en");
}

// KID-368 (DEF-004): every /login-facing error the action returns is worded
// in the visitor's language — including the plain bad-credentials path,
// where there is no account to read a preference from (cookie or English).
async function gateMessage(key: string, accountLanguage: unknown): Promise<string> {
  const lang = await gateLocale(accountLanguage);
  return tr(getDictionary(localeOf(lang) as Locale), key);
}

// KID-2413 (bug 6): policy refusals need the resolved dictionary, not just a
// key — the message interpolates the closed day / opening time.
async function gatePolicyMessage(accountLanguage: unknown, build: (dict: Dict) => string): Promise<string> {
  const lang = await gateLocale(accountLanguage);
  return build(getDictionary(localeOf(lang) as Locale));
}

// KID-1178/F-06: one place renders the denied-by-throttle banner so every
// action returns the same localized refusal (key: security.rateLimited).
function throttledMessage(): Promise<string> {
  return gateMessage("security.rateLimited", null);
}

// KID-1178/F-06: actions that own a redirect-only form contract on their pages
// (messaging, uploads, invites, contact) cannot surface a returned error
// banner, so their throttle refusal bounces to the localized /rate-limited
// page. redirect() throws NEXT_REDIRECT, so the action's `void` type holds.
function throttledRedirect(): void {
  redirect("/rate-limited");
}

async function tenancyDisabledError(
  accountId: string,
  role: string,
  accountLanguage?: unknown
): Promise<{ error: string } | null> {
  try {
    if (isPlatformOperatorRole(role)) return null;
    const { isTenancyDisabled, isTenancyBillingBlocked } = await import("@/lib/store");
    if (await isTenancyDisabled(accountId)) {
      // KID-245: billing block vs manual disable — an unpaid overdue invoice
      // is the data signature of the billing block.
      const reason: TenancyDisabledReason = (await isTenancyBillingBlocked(accountId))
        ? "billing"
        : "manual";
      const lang = await gateLocale(accountLanguage);
      return { error: tenancyDisabledMessage(reason, lang) };
    }
  } catch (err) {
    // Never lock everyone out because the gate itself failed (e.g. the
    // active column has not been applied yet).
    console.error("KID-199.3 tenancy gate failed open:", err);
  }
  return null;
}

// KID-2413 bug 6: policy refusals render in the account's language.
async function dictForAccount(accountId: string): Promise<Dict> {
  const account = await getAccount(accountId);
  return getDictionary(localeOf(account?.language));
}

export async function loginAction(formData: FormData) {
  const email = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "");

  // KID-1178/F-06: brute-force protection BEFORE any credential work — a
  // per-IP attempt budget over every request, plus a per-account progressive
  // lockout fed only by VERIFIED failures below. The refusal carries the
  // rate-limit message for all auth surfaces (uniform: it never reveals
  // whether the account exists). ip is read once; the GoTrue and app-side
  // verify paths share it.
  const clientIp = clientIpFrom(await headers());
  const authGate = await authAttemptGuard("login", clientIp, email);
  if (!authGate.ok) {
    return { error: await gateMessage("security.rateLimited", null) };
  }

  // Primary path: Supabase Auth (GoTrue) when the project is wired. An
  // unconfirmed email makes GoTrue reject the password (email_not_confirmed),
  // so we fall through to the app-side verify below — that keeps the session
  // usable while we show the "confirm your email" state.
  if (supabaseConfigured()) {
    const { data, error } = await getSupabase().auth.signInWithPassword({ email, password });
    if (!error && data.user) {
      const account = await findAccountByEmail(email);
      if (account) {
        const disabledGate = await tenancyDisabledError(String(account.id), String(account.role), account.language);
        if (disabledGate) return disabledGate;
        // KID-199.3r: a daycare account is only valid on its own subdomain —
        // a Sunshine login on the Maple host is refused, never signed in.
        const hostGate = await loginHostGate(String(account.id), String(account.role), (await headers()).get("host"));
        if (hostGate) return hostGate;
        // KID-2649: same platform allowlist guard as app/platform/layout.tsx.
        // Without it a platform account whose email is not on
        // PLATFORM_ADMIN_EMAIL lands on /platform, is bounced to /login, and
        // the resume path used to bounce it straight back (redirect loop).
        if (isPlatformOperatorRole(account.role) && !isPlatformOperatorEmail(account.email)) {
          return { error: await gateMessage("login.operatorNotAllowed", account.language) };
        }
        if (data.user.email_confirmed_at && !emailConfirmedFor(account)) {
          await setEmailConfirmed(account.id, true);
        }
        await recordAuthSuccess(email);
        await setSession(account.email);
        // KID-2439: a temporary password must be replaced before any app page.
        redirect(mustChangePasswordFor(account) ? "/change-password" : homeForRole(account.role));
      }
    }
  }

  // Fallback: app-side verify (seeded demo accounts, or Supabase users whose
  // password was stored locally too).
  const account = await findAccountByEmail(email);
  if (!account || !verifyPassword(password, account.password_hash)) {
    // KID-1178/F-06: a verified failure feeds the progressive lockout.
    await recordAuthFailure("login", clientIp, email);
    return { error: await gateMessage("auth.invalidEmailPassword", null) };
  }
  // KID-86 item 9: apply any reached last-dates before letting the session in.
  try {
    await runWithdrawalSweep();
  } catch (err) {
    console.error("Login withdrawal sweep failed:", err);
  }
  if (await isAccountAccessWithdrawn(account.id)) {
    return { error: await gateMessage("login.withdrawn", account.language) };
  }
  // KID-199.3: disabled daycare gate (staff + parents; platform operator exempt).
  const disabledGate = await tenancyDisabledError(String(account.id), String(account.role), account.language);
  if (disabledGate) return disabledGate;
  // KID-199.3r: wrong-subdomain login gate — same refusal as the Supabase path.
  const hostGate = await loginHostGate(String(account.id), String(account.role), (await headers()).get("host"));
  if (hostGate) return hostGate;
  // KID-2649: same platform allowlist guard as the Supabase path above.
  if (isPlatformOperatorRole(account.role) && !isPlatformOperatorEmail(account.email)) {
    return { error: await gateMessage("login.operatorNotAllowed", account.language) };
  }
  // KID-112: contacts with relationship "No access" cannot log in
  // (e.g. unpaid fees). The admin re-enables them by changing the role.
  if (account.role === "parent") {
    const { familyAccessForAccount } = await import("@/lib/store");
    const access = await familyAccessForAccount(account.id);
    if (access === "no_access") {
      return { error: await gateMessage("login.noAccess", account.language) };
    }
  }
  await recordAuthSuccess(email);
  await setSession(account.email);
  // KID-2439: a temporary password must be replaced before any app page.
  redirect(
    !emailConfirmedFor(account)
      ? "/welcome"
      : mustChangePasswordFor(account)
        ? "/change-password"
        : homeForRole(account.role)
  );
}

export async function registerAction(formData: FormData) {
  const email = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  const fullName = String(formData.get("fullName") ?? "").trim();
  const inviteCode = String(formData.get("inviteCode") ?? "").trim();

  // KID-1178/F-06: registration (invite activation) mints sessions and asks
  // GoTrue to send a confirmation mail, so the form gets a per-IP budget.
  // Uniform refusal — never names whether the invite code was valid.
  {
    const guard = await throttle("register", RATE_LIMIT_RULES.registerIp, clientIpFrom(await headers()));
    if (!guard.ok) return { error: await throttledMessage() };
  }

  // Parents cannot create accounts on their own — the daycare invites them.
  // A valid, still-pending invite code is required to activate an account.
  if (!inviteCode) {
    return { error: await gateMessage("auth.notInvited", null) };
  }
  // KID-121: the invite lookup touches the database, which can be unreachable
  // (missing/unreachable Postgres, read-only SQLite fallback on serverless).
  // A lookup failure must render a friendly message, never a 500 digest page.
  let invite;
  try {
    invite = await getInviteByCode(inviteCode);
  } catch (err) {
    console.error(
      `KID-121 register: invite lookup failed for code ${inviteCode}:`,
      err instanceof Error ? err.message : err
    );
    return { error: await gateMessage("act.inviteVerifyFailed", null) };
  }
  if (!invite) {
    return { error: await gateMessage("auth.inviteNotFound", null) };
  }
  if (String(invite.status ?? "pending") !== "pending") {
    return { error: await gateMessage("auth.inviteUsed", null) };
  }

  // KID-121: every DB access below can throw when the database is unreachable.
  // Fail with a friendly message (logged) instead of a 500 digest page. The
  // setSession/redirect tail stays outside so NEXT_REDIRECT still propagates.
  // KID-123: `step` names the exact call in the catch log so the next failure
  // is diagnosable to file:line from the runtime logs alone.
  let account: Awaited<ReturnType<typeof createAccount>> | null = null;
  let emailConfirmed = true;
  // KID-126: GoTrue only sends a confirmation email on a FRESH signUp (or an
  // admin invite). On the already-registered branches below no email is sent
  // at all — adopt-signIn and the app-side fallback are silent — so the
  // parent activates and logs in but never receives a confirmation email.
  // Flag those paths so the tail can best-effort resend one confirm email.
  let needsConfirmResend = false;
  let step = "findAccount";
  try {
    // KID-733: an invite that activates into an account must always carry a
    // valid child link in the invite's own center. Legacy childless invites
    // (the "— any —" era) are refused activation — activating one would mint
    // exactly the orphan parent account this issue removes. The daycare sends
    // a fresh, child-attached invite instead.
    const inviteChildId = String((invite as { child_id?: string }).child_id ?? "").trim();
    if (inviteChildId) {
      const linkedChild = await queryGet("SELECT institute_id FROM child WHERE id = ?", inviteChildId);
      if (!linkedChild || String(linkedChild.institute_id ?? "") !== String(invite.institute_id ?? "")) {
        console.warn(`KID-733 register: invite ${inviteCode} points at a child outside its center (or a deleted child); activation refused.`);
        return { error: await gateMessage("act.inviteInvalidChild", null) };
      }
    } else {
      console.warn(`KID-733 register: legacy invite ${inviteCode} has no child link; activation refused.`);
      return { error: await gateMessage("act.inviteNoChild", null) };
    }
    if (await findAccountByEmail(email)) {
      return { error: await gateMessage("auth.emailExists", null) };
    }

    // Create a real GoTrue user for every self-service registration, then record
    // whether the email still needs confirmation. GoTrue on this demo project has
    // email confirmation enabled and rate-limits confirmation sends, so signup
    // often returns over_email_send_rate_limit. That is NOT fatal: the app-side
    // account + session keep the MVP usable, and the /welcome page shows the
    // confirmation state. blindSignup notes whether we still need to confirm.
    let authUserId: string | null = null;
    if (supabaseConfigured()) {
      step = "goTrueSignUp";
      const { data, error } = await getSupabase().auth.signUp({
        email,
        password,
        options: { emailRedirectTo: `${await publicOrigin(await requestOrigin())}/auth/confirm` },
      });
      const isRateLimited = !!(
        error &&
        (error.code === "over_email_send_rate_limit" ||
          String(error.message).toLowerCase().includes("rate limit"))
      );
      if (error) {
        if (isRateLimited) {
          // Rate-limited confirmation send: keep the app session usable anyway.
          // KID-126: GoTrue sent nothing, so flag a best-effort resend below.
          console.warn(`KID-111 register: GoTrue confirm email rate-limited for ${email}; app session continues unconfirmed.`);
          emailConfirmed = false;
          needsConfirmResend = true;
        } else if (isGoTrueAlreadyRegisteredError(error)) {
          // KID-123: the GoTrue user exists but the app account does not
          // (e.g. created by the 11:49 admin invite for KID-P5YM5T, or an
          // earlier attempt that died after signUp). Without this branch the
          // parent can never activate: signUp keeps returning "already
          // registered" while no app account exists to sign in with. The
          // submitted password proves ownership: a successful sign-in adopts
          // the existing GoTrue user and activation continues below.
          step = "goTrueAdoptSignIn";
          const { data: signInData, error: signInError } = await getSupabase().auth.signInWithPassword({
            email,
            password,
          });
          if (signInError || !signInData.user) {
            // KID-123 fallback: the GoTrue user was created without the parent
            // choosing a password (admin invite email). The submitted password
            // cannot prove ownership, so fall back to the invite itself: when
            // the pending invite was issued to exactly this email, the
            // single-use code authorizes the claim. Activation continues with
            // an app-side password (authUserId stays null); GoTrue is untouched
            // until the parent uses password reset, and login falls through to
            // the app-side verify. The invite is consumed below, so this cannot
            // be replayed. On email mismatch, direct to sign-in instead.
            const inviteEmail = String(invite.email ?? "").trim().toLowerCase();
            if (inviteEmail && inviteEmail === email.toLowerCase()) {
              console.warn(`KID-123 register: password sign-in failed for existing GoTrue user ${email}; continuing with app-side account (invite ${inviteCode} authorizes the claim).`);
              authUserId = null;
              // KID-126: no GoTrue call sent mail on this path either.
              needsConfirmResend = true;
            } else {
              console.warn(`KID-123 register: GoTrue user exists for ${email} but password sign-in failed; directing to sign-in.`);
              return { error: await gateMessage("act.emailExistsSignIn", null) };
            }
          } else {
            authUserId = signInData.user.id;
            emailConfirmed = !!(
              signInData.session ||
              signInData.user.email_confirmed_at ||
              (signInData.user as unknown as Record<string, unknown>).confirmed_at
            );
            console.log(`KID-123 register: adopted existing GoTrue user for ${email}; activation continues.`);
            // KID-126: adopt-signIn sends no email; resend one below when the
            // address is still unconfirmed (already-confirmed needs nothing).
            if (!emailConfirmed) needsConfirmResend = true;
          }
        } else if (isGoTrueServerError(error)) {
          // KID-124: the sign-in service itself failed (HTTP 5xx / transport).
          // This is NOT a wrong password and NOT a validation problem — say
          // so explicitly and keep the raw exception in the server log only.
          console.error(`KID-124 register: GoTrue signUp server error for ${email}:`, error.code ?? "", error.message);
          return { error: activationStepError("goTrueSignUp") };
        } else {
          // KID-111: log GoTrue signup failures so missing confirm emails are diagnosable.
          console.error(`KID-111 register: GoTrue signUp failed for ${email}:`, error.code ?? "", error.message);
          return { error: error.message };
        }
      } else {
        authUserId = data.user?.id ?? null;
        // On a confirmation-gated project GoTrue only issues a session (and only
        // sets confirmed_at) once the email is verified. right after signup
        // identities is already non-empty, so it is NOT a confirmation signal.
        emailConfirmed = !!(data.session || data.user?.email_confirmed_at || data.user?.confirmed_at);
      }
    }

    step = "createAccount";
    try {
      account = await createAccount({
        email,
        password,
        fullName,
        role: "parent",
        authUserId,
        emailConfirmed,
      });
    } catch (err) {
      // KID-125: the adopted GoTrue id can violate the
      // account_auth_user_id_fkey (the auth.users row is missing/unreadable
      // on the live project) even though sign-in succeeded. The pending
      // invite already authorized this claim, so retry app-side without the
      // GoTrue link — login falls through to the app-side password verify
      // and the parent is no longer stuck. Any other error (or a second
      // failure) still throws to the ACT-ACCOUNT message below.
      if (authUserId && isForeignKeyViolation(err)) {
        console.warn(
          `KID-125 register: auth_user_id FK violation for ${email}; retrying app-side without GoTrue link.`
        );
        authUserId = null;
        account = await createAccount({
          email,
          password,
          fullName,
          role: "parent",
          authUserId: null,
          emailConfirmed,
        });
      } else {
        throw err;
      }
    }

    // Optional PIN
    const pin = String(formData.get("pin") ?? "").trim();
    if (pin) {
      step = "setPin";
      await setPin(account.id, pin);
    }

    // Link via the invite the daycare issued and consume it. The invite's
    // relationship becomes the family-link access role (KID-112).
    if (invite.child_id) {
      step = "linkFamily";
      const { isContactRelationship } = await import("@/lib/contact-relationship");
      const inviteRole = isContactRelationship((invite as Record<string, unknown>).role)
        ? String((invite as Record<string, unknown>).role)
        : "parent";
      await linkFamily(account.id, String(invite.child_id), inviteRole);
    }
    // KID-142: the same email on other children means siblings — grant access
    // automatically without requiring a separate invite per child.
    step = "linkSiblings";
    const instituteId = String(invite.institute_id ?? "");
    if (instituteId) {
      try {
        await linkSiblingsByParentEmail(account.id, email, instituteId, invite.child_id ? String(invite.child_id) : null);
      } catch (siblingErr) {
        // Sibling auto-link must never break a successful activation; the
        // parent can be linked manually if this ever fails.
        console.error(`KID-142 register: sibling auto-link failed for ${email}:`, siblingErr instanceof Error ? siblingErr.message : siblingErr);
      }
    }
    step = "consumeInvite";
    await queryRun("UPDATE invite SET status = 'accepted' WHERE id = ?", invite.id);
  } catch (err) {
    console.error(
      `KID-121 register: activation failed at step ${step} for ${email}:`,
      err instanceof Error ? err.message : err
    );
    // KID-124: step-coded message so the next human report names the failing
    // call (auth-step codes = sign-in service, data-step codes = our write —
    // neither means "wrong password").
    return { error: activationStepError(step) };
  }
  if (!account) {
    return { error: await gateMessage("act.activateFailed", null) };
  }

  // Best-effort Chatwoot contact so the support team sees this account's
  // name/email/role/daycare/children when the customer reaches out.
  await syncChatwootContactForAccount(String(account.id));

  // KID-126: the already-registered branches above activate without GoTrue
  // ever sending a confirmation email. Best-effort resend one now — failures
  // (rate limit, already confirmed, mailer down) are logged and never break
  // the working activation; the parent can also resend from /welcome later.
  if (needsConfirmResend && supabaseConfigured()) {
    try {
      const { error: resendError } = await getSupabase().auth.resend({ type: "signup", email });
      if (resendError) {
        console.warn(`KID-126 register: post-activation confirm resend failed for ${email}:`, resendError.message);
      } else {
        console.log(`KID-126 register: post-activation confirm email resent to ${email}`);
      }
    } catch (err) {
      console.warn(`KID-126 register: post-activation confirm resend threw for ${email}:`, err instanceof Error ? err.message : err);
    }
  }

  await setSession(account.email);
  redirect(emailConfirmed ? "/child" : "/welcome");
}

export async function resendConfirmationAction() {
  if (!supabaseConfigured()) return { error: await gateMessage("act.confirmNotEnabled", null) };
  const cookie = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = cookie ? (verifyToken(decodeURIComponent(cookie)) as SessionCookie) : null;
  const email = session?.email ?? "";
  if (!email) return { error: await gateMessage("act.confirmNoAccount", null) };
  // KID-1178/F-06: each resend is one more confirm mail through GoTrue.
  if (!(await throttle("confirmResend", RATE_LIMIT_RULES.confirmResendAccount, email)).ok) {
    return { error: await throttledMessage() };
  }
  const { error } = await getSupabase().auth.resend({ type: "signup", email });
  if (error) {
    // KID-111: log resend failures instead of failing silently.
    console.error(`KID-111 resendConfirmation: GoTrue resend failed for ${email}:`, error.message);
    return { error: error.message };
  }
  console.log(`KID-111 resendConfirmation: GoTrue confirm email resent to ${email}`);
  return { ok: true };
}

// Called by /auth/confirm after Supabase verifies the email token. Marks the
// local account mirror as confirmed so password sign-in and the UI banner agree.
//
// KID-1175/F-07: the action used to take the email alone — any caller could
// flip `email_confirmed` for any account by just naming its address. Now a
// Supabase GoTrue access token that verifies NOW (auth.getUser) and belongs
// to exactly the submitted email is required before any state change; the
// /auth/confirm page supplies the token from the session its confirmation
// link created. Unverified calls are uniform no-ops — the same `{ ok: true }`
// for every bad shape, so the response never distinguishes accounts (no
// enumeration) and never leaves the flag half-set. Same pattern as
// syncAppPasswordAfterResetAction (KID-495).
export async function confirmEmailAction(email: string, accessToken: string) {
  const cleanEmail = String(email ?? "").trim().toLowerCase();
  const token = String(accessToken ?? "").trim();
  if (!cleanEmail || !token || !supabaseConfigured()) return { ok: true };
  const { data, error } = await getSupabase().auth.getUser(token);
  if (error || !data.user || String(data.user.email ?? "").toLowerCase() !== cleanEmail) {
    console.error(
      "KID-1175/F-07 confirm-email: confirmation token did not verify against GoTrue for the submitted email; " +
      "the local email_confirmed flag was left unchanged."
    );
    return { ok: true };
  }
  const account = await findAccountByEmail(cleanEmail);
  if (account && !emailConfirmedFor(account)) {
    await setEmailConfirmed(account.id, true);
  }
  return { ok: true };
}

// Forgot password: Supabase Auth sends the recovery email, and the /reset-password
// page completes the flow. Best-effort — the project may have no SMTP wired yet,
// in which case the UI tells the user to ask their daycare for a new invite.
export async function requestPasswordResetAction(formData: FormData) {
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  if (!email) return { error: await gateMessage("act.enterEmail", null) };
  // KID-1178/F-06: password reset triggers the recovery mail, so both the
  // caller IP and the target address carry budgets. The refusal is the same
  // rate-limit message for both scopes (never confirms an email exists).
  {
    const guard = await throttle("passwordReset", RATE_LIMIT_RULES.passwordResetIp, clientIpFrom(await headers()));
    if (!guard.ok) return { error: await throttledMessage() };
  }
  {
    const guard = await throttle("passwordResetEmail", RATE_LIMIT_RULES.passwordResetEmail, email);
    if (!guard.ok) return { error: await throttledMessage() };
  }
  if (!supabaseConfigured()) {
    return {
      error:
        "Password reset email isn't configured yet. Ask your daycare admin to give you a new invite code.",
    };
  }
  const { error } = await getSupabase().auth.resetPasswordForEmail(email, {
    redirectTo: `${await resetRedirectOrigin(await requestOrigin())}/reset-password`,
  });
  if (error) {
    // KID-111: log reset-mail failures (e.g. non-routable demo addresses).
    console.error(`KID-111 passwordReset: reset email failed for ${email}:`, error.message);
    // Supabase rejects non-routable addresses (e.g. the seeded *.test demo
    // accounts) with a generic error. Point the user at the interim path.
    return {
      error: await gateMessage("act.resetLinkFailed", null),
    };
  }
  console.log(`KID-111 passwordReset: reset email sent to ${email}`);
  return { ok: true };
}

export async function logoutAction() {
  // KID-686: logout invalidates the browser copy (Max-Age=0). The token is
  // stateless (signed, self-expiring), so there is no server-side table to
  // purge; the client-side clear mirrors the /api/logout route.
  (await cookies()).set(SESSION_COOKIE, "", sessionCookieOptions(0));
  redirect("/");
}

export async function linkInviteAction(formData: FormData) {
  const code = String(formData.get("inviteCode") ?? "").trim();
  const email = String(formData.get("email") ?? "").trim();
  const account = await findAccountByEmail(email);
  if (!account) return { error: await gateMessage("act.accountNotFound", null) };
  const invite = await getInviteByCode(code);
  if (!invite) return { error: await gateMessage("act.inviteCodeNotFound", account.language) };
  if (invite.child_id) {
    const { isContactRelationship } = await import("@/lib/contact-relationship");
    const inviteRole = isContactRelationship((invite as Record<string, unknown>).role)
      ? String((invite as Record<string, unknown>).role)
      : "parent";
    await linkFamily(account.id, String(invite.child_id), inviteRole);
    await queryRun("UPDATE invite SET status = 'accepted' WHERE id = ?", invite.id);
    await syncChatwootContactForAccount(String(account.id));
    return { ok: true };
  }
  return { error: await gateMessage("act.inviteNoLinkedChild", account.language) };
}

// ---- Daily-loop actions (check-in/out, reports, newsfeed, messaging, consents, incidents) ----

async function authAccount(opts: { allowReadOnly?: boolean } = {}): Promise<SessionCookie> {
  const cookie = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!cookie) throw new Error("not signed in");
  const session = verifyToken(decodeURIComponent(cookie)) as SessionCookie | null;
  if (!session?.accountId) throw new Error("not signed in");
  // KID-2435 v3: a failed payment (past the grace window) or an ended paid
  // month makes the account READ-ONLY. The same gate covers every server
  // action because each one authenticates through this helper. Self-service
  // actions (language, password, payment proof, name lookup) opt out; the
  // platform operator is always exempt — it manages billing.
  if (!opts.allowReadOnly && !isPlatformOperatorRole(session.role)) {
    let readOnly = false;
    try {
      const { isAccountReadOnly } = await import("@/lib/billing");
      readOnly = await isAccountReadOnly(session.accountId);
    } catch (err) {
      // Fail open exactly like the tenancy gate: a broken read must not lock
      // every write out.
      console.error("KID-2435 read-only gate failed open:", err);
    }
    if (readOnly) redirect(session.role === "parent" ? "/child" : "/portal/dashboard");
  }
  return session;
}

// KID-2481: only roles that may edit a child profile may change or remove its
// photo. Parent-role accounts read the child surface but never edit it.
// KID-2566: `carer` merged into `staff` — one account role for classroom staff.
function canEditChildren(role: string): boolean {
  return isAdminRole(role) || role === "staff";
}

async function requireAdmin(pageKey?: string): Promise<SessionCookie> {
  const me = await authAccount();
  if (!isAdminRole(me.role)) {
    // KID-2571: an optional page key lets a custom role through when its
    // granted set covers that page — a granted page must be usable, not just
    // visible. Without a key the gate stays exactly as strict as before, so
    // built-in admin/staff behavior is untouched either way.
    const customOk = pageKey ? await customPageGranted(me.accountId, pageKey) : false;
    // KID-236: an operator-view session (signed role stays the platform
    // sentinel) administers ONLY its bound institute, and only while the
    // 60-minute token is unexpired. The request-tenant comparison is what a
    // view cookie replayed on ANOTHER daycare's host fails: there the
    // resolver (lib/tenant.ts) refuses the marker and resolves no tenant.
    // A real admin role passes unchanged — nothing here touches daycare
    // sessions.
    const viewCoversRequest =
      me.role === PLATFORM_OPERATOR_ROLE &&
      !!me.operatorViewInstituteId &&
      typeof me.exp === "number" &&
      me.exp > Date.now() &&
      (await resolveTenantInstituteId()) === me.operatorViewInstituteId;
    if (!customOk && !viewCoversRequest) redirect("/portal/dashboard");
  }
  return me;
}

// KID-199.4r: the /platform surface is the platform operator's only area.
// The guard mirrors the page guard (requireSession + operator checks) — the
// page block alone is not enough because actions can be POSTed directly. Two
// checks: the internal sentinel session (identifies the bootstrapped operator
// account — never a daycare role) AND the env allowlist (so removing an email
// from PLATFORM_ADMIN_EMAIL cuts access even for an existing session). A
// non-operator POST gets the same treatment an anonymous one would: back to
// /login. A wrong-tenancy POST never happens: the operator resolves no tenant.
async function requirePlatformOperator(): Promise<SessionCookie> {
  let me: SessionCookie;
  try {
    me = await authAccount();
  } catch (err) {
    // KID-236: an anonymous POST gets the same treatment as a non-operator —
    // back to /login, which is what this guard's own comment always promised.
    // (It used to surface as a thrown "not signed in" digest instead.)
    if (err instanceof Error && err.message === "not signed in") redirect("/login");
    throw err;
  }
  if (!isPlatformOperator(me.role, me.email)) {
    redirect("/login");
  }
  return me;
}

// KID-2442: the platform operator's one-click password reset. The page has
// already performed the lookup + confirmation; this action re-checks the
// operator, requires the explicit-confirm marker, re-reads the account (never
// trusts the hidden id alone), synchronises GoTrue before touching the app
// hash, then writes the default password + forced-change flag and the audit
// row in one helper call. An unknown account redirects to the same friendly
// "no account" state as a failed lookup, with no partial change.
export async function resetAccountPasswordAction(formData: FormData) {
  const operator = await requirePlatformOperator();
  const accountId = String(formData.get("accountId") ?? "").trim();
  const confirmed = String(formData.get("confirm") ?? "") === "1";
  if (!confirmed) redirect("/platform/password-reset?error=confirm");
  if (!accountId) redirect("/platform/password-reset?error=unknown");

  const account = await getAccount(accountId);
  if (!account) redirect("/platform/password-reset?error=unknown");

  // GoTrue is the preferred login path, so a stale GoTrue password would keep
  // the old credential valid. If the linked identity cannot be updated, refuse
  // before the app-side write (no half-reset).
  const gotrue = await syncGoTruePassword(account, DEFAULT_ACCOUNT_PASSWORD);
  if (!gotrue.ok) redirect("/platform/password-reset?error=failed");

  const reset = await resetAccountPasswordToDefault(accountId, operator.accountId);
  if (!reset) redirect("/platform/password-reset?error=unknown");

  revalidatePath("/platform");
  redirect(`/platform/password-reset?reset=1&email=${encodeURIComponent(reset.email)}`);
}

// KID-2478: the superadmin Excel bulk upload. Lives on the per-daycare
// Settings surface; the guard is the same double check every /platform action
// uses (internal sentinel session AND the env allowlist), so a daycare
// admin/staff/parent POST is redirected to /login before a byte is parsed.
// The file is validated before processing: .xlsx only, non-empty, under 5 MB,
// at most 500 data rows. Each row commits on its own (lib/bulk-upload.ts); a
// malformed row is reported with its row number and writes nothing.
export async function bulkUploadAction(formData: FormData) {
  const operator = await requirePlatformOperator();
  await ensureSchema();
  const instituteId = String(formData.get("instituteId") ?? "").trim();
  const kindRaw = String(formData.get("kind") ?? "");
  const kind = kindRaw === "children" || kindRaw === "staff" ? kindRaw : null;
  if (!instituteId) redirect("/platform?error=missing-id");
  // KID-2477: bulk upload is its own tab under the per-daycare Settings
  // section, so the result banner/report comes back to that tab.
  const back = `/platform/daycares/${encodeURIComponent(instituteId)}/settings/bulk-upload`;
  if (!kind) redirect(`${back}?error=kind`);

  // Re-read the daycare from the database; the hidden id is not trusted.
  const institute = await getInstitute(instituteId);
  if (!institute) redirect("/platform?error=missing-id");

  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) redirect(`${back}?error=file`);
  if (!/\.xlsx$/i.test(file.name)) redirect(`${back}?error=type`);

  const { BulkUploadError, MAX_BULK_FILE_BYTES, processBulkUpload } = await import("@/lib/bulk-upload");
  if (file.size > MAX_BULK_FILE_BYTES) redirect(`${back}?error=size`);

  const buffer = Buffer.from(await file.arrayBuffer());
  let report;
  try {
    report = await processBulkUpload({
      instituteId,
      kind,
      fileName: file.name,
      buffer,
      actorAccountId: operator.accountId,
    });
  } catch (error) {
    if (error instanceof BulkUploadError) {
      redirect(`${back}?error=${encodeURIComponent(error.code)}`);
    }
    console.error(
      `[KID-2478] bulk upload failed for ${instituteId} (${kind}):`,
      error instanceof Error ? error.message : error
    );
    redirect(`${back}?error=unknown`);
  }

  revalidatePath(back);
  redirect(`${back}?report=${encodeURIComponent(report.id)}`);
}

/** Validate the /platform hex color fields without trusting the form: accept
 *  `#RRGGBB` only, everything else falls back to the theme default. */
function platformColor(value: FormDataEntryValue | null, fallback: string): string {
  const v = String(value ?? "").trim();
  return /^#[0-9a-fA-F]{6}$/.test(v) ? v : fallback;
}

// KID-199.4r: shared uploader for daycare branding images (logo). Same path
// the /portal/settings branding upload uses, so the new daycare's logo lands
// on the same Supabase bucket and the URL flows into institute.logo_url
// (lib/theme.ts branding picks it up). Returns null when storage is not
// configured (local dev without Supabase) — branding then just stays color-only.
async function uploadBrandingFile(
  file: File,
  instituteId: string,
  kind: string
): Promise<string | null> {
  const ext = file.name.split(".").pop() || "png";
  const filename = `branding/${instituteId}/${kind}-${Date.now()}.${ext}`;
  // KID-1177: branding is a genuinely PUBLIC asset (marketing pages render it
  // for anonymous visitors), so it never uses a signed URL. KID-2453: when R2
  // has a public host configured the asset moves there; otherwise it stays in
  // the Supabase public bucket.
  if (!storageAdminConfigured()) return null;
  return uploadPublicObject(filename, file, file.type);
}

// KID-199.4: enable/disable a daycare account. The active flag already gates
// login and entry (KID-199.3); this only flips it and refreshes the page so the
// toggle reflects the stored state.
export async function setDaycareActiveAction(formData: FormData) {
  const operator = await requirePlatformOperator();
  const instituteId = String(formData.get("instituteId") ?? "");
  if (!instituteId) redirect("/platform?error=missing-id");
  const active = String(formData.get("active") ?? "") === "1";
  await setInstituteActive(instituteId, active);
  // KID-477: enabling/disabling access is a settings change — attributed.
  await recordAuditEvent({
    instituteId,
    actorAccountId: operator.accountId,
    action: "update",
    entityType: "institute_settings",
    entityId: instituteId,
    summary: active ? "Re-enabled the daycare" : "Disabled the daycare",
  });
  revalidatePath("/platform");
  redirect("/platform");
}

// KID-236: "Enter as admin" — the /platform row action behind the board's
// one-click operator access. It does NOT create or mutate any account, staff
// row, role or password: it mints a SINGLE-USE signed grant bound to (this
// operator, this daycare, a random nonce, exp <= 60s) and 302s the browser to
// the daycare's own subdomain, where app/operator-entry/route.ts verifies the
// grant ON THAT HOST and starts the 60-minute operator-view session. A
// disabled daycare refuses here with the friendly message; consumption
// re-checks everything again (defense in depth). Only requirePlatformOperator
// can reach this code — a staff/parent/guest POST is redirected to /login
// before any grant exists.
export async function enterDaycareAsAdminAction(formData: FormData) {
  const me = await requirePlatformOperator();
  const instituteId = String(formData.get("instituteId") ?? "");
  if (!instituteId) redirect("/platform?error=missing-id");
  const inst = await queryGet("SELECT id, active, subdomain FROM institute WHERE id = ?", instituteId);
  if (!inst) redirect("/platform?error=missing-id");
  if (Number(inst.active ?? 1) !== 1) redirect("/platform?error=enter-disabled");
  const grant = mintOperatorEntryGrant(
    { accountId: me.accountId, email: me.email },
    instituteId
  );
  // Production serves https (Vercel sets x-forwarded-proto); local http dev
  // follows its own scheme so the entry hop does not dead-end on TLS.
  const proto = ((await headers()).get("x-forwarded-proto") ?? "https").split(",")[0]!.trim() || "https";
  const target = operatorEntryUrl(String(inst.subdomain ?? ""), grant, proto);
  if (!target) redirect("/platform?error=enter-no-address");
  redirect(target);
}

// KID-199.3r: edit a daycare's wildcard subdomain from /platform. The same
// normalization + uniqueness rule as create (store-backed by the 0024 unique
// index); failures land back on the edited row with a friendly message.
// KID-227: the redirect carries `edit` (which row failed) and `prefix` (what
// was typed), so the page shows the error at that row and keeps the typed
// value in the input — the operator no longer has to retype or hunt for what
// went wrong.
export async function updateDaycareSubdomainAction(formData: FormData) {
  await requirePlatformOperator();
  const instituteId = String(formData.get("instituteId") ?? "");
  if (!instituteId) redirect("/platform?error=missing-id");
  const typed = String(formData.get("subdomain") ?? "");
  const { setInstituteSubdomain } = await import("@/lib/store");
  const { subdomainEditErrorPath } = await import("@/lib/subdomain");
  try {
    await setInstituteSubdomain(instituteId, typed);
  } catch (err) {
    const reason = String((err as Error)?.message ?? "");
    if (reason === "subdomain-taken") redirect(subdomainEditErrorPath(instituteId, typed, "subdomain-taken"));
    if (reason === "subdomain-invalid") redirect(subdomainEditErrorPath(instituteId, typed, "subdomain-invalid"));
    console.error("KID-199.3r updateDaycareSubdomainAction failed:", err);
    redirect(subdomainEditErrorPath(instituteId, typed, "unknown"));
  }
  revalidatePath("/platform");
  redirect("/platform");
}

// KID-2486: renaming a center is a platform-operator action. The center's own
// settings render the name read-only and saveCenterDetailsAction never writes
// it, so this is the only path that changes institute.name. Every branding
// surface (login page, brand-banner alt text, /api/branding) already reads that
// column through lib/theme.ts, so one write updates them all. The short-lived
// branding cache is purged and the layout revalidated so the new name renders
// on the next navigation instead of after the TTL window.
export async function updateDaycareNameAction(formData: FormData) {
  const operator = await requirePlatformOperator();
  const instituteId = String(formData.get("instituteId") ?? "");
  if (!instituteId) redirect("/platform?error=missing-id");
  const name = String(formData.get("name") ?? "").trim();
  if (!name || name.length > 120) {
    redirect(`/platform?error=center-name-invalid&edit=${encodeURIComponent(instituteId)}`);
  }
  const inst = await queryGet("SELECT id, name FROM institute WHERE id = ?", instituteId);
  if (!inst) redirect("/platform?error=missing-id");
  if (String(inst.name ?? "") === name) redirect("/platform");
  await updateInstitute(instituteId, { name });
  // KID-477: center renames are attributed settings changes.
  await recordAuditEvent({
    instituteId,
    actorAccountId: operator.accountId,
    action: "update",
    entityType: "institute_settings",
    entityId: instituteId,
    summary: "Renamed the center",
    metadata: { from: String(inst.name ?? ""), to: name },
  });
  const { clearBrandingCache } = await import("@/lib/theme");
  clearBrandingCache();
  revalidatePath("/", "layout");
  redirect("/platform");
}

// KID-199.4: create a new daycare plus its first owner login, so the board can
// add tenants like "Sunshine Daycare" without a code deploy. Every failure
// lands back on /platform with a query-tagged friendly message.
// KID-199.4r: the form also carries the board-required extras — number of
// branches (one branch row per branch, "Main" first), optional logo upload
// (stored the same way as the settings branding upload and persisted to
// institute.logo_url), and a theme preset mapped onto the existing branding
// tokens. Custom-color fields still win when the theme is "custom".
export async function createDaycareAction(formData: FormData) {
  await requirePlatformOperator();
  const name = String(formData.get("name") ?? "").trim();
  const ownerEmail = String(formData.get("ownerEmail") ?? "").trim();
  const ownerPassword = String(formData.get("ownerPassword") ?? "");
  if (!name) redirect("/platform?error=name");
  if (!ownerEmail || !isValidInviteEmail(ownerEmail)) redirect("/platform?error=owner-email");
  if (ownerPassword.length < 8) redirect("/platform?error=password");

  // Branches: 1..20, "Main" first — the raw form value is never trusted.
  const branchesRaw = Number(String(formData.get("branches") ?? "").trim());
  const branches = Number.isFinite(branchesRaw)
    ? Math.min(Math.max(Math.round(branchesRaw), 1), 20)
    : 1;

  // Theme: preset name from the picker (ocean/sunset/forest/midnight), or
  // "custom" to fall back to the typed color fields.
  const themeRaw = String(formData.get("theme") ?? "").trim();
  const custom = themeRaw === "custom";
  const tokens = defaultThemeTokens(themeRaw);
  const primaryColor = custom
    ? platformColor(formData.get("primaryColor"), tokens.primaryColor)
    : tokens.primaryColor;
  const accentColor = custom
    ? platformColor(formData.get("accentColor"), tokens.accentColor)
    : tokens.accentColor;
  const font = custom
    ? String(formData.get("font") ?? "").trim() || tokens.font
    : tokens.font;

  try {
    const res = await createDaycare({
      name,
      primaryColor,
      accentColor,
      font,
      branches,
      // KID-199.3r: optional explicit subdomain (sunshine.<apex> → "sunshine").
      // Blank derives a slug from the name; normalization + uniqueness live in
      // the store, backed by the 0024 unique index.
      subdomain: String(formData.get("subdomain") ?? "").trim(),
      // KID-244: the plan + rate options picked (and prefilled/editable) on
      // the create form; stored defaults apply for any field left blank.
      billing: billingFormNumbers(formData),
      ownerEmail,
      ownerPassword,
      ownerFullName: String(formData.get("ownerFullName") ?? "").trim(),
    });
    // Logo upload — same storage path as the settings branding upload. Run
    // after the institute row exists so the storage key carries its id; the
    // URL is persisted to logo_url so the branding reads it from row data.
    const logoFile = formData.get("logo");
    if (logoFile instanceof File && logoFile.size > 0) {
      // KID-2450: client compresses the logo; reject a bypassing old client
      // without failing the daycare creation itself (log it, never silent).
      const logo = validateBrandingFile(logoFile);
      if (!logo.ok) {
        console.error("KID-2450 create-daycare logo refused:", logo.code);
      } else {
        const logoUrl = await uploadBrandingFile(logoFile, res.instituteId, "logo");
        if (logoUrl) {
          const { updateInstitute, addMedia } = await import("@/lib/store");
          await updateInstitute(res.instituteId, { logo_url: logoUrl });
          await addMedia({
            instituteId: res.instituteId,
            url: logoUrl,
            kind: "logo",
            caption: "Daycare logo",
            accountId: res.ownerAccountId,
          });
        }
      }
    }
    // KID-746: auto-generate the AR + EN contract drafts on successful
    // creation (from the approved template pack — never invented legal text),
    // store them through the existing contracts/ storage path, and notify
    // the platform operator(s) only. Idempotent and failure-contained inside
    // generateDaycareContractDrafts: a generation failure is logged and never
    // blocks the created daycare or its owner login. Nothing is ever sent to
    // the daycare owner — the CEO sends the drafts and uploads the signed copy.
    try {
      const { generateDaycareContractDrafts } = await import("@/lib/contract");
      await generateDaycareContractDrafts({
        instituteId: res.instituteId,
        ownerAccountId: res.ownerAccountId,
      });
    } catch (err) {
      console.error("KID-746 contract draft generation failed:", err);
    }
  } catch (err) {
    const reason = String((err as Error)?.message ?? "");
    if (reason === "owner-email-in-use") {
      redirect("/platform?error=owner-email-in-use");
    }
    // KID-244: the billing fields validate at the store too — surface the
    // named reason instead of a generic digest.
    if (reason.startsWith("billing-")) {
      redirect(`/platform?error=${reason}`);
    }
    console.error("KID-199.4 createDaycareAction failed:", err);
    redirect("/platform?error=unknown");
  }
  revalidatePath("/platform");
  redirect("/platform?created=1");
}

// KID-244: the billing settings a NEW daycare starts with. Parsed at the
// form boundary here, validated (and defaulted) again by the store, so a
// malformed POST can never write a raw un-validated money value. KID-2435 v3
// removed the annual product: only demo and monthly are accepted. The legacy
// rate fields stay for historic contract data; the invoice engine prices from
// pricing_band.
function billingFormNumbers(formData: FormData): {
  plan: "demo" | "monthly";
  bandKey?: string;
  monthlyRateEgp?: number;
  perChildRateEgp?: number;
  freeChildThreshold?: number;
} {
  const planRaw = String(formData.get("billingPlan") ?? "demo").trim();
  const plan = (["demo", "monthly"] as const).includes(planRaw as "demo" | "monthly")
    ? (planRaw as "demo" | "monthly")
    : "demo";
  const num = (key: string, fallback: number): number => {
    const n = Number(String(formData.get(key) ?? "").trim());
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  };
  return {
    plan,
    // KID-2435: the band chosen with the monthly plan. "" keeps automatic
    // cycle-peak selection; the store rejects an unknown key.
    bandKey: String(formData.get("billingBand") ?? "").trim(),
    monthlyRateEgp: num("billingMonthlyRate", 500),
    perChildRateEgp: num("billingPerChildRate", 50),
    freeChildThreshold: num("billingFreeThreshold", 10),
  };
}

// KID-244: the /platform/daycares/[id]/billing save action. Same guard as
// every platform action; every failure lands back on the billing form with a
// friendly message, a success back with ?saved=1.
export async function updateDaycareBillingAction(formData: FormData) {
  const operator = await requirePlatformOperator();
  const instituteId = String(formData.get("instituteId") ?? "");
  if (!instituteId) redirect("/platform?error=missing-id");
  const inst = await queryGet("SELECT id FROM institute WHERE id = ?", instituteId);
  if (!inst) redirect("/platform?error=missing-id");
  const back = `/platform/daycares/${instituteId}/settings/billing`;
  const planRaw = String(formData.get("plan") ?? "").trim();
  const plan = planRaw === "monthly" || planRaw === "demo" ? planRaw : "";
  if (!plan) redirect(`${back}?error=billing-plan-invalid`);
  const number = (key: string): number => Number(String(formData.get(key) ?? "").trim());
  const firstCycleStart = String(formData.get("firstCycleStart") ?? "").trim();
  const { updateDaycareBilling } = await import("@/lib/billing");
  try {
    await updateDaycareBilling(instituteId, {
      plan,
      monthlyRateEgp: number("monthlyRateEgp"),
      perChildRateEgp: number("perChildRateEgp"),
      freeChildThreshold: number("freeChildThreshold"),
      firstCycleStart: /^\d{4}-\d{2}-\d{2}$/.test(firstCycleStart) ? firstCycleStart : undefined,
      foundingClient: String(formData.get("foundingClient") ?? "") === "1",
      foundingStartedAt: String(formData.get("foundingStartedAt") ?? "").trim(),
      pilotEndDate: String(formData.get("pilotEndDate") ?? "").trim(),
      // KID-2435 v3: the last day of the paid month; empty clears it.
      cancelAt: String(formData.get("cancelAt") ?? "").trim(),
      // KID-2435: "" is automatic band selection; the store validates a key.
      bandKey: String(formData.get("bandKey") ?? "").trim(),
    });
  } catch (err) {
    const reason = String((err as Error)?.message ?? "");
    const known = [
      "billing-plan-invalid",
      "billing-band-invalid",
      "billing-monthly_rate_egp-invalid",
      "billing-per_child_rate_egp-invalid",
      "billing-free_child_threshold-invalid",
      "billing-cycle-invalid",
      "billing-founding_started_at-invalid",
      "billing-pilot_end_date-invalid",
      "billing-cancel_at-invalid",
      "founding-cap-reached",
    ];
    console.error("KID-244 updateDaycareBillingAction failed:", err);
    redirect(`${back}?error=${known.includes(reason) ? reason : "unknown"}`);
  }
  // KID-477: platform billing-setting changes are attributed per operator.
  await recordAuditEvent({
    instituteId,
    actorAccountId: operator.accountId,
    action: "update",
    entityType: "billing_settings",
    entityId: instituteId,
    summary: `Updated billing settings (${plan})`,
    metadata: { plan },
  });
  revalidatePath("/platform");
  redirect(`${back}?saved=1`);
}

// KID-2435 v3: the per-branch billing save action. Same guard and error
// channel as the group action; the branch must belong to the daycare in the
// form so one daycare's operator surface can never write another's row.
export async function updateBranchBillingAction(formData: FormData) {
  const operator = await requirePlatformOperator();
  const instituteId = String(formData.get("instituteId") ?? "");
  const branchId = String(formData.get("branchId") ?? "");
  if (!instituteId) redirect("/platform?error=missing-id");
  const branch = await queryGet(
    "SELECT id FROM branch WHERE id = ? AND institute_id = ?",
    branchId,
    instituteId
  );
  if (!branch) redirect(`/platform/daycares/${instituteId}/settings/billing?error=unknown`);
  const back = `/platform/daycares/${instituteId}/settings/billing`;
  const planRaw = String(formData.get("plan") ?? "").trim();
  const plan = planRaw === "monthly" || planRaw === "demo" ? planRaw : "";
  if (!plan) redirect(`${back}?error=billing-plan-invalid`);
  const number = (key: string): number => Number(String(formData.get(key) ?? "").trim());
  const firstCycleStart = String(formData.get("firstCycleStart") ?? "").trim();
  const { updateBranchBilling } = await import("@/lib/billing");
  try {
    await updateBranchBilling(branchId, {
      plan,
      monthlyRateEgp: number("monthlyRateEgp"),
      perChildRateEgp: number("perChildRateEgp"),
      freeChildThreshold: number("freeChildThreshold"),
      firstCycleStart: /^\d{4}-\d{2}-\d{2}$/.test(firstCycleStart) ? firstCycleStart : undefined,
      foundingClient: String(formData.get("foundingClient") ?? "") === "1",
      foundingStartedAt: String(formData.get("foundingStartedAt") ?? "").trim(),
      pilotEndDate: String(formData.get("pilotEndDate") ?? "").trim(),
      cancelAt: String(formData.get("cancelAt") ?? "").trim(),
      // KID-2435: "" is automatic band selection; the store validates a key.
      bandKey: String(formData.get("bandKey") ?? "").trim(),
    });
  } catch (err) {
    const reason = String((err as Error)?.message ?? "");
    const known = [
      "billing-plan-invalid",
      "billing-band-invalid",
      "billing-monthly_rate_egp-invalid",
      "billing-per_child_rate_egp-invalid",
      "billing-free_child_threshold-invalid",
      "billing-cycle-invalid",
      "billing-founding_started_at-invalid",
      "billing-pilot_end_date-invalid",
      "billing-cancel_at-invalid",
      "founding-cap-reached",
    ];
    console.error("KID-2435 updateBranchBillingAction failed:", err);
    redirect(`${back}?error=${known.includes(reason) ? reason : "unknown"}`);
  }
  await recordAuditEvent({
    instituteId,
    actorAccountId: operator.accountId,
    action: "update",
    entityType: "billing_settings",
    entityId: branchId,
    summary: `Updated branch billing settings (${plan})`,
    metadata: { plan, branchId },
  });
  revalidatePath("/platform");
  redirect(`${back}?saved=1`);
}

/** KID-2435 v3: the daycare owner cancels the subscription. Cancellation
 *  takes effect at the end of the paid month — the current calendar month —
 *  and no later cycle is billed. Data is never deleted. `intent=resume`
 *  clears a pending cancellation before that date. */
export async function cancelDaycareSubscriptionAction(formData: FormData) {
  const me = await authAccount({ allowReadOnly: true });
  if (!isOwnerRole(me.role)) redirect("/portal/dashboard");
  const instituteId = await resolveTenantInstituteId();
  if (!instituteId) redirect("/portal/account-billing");
  const { getDaycareBilling, updateDaycareBilling, cycleEndDate } = await import("@/lib/billing");
  const billing = await getDaycareBilling(String(instituteId));
  if (billing.plan === "demo") redirect("/portal/account-billing?cancel=demo");
  const resume = String(formData.get("intent") ?? "") === "resume";
  const cancelAt = resume
    ? ""
    : billing.cancelAt || cycleEndDate(new Date().toISOString().slice(0, 7));
  try {
    await updateDaycareBilling(String(instituteId), { cancelAt });
  } catch (err) {
    console.error("KID-2435 cancellation update failed:", err);
    redirect("/portal/account-billing?cancel=error");
  }
  await recordAuditEvent({
    instituteId: String(instituteId),
    actorAccountId: me.accountId,
    action: "update",
    entityType: "billing_settings",
    entityId: String(instituteId),
    summary: resume ? "Cancelled the pending cancellation" : `Cancelled at ${cancelAt}`,
    metadata: { cancelAt: cancelAt || null },
  });
  revalidatePath("/portal/account-billing");
  redirect(`/portal/account-billing?cancel=${resume ? "resumed" : "1"}`);
}

function pricingFormNumber(formData: FormData, key: string): number | undefined {
  const raw = String(formData.get(key) ?? "").trim();
  if (raw === "") return undefined;
  return Number(raw);
}

export async function updatePricingBandAction(formData: FormData) {
  const operator = await requirePlatformOperator();
  const key = String(formData.get("key") ?? "").trim();
  if (!key) redirect("/platform/pricing?error=pricing-band-unknown");
  const back = "/platform/pricing";
  const { updatePricingBand } = await import("@/lib/pricing");
  try {
    await updatePricingBand(key, {
      name: String(formData.get("name") ?? ""),
      minChildren: pricingFormNumber(formData, "minChildren"),
      maxChildren:
        formData.get("maxChildren") === null ||
        String(formData.get("maxChildren") ?? "").trim() === ""
          ? null
          : pricingFormNumber(formData, "maxChildren"),
      monthlyEgp: pricingFormNumber(formData, "monthlyEgp"),
      perChildOverageEgp: pricingFormNumber(formData, "perChildOverageEgp"),
      foundingMonthlyEgp:
        formData.get("foundingMonthlyEgp") === null ||
        String(formData.get("foundingMonthlyEgp") ?? "").trim() === ""
          ? null
          : pricingFormNumber(formData, "foundingMonthlyEgp"),
      // KID-2435: bus tracking is always included; the tick is gone.
      busTrackingIncluded: true,
    });
  } catch (err) {
    const reason = String((err as Error)?.message ?? "");
    const known = [
      "pricing-band-unknown",
      "pricing-band-invalid",
      "pricing-band-ladder",
    ];
    console.error("KID-2434 updatePricingBandAction failed:", err);
    redirect(`${back}?error=${known.includes(reason) ? reason : "unknown"}`);
  }
  await recordAuditEvent({
    actorAccountId: operator.accountId,
    action: "update",
    entityType: "pricing_band",
    entityId: key,
    summary: `Updated pricing band (${key})`,
    metadata: { key },
  });
  revalidatePath("/platform/pricing");
  revalidatePath("/platform");
  redirect(`${back}?saved=band`);
}

export async function updatePricingSettingsAction(formData: FormData) {
  const operator = await requirePlatformOperator();
  const back = "/platform/pricing";
  const number = (key: string): number | undefined => pricingFormNumber(formData, key);
  const checked = (key: string): boolean => String(formData.get(key) ?? "") === "1";
  const { updatePricingSettings } = await import("@/lib/pricing");
  try {
    await updatePricingSettings({
      demoTrialDays: number("demoTrialDays"),
      demoRoomLimit: number("demoRoomLimit"),
      demoChildLimit: number("demoChildLimit"),
      // KID-2435: branded app stays always-on for demo.
      // KID-2552: bus tracking is excluded from Demo by default and the
      // operator can re-enable it here — the gate reads this setting.
      demoBrandedApp: true,
      demoBusTracking: checked("demoBusTracking"),
      foundingEnabled: checked("foundingEnabled"),
      foundingCap: number("foundingCap"),
      foundingOfferDays: number("foundingOfferDays"),
      foundingLaunchDate: String(formData.get("foundingLaunchDate") ?? "").trim(),
      foundingPilotFeeEgp: number("foundingPilotFeeEgp"),
      foundingPilotDays: number("foundingPilotDays"),
      foundingPilotRoomLimit: number("foundingPilotRoomLimit"),
      foundingPilotChildLimit: number("foundingPilotChildLimit"),
      foundingPilotCreditDays: number("foundingPilotCreditDays"),
      billingGraceDays: number("billingGraceDays"),
    });
  } catch (err) {
    const reason = String((err as Error)?.message ?? "");
    console.error("KID-2434 updatePricingSettingsAction failed:", err);
    redirect(`${back}?error=${reason === "pricing-setting-invalid" ? reason : "unknown"}`);
  }
  await recordAuditEvent({
    actorAccountId: operator.accountId,
    action: "update",
    entityType: "pricing_config",
    summary: "Updated demo and founding-cohort pricing policy",
  });
  revalidatePath("/platform/pricing");
  revalidatePath("/platform");
  redirect(`${back}?saved=settings`);
}

/** KID-2554: the operator-managed Demo-enforcement exemption for one daycare
 *  (institute.demo_exempt). Exempted daycares keep resolving as Demo for
 *  billing and reporting, but the trial-expiry read-only state, the room cap,
 *  the child cap and the bus gate no longer apply to them. Every change is
 *  audited (entity_type "demo_exempt") and reversible by unchecking. */
export async function updateDemoExemptAction(formData: FormData) {
  const operator = await requirePlatformOperator();
  const instituteId = String(formData.get("instituteId") ?? "");
  if (!instituteId) redirect("/platform?error=missing-id");
  const back = `/platform/daycares/${instituteId}/settings/billing`;
  const inst = await queryGet("SELECT id FROM institute WHERE id = ?", instituteId);
  if (!inst) redirect("/platform?error=missing-id");
  const exempt = String(formData.get("demoExempt") ?? "") === "1";
  const previous = await queryGet(
    "SELECT demo_exempt FROM institute WHERE id = ?",
    instituteId
  );
  const wasExempt = Number(previous?.demo_exempt ?? 0) === 1;
  await queryRun("UPDATE institute SET demo_exempt = ? WHERE id = ?", exempt ? 1 : 0, instituteId);
  await recordAuditEvent({
    instituteId,
    actorAccountId: operator.accountId,
    action: "update",
    entityType: "demo_exempt",
    entityId: instituteId,
    summary: exempt
      ? "Exempted this daycare from Demo enforcement"
      : "Restored Demo enforcement for this daycare",
    metadata: { demoExempt: exempt, previous: wasExempt },
  });
  revalidatePath("/platform");
  redirect(`${back}?saved=exempt`);
}

// ---------------------------------------------------------------------------
// KID-245: Finance/2 — the superadmin invoice actions (view/edit amounts,
// mark as paid) behind the /platform invoices page.
// ---------------------------------------------------------------------------

/** The engine errors the invoice actions map to friendly labels on the page
 *  (app/platform/daycares/[id]/invoices/page.tsx); anything else is "unknown". */
const KNOWN_INVOICE_ERRORS = new Set(["invoice-not-found", "invoice-paid-locked", "invoice-total-invalid"]);

/** KID-245: the operator's manual override of an invoice's payable amount,
 *  with an explanatory note (manual_adjustment). Only before payment — a paid
 *  invoice is locked. Redirects back to this daycare's invoice list. */
export async function updateInvoiceAmountAction(formData: FormData) {
  const operator = await requirePlatformOperator();
  const invoiceId = String(formData.get("invoiceId") ?? "");
  const { getInvoice } = await import("@/lib/billing");
  const invoice = invoiceId ? await getInvoice(invoiceId) : undefined;
  if (!invoice) redirect("/platform?error=missing-invoice");
  const back = `/platform/daycares/${invoice.instituteId}/settings/invoices`;
  const rawTotal = String(formData.get("totalAmountEgp") ?? "").trim();
  const rawNote = String(formData.get("manualAdjustment") ?? "");
  const { updateInvoiceAmount } = await import("@/lib/billing");
  try {
    await updateInvoiceAmount(invoiceId, {
      totalAmountEgp: rawTotal === "" ? undefined : Number(rawTotal),
      note: rawNote,
    });
  } catch (err) {
    const reason = String((err as Error)?.message ?? "");
    console.error("KID-245 updateInvoiceAmountAction failed:", err);
    redirect(`${back}?error=${KNOWN_INVOICE_ERRORS.has(reason) ? reason : "unknown"}`);
  }
  // KID-477: invoice amount overrides are attributed per operator.
  await recordAuditEvent({
    instituteId: String(invoice.instituteId),
    actorAccountId: operator.accountId,
    action: "update",
    entityType: "invoice",
    entityId: invoiceId,
    summary: "Adjusted an invoice amount",
    metadata: { cycleMonth: invoice.cycleMonth ?? null },
  });
  revalidatePath(`${back}`);
  redirect(`${back}?saved=1`);
}

// ---------------------------------------------------------------------------
// KID-737: the platform-wide Instapay payment link. The operator's only
// writer — the link the daycare owner's Account billing page opens for every
// unpaid subscription invoice (the parent invoices keep their own per-invoice
// links). The link is one PLATFORM setting (not per daycare), stored in
// platform_setting under key 'instapay_url' (lib/platform-settings.ts).
// ---------------------------------------------------------------------------

/** KID-737: the operator sets or clears the platform Instapay link.
 *  Validation shares lib/instapay.parsePaymentLink with the parent-invoice
 *  link boundaries: blank clears the setting, an absolute http/https URL is
 *  stored as given, anything else (relative paths, javascript:, ftp:, garbage)
 *  is refused — a broken link can never be stored, so the owner side can
 *  always safely open it in a new tab. Every save is attributed per operator.
 *  KID-1204: the "Clear link" button submits an explicit instapayIntent=clear
 *  signal that wins over the input — the pre-filled "instapayUrl" field would
 *  otherwise ship the stored URL with the click (the first same-name entry
 *  wins in FormData) and re-save it instead of clearing. A plain Save with a
 *  blanked field keeps clearing (no intent entry, blank parse → null). */
export async function setPlatformInstapayAction(formData: FormData) {
  const operator = await requirePlatformOperator();
  const clearIntent = formData.get("instapayIntent") === "clear";
  const link = clearIntent ? { ok: true as const, value: null } : parsePaymentLink(formData.get("instapayUrl"));
  if (!link.ok) {
    // Fail the save, never store a broken link; the page renders the same
    // wording for every invalid shape (the parser returns one error code).
    redirect("/platform?instapay=invalid");
  }
  const { setPlatformSetting, PLATFORM_INSTAPAY_KEY } = await import("@/lib/platform-settings");
  await setPlatformSetting(PLATFORM_INSTAPAY_KEY, link.value, operator.accountId);
  // KID-477: saved/cleared are both attributed, with NO URL value in the audit
  // payload (the link is not a secret, but the trail stays value-free).
  await recordAuditEvent({
    instituteId: null,
    actorAccountId: operator.accountId,
    action: "update",
    entityType: "platform_setting",
    entityId: PLATFORM_INSTAPAY_KEY,
    summary: link.value
      ? "Set the platform Instapay payment link"
      : "Cleared the platform Instapay payment link",
    metadata: { key: PLATFORM_INSTAPAY_KEY, cleared: !link.value },
  });
  revalidatePath("/platform");
  redirect("/platform?instapay=saved");
}

/** KID-245: the operator marks an invoice paid. The engine (lib/billing.ts)
 *  stamps paid_at and re-activates the daycare as soon as no other unpaid
 *  overdue invoice remains — the billing block lifts. */
export async function markInvoicePaidAction(formData: FormData) {
  const operator = await requirePlatformOperator();
  const invoiceId = String(formData.get("invoiceId") ?? "");
  const { getInvoice, markInvoicePaid } = await import("@/lib/billing");
  const invoice = invoiceId ? await getInvoice(invoiceId) : undefined;
  if (!invoice) redirect("/platform?error=missing-invoice");
  const back = `/platform/daycares/${invoice.instituteId}/settings/invoices`;
  try {
    await markInvoicePaid(invoiceId);
  } catch (err) {
    const reason = String((err as Error)?.message ?? "");
    console.error("KID-245 markInvoicePaidAction failed:", err);
    redirect(`${back}?error=${KNOWN_INVOICE_ERRORS.has(reason) ? reason : "unknown"}`);
  }
  // KID-477: payment confirmation re-activates a daycare — attributed.
  await recordAuditEvent({
    instituteId: String(invoice.instituteId),
    actorAccountId: operator.accountId,
    action: "update",
    entityType: "invoice",
    entityId: invoiceId,
    summary: "Marked an invoice paid",
    metadata: { cycleMonth: invoice.cycleMonth },
  });
  revalidatePath(`${back}`);
  redirect(`${back}?saved=1`);
}

// KID-199.3: session-aware tenancy. This used to return the first-created
// institute, which landed every account — including the staff and parents of
// the second daycare — on the first daycare's data. The metrics, writes and
// reads below now resolve through the session (lib/tenant.ts), keeping server
// actions on the same tenant rule as the pages that call them.
async function firstInstituteId(): Promise<string> {
  return resolveTenantInstituteId();
}

// KID-180: the invite decision tree lives in lib/contact-invite.ts so the
// Add-contact auto-send and the Send-invite button share one delivery path.

// KID-103: verifies a child belongs to the current account's assigned
// classrooms. Owners/admins always pass; out-of-scope direct-action attempts
// redirect to the children list instead of silently writing data.
// KID-199.3r: an empty tenant is now only ever legitimate for the platform
// operator (the /platform surface scopes explicitly). For a daycare session
// "" means cross-tenant session or unknown host — fail closed, never write.
async function assertChildInScope(childId: string, me: SessionCookie): Promise<void> {
  const instituteId = await firstInstituteId();
  if (!instituteId) {
    if (isPlatformOperatorRole(me.role)) return;
    console.error(
      "KID-199.3r blocked a write with no request tenant (cross-tenant session or unknown host):",
      me.email
    );
    redirect("/login?error=wrong-tenant");
  }
  if (!(await isChildInScope(instituteId, me.accountId, childId))) {
    redirect("/portal/children?error=scope");
  }
}

// KID-372 (cross-tenant authorize-by-id): shared-resource actions authorize
// by a RAW resource id taken from a form field. The id alone is not
// authorization — single-centre-era code accepted any id from any caller,
// including anonymous POSTs riding the legacy first-institute fallback. The
// guards below hold a real session and match the resource's institute
// against the REQUEST tenant (lib/tenant.ts), never the fallback. A missing
// row or a foreign institute is refused fail closed: no write, no read, no
// newsfeed side effect. The redirect target is /login?error=wrong-tenant —
// the kid152/kid212 wording, rendered on /login in both locales.
const KID372_TENANT_REFUSAL = "/login?error=wrong-tenant";

// Anonymous is not a guard: a POST with no session is bounced to /login
// (same treatment requirePlatformOperator gives non-operators) instead of
// surfacing as a thrown "not signed in" digest.
async function requireAuthSession(opts: { allowReadOnly?: boolean } = {}): Promise<SessionCookie> {
  try {
    return await authAccount(opts);
  } catch (err) {
    if (err instanceof Error && err.message === "not signed in") redirect("/login");
    throw err;
  }
}

// Refuses unless the row found by its raw id belongs to the request tenant.
// An empty request tenant (cross-tenant session, operator on the apex,
// unknown host) is ALWAYS a refusal — the legacy fallback must never
// authorize an id-based access. `table`/`joins`/columns are literal strings
// from this file only, never user input; the id is the bound parameter.
async function assertInstituteOwned(
  me: SessionCookie,
  table: string,
  id: string,
  where: string,
  joins = "",
  idPredicate: string = "id"
): Promise<void> {
  const instituteId = await firstInstituteId();
  const row = instituteId
    ? await queryGet(
        `SELECT ${where} AS institute_id FROM ${table}${joins ? ` ${joins}` : ""} WHERE ${idPredicate} = ? LIMIT 1`,
        id
      )
    : undefined;
  if (!instituteId || !row || String(row.institute_id ?? "") !== instituteId) {
    console.error(`KID-372 refused cross-tenant ${table} access by raw id:`, me.email);
    redirect(KID372_TENANT_REFUSAL);
  }
}

// KID-112: enforces the contact-relationship access ladder server-side.
// Staff/admin account roles are unaffected; parent-role accounts are gated by
// their most-permissive family_member link (parent > family > pickup).
// no_access accounts never reach here (blocked at login) — deny defensively.
async function assertFamilyAction(me: SessionCookie, action: string): Promise<void> {
  if (me.role !== "parent") return;
  const { familyAccessForAccount } = await import("@/lib/store");
  const { isActionAllowed } = await import("@/lib/contact-relationship");
  const access = (await familyAccessForAccount(me.accountId)) ?? "parent";
  if (access === "no_access" || !isActionAllowed(access, action)) {
    redirect("/child?error=role");
  }
}

// KID-104: resolve recipient form fields into the list of child IDs a post is
// allowed to tag. Admin/owner may use the "center" channel; classroom staff
// are restricted to their assigned classrooms. Forged or out-of-scope values
// are dropped rather than silently expanded.
//
// KID-2485: the same resolution now feeds the survey composer, which also needs
// the picked channel/classrooms for its stored audience summary. One helper
// keeps activities, newsfeed, and surveys on exactly the same rules.
type RecipientAudience = {
  channel: "center" | "rooms" | "children" | "";
  roomIds: string[];
  childIds: string[];
};

async function resolveRecipientAudience(
  formData: FormData,
  me: SessionCookie,
  instituteId: string
): Promise<RecipientAudience> {
  const { listChildren, listRooms, childrenByRooms, staffRooms } = await import("@/lib/store");
  const { queryGet } = await import("@/lib/db");
  const isAdmin = me.role === "owner" || me.role === "admin";
  const rawChannel = String(formData.get("recipientChannel") ?? "").trim();
  // KID-2482 alias: the old admin "Center"/"All classrooms" pair is one
  // "Everyone (whole center)" channel. Both values mean the same audience.
  const channel = rawChannel === "everyone" ? "center" : rawChannel;

  let allowedRoomIds: string[] = [];
  if (!isAdmin) {
    if (me.role === "staff") {
      const account = await queryGet("SELECT staff_id FROM account WHERE id = ?", me.accountId);
      if (account?.staff_id) {
        const roomsForStaff = await staffRooms(String(account.staff_id));
        allowedRoomIds = roomsForStaff.map((r) => String(r.id));
      }
    }
  }

  if (channel === "center") {
    if (!isAdmin) {
      throw new Error(await gateMessage("act.messageEveryoneAdmins", null));
    }
    // Resolve at submit time so classrooms created after the composer loaded
    // are included. Unassigned legacy children stay in the audience so an
    // announcement never silently misses a family.
    const rooms = await listRooms(instituteId);
    const classroomChildren = await childrenByRooms(rooms.map((r) => String(r.id)));
    const unassigned = (await listChildren(instituteId)).filter((c) => !c.room_id);
    return {
      channel: "center",
      roomIds: [],
      childIds: Array.from(new Set([...classroomChildren, ...unassigned].map((c) => String(c.id)))),
    };
  }

  if (channel === "rooms") {
    const requestedRoomIds = formData.getAll("recipientRoomIds").map(String).filter(Boolean);
    const instituteRooms = new Set((await listRooms(instituteId)).map((r) => String(r.id)));
    const roomIds = requestedRoomIds.filter(
      (id) => instituteRooms.has(id) && (isAdmin || allowedRoomIds.includes(id))
    );
    return {
      channel: "rooms",
      roomIds,
      childIds: (await childrenByRooms(roomIds)).map((c) => String(c.id)),
    };
  }

  const requestedChildIds = formData.getAll("childIds").map(String).filter(Boolean);
  const children = await listChildren(instituteId);
  const allowedRooms = new Set(allowedRoomIds);
  const childIds = requestedChildIds.filter((cid) => {
    const child = children.find((c) => String(c.id) === cid);
    if (!child) return false;
    return isAdmin || allowedRooms.has(String(child.room_id ?? ""));
  });
  return { channel: childIds.length > 0 ? "children" : "", roomIds: [], childIds };
}

async function resolveNewsfeedRecipients(
  formData: FormData,
  me: SessionCookie,
  instituteId: string
): Promise<string[]> {
  return (await resolveRecipientAudience(formData, me, instituteId)).childIds;
}

// KID-2494: a consent can target all visible children or whole classrooms. The
// founder removed the per-child picker from the composer. A classroom resolves
// against the roster at submit time, so a child enrolled after the composer
// rendered is included automatically. All / general resolves through the same
// classroom scope at submit time (admin/owner: every child; staff: their
// rooms). Forged or out-of-scope room ids are dropped; a pick that resolves to
// nothing must not silently become a general request, so `hadPicks` lets the
// caller refuse it.
async function resolveConsentRecipients(
  formData: FormData,
  me: SessionCookie,
  instituteId: string
): Promise<{ childIds: string[]; hadPicks: boolean }> {
  const { listRooms, childrenByRooms, listChildren } = await import("@/lib/store");
  // KID-2494: the owner has the same all-room audience as the admin. Use the
  // shared role helper instead of a local role switch that can omit owner; a
  // non-admin still resolves through the shared classroom scope and fails
  // closed when that scope is empty.
  const isAdmin = isAdminRole(me.role);
  const allowedRoomIds = isAdmin ? null : (await scopedRoomIds(instituteId, me.accountId)) ?? [];

  const instituteRooms = new Set((await listRooms(instituteId)).map((r) => String(r.id)));
  const requestedRoomIds = Array.from(new Set(formData.getAll("recipientRoomIds").map(String).filter(Boolean)));
  const roomIds = requestedRoomIds.filter(
    (id) => instituteRooms.has(id) && (allowedRoomIds === null || allowedRoomIds.includes(id))
  );
  if (requestedRoomIds.length > 0) {
    // A pick that is forged or outside the caller's scope resolves to nothing
    // and stays a refused pick; it never turns into an All / general send.
    return {
      childIds: Array.from(new Set((await childrenByRooms(roomIds)).map((c) => String(c.id)))),
      hadPicks: true,
    };
  }

  // All / general: same scope as the room picker, resolved at send time so a
  // late enrollment is included and a teacher cannot reach another classroom.
  const scoped = await listChildren(instituteId, { accountId: me.accountId });
  return { childIds: scoped.map((c) => String(c.id)), hadPicks: false };
}

// KID-57: the app language lives on `account.language` + the kiddy_lang
// cookie. KID-2460 moved the write to the native POST route
// /switch-app-lang: a server-action redirect kept the mounted layouts (and
// <html lang dir>) on the old language while only the page segment updated,
// which is how an Arabic portal ended up with an English, LTR sidebar.

export async function checkInOutAction(formData: FormData) {
  const childId = String(formData.get("childId") ?? "");
  const type = String(formData.get("type") ?? "") as "in" | "out";
  // KID-2589: client controls opt into an inline result instead of the legacy
  // redirect, so the page updates only its affected controls in place.
  const inline = String(formData.get("inline") ?? "") === "1";
  let inlineResult:
    | {
        ok: true;
        childId: string;
        type: "in" | "out";
        recordedAt: string;
        wasUpdate: boolean;
        override: boolean;
        overrideBy: string | null;
      }
    | undefined;
  const me = await authAccount();
  // KID-112: pickup role exists only to register pickup time; no_access is
  // blocked at login (defensive deny here too).
  await assertFamilyAction(me, "checkInOut");
  if (childId && (type === "in" || type === "out")) {
    await assertChildInScope(childId, me);
    const instituteId = await firstInstituteId();
    // KID-1329: the center controls the parent check-in/out surface with one
    // toggle (default on). When it is off, every parent-role account (plus a
    // family access, which shares the parent app) is rejected with a clear
    // error; the pickup role keeps its dedicated pickup-time registration and
    // staff keep their attendance controls untouched.
    if (instituteId && me.role === "parent") {
      const { familyAccessForAccount } = await import("@/lib/store");
      const access = (await familyAccessForAccount(me.accountId)) ?? "parent";
      if (access !== "pickup" && !(await parentCheckInOutAllowed(String(instituteId)))) {
        console.error(`KID-1329 refused parent check-in/out: the center has the toggle off`, me.email);
        return { error: await gateMessage("act.parentCheckInDisabled", null) };
      }
    }
    // KID-58: no one can check in before the center opens.
    if (type === "in") {
      if (instituteId) {
        const policy = await checkInAllowed(String(instituteId));
        if (!policy.allowed) {
          const language = (await getAccount(me.accountId))?.language;
          return { error: await gatePolicyMessage(language, (dict) => checkInRefusalMessage(dict, policy)) };
        }
        // KID-2568: a registered closing day blocks check-in for the affected
        // children — daycare scope = every child, classroom scope = the room's
        // children only. The same gate helper serves the staff action, the
        // mobile route and the bus arrival side effect.
        const child = await getChild(childId);
        const closing = await closingDayGateForChild(
          String(instituteId),
          child?.room_id ? String(child.room_id) : null
        );
        if (closing.closed) {
          const language = (await getAccount(me.accountId))?.language;
          return { error: await gatePolicyMessage(language, (dict) => closingRefusalMessage(dict, closing)) };
        }
      }
    }
    // KID-2503: premises geofence. Admins checking a child in/out from a
    // management surface override the fence; every other caller (parent,
    // family link, teacher) must send a device position inside the radius.
    // The coordinates are stored on the attendance row for audit.
    const geofenceSettings = instituteId
      ? geofenceFromInstitute(await getInstitute(String(instituteId)))
      : null;
    const geofenceDecision = evaluateGeofence(
      geofenceSettings,
      {
        lat: formData.get("lat"),
        lng: formData.get("lng"),
        accuracy: formData.get("accuracy"),
      },
      { override: isAdminRole(me.role) }
    );
    if (!geofenceDecision.ok) {
      console.error(`KID-2503 refused child check-in/out (${geofenceDecision.code})`, me.email);
      const language = (await getAccount(me.accountId))?.language;
      return {
        error: await gatePolicyMessage(language, (dict) => geofenceRefusalMessage(dict, geofenceDecision)),
      };
    }
    // KID-1371: the full boundary matrix for the pickup loop — same-day only,
    // no past times, inside the center's working hours on an open day, and
    // (with the write itself) one entry per child per day. The request may
    // carry a validated candidate time ("pickupAt" datetime-local on the web,
    // "at" on mobile); everything else records the server clock, still
    // subject to the open-day/hours rules.
    const { getCenterSchedule } = await import("@/lib/store");
    const schedule: { week: WorkingWeek; timeZone?: string } = instituteId
      ? await getCenterSchedule(String(instituteId))
      : { week: {} };
    const { week, timeZone } = schedule;
    const decision = evaluatePickupTime({
      type,
      now: new Date(),
      week,
      timeZone,
      at: formData.get("pickupAt") ?? undefined,
    });
    if (!decision.ok) {
      console.error(`KID-1371 refused pickup-time registration (${decision.code})`, me.email);
      const language = (await getAccount(me.accountId))?.language;
      return { error: await gatePolicyMessage(language, (dict) => pickupRefusalMessage(dict, decision)) };
    }
    const registered = await registerCheckInOut({
      childId,
      accountId: me.accountId,
      type,
      at: decision.at,
      lat: geofenceDecision.lat,
      lng: geofenceDecision.lng,
      accuracyM: geofenceDecision.accuracyM ?? null,
      override: geofenceSettings !== null && geofenceDecision.override,
    });
    const override = geofenceSettings !== null && geofenceDecision.override;
    inlineResult = {
      ok: true,
      childId,
      type,
      recordedAt: decision.at.toISOString(),
      wasUpdate: registered.wasUpdate,
      override,
      overrideBy: override
        ? String((await getAccount(me.accountId))?.full_name ?? "").trim() || null
        : null,
    };
    // KID-477: attendance is a user-visible mutation on the audit trail.
    await recordAuditEvent({
      instituteId: instituteId ?? null,
      actorAccountId: me.accountId,
      action: type === "in" ? "check_in" : "check_out",
      entityType: "attendance",
      entityId: childId,
      summary: type === "in" ? "Checked in" : "Checked out",
      metadata: {
        edit: true,
        ...(override ? { geofenceOverride: true } : {}),
      },
    });
  }
  if (inline && inlineResult) return inlineResult;
  // #7: stay in portal when invoked from portal pages instead of forcing /child/…
  const referer = (await headers()).get("referer") ?? "";
  if (referer.includes("/portal/")) {
    redirect(referer.split("?")[0] + "?checked=1");
  }
  redirect(`/child/${childId}`);
}

// KID-489 item 5 (KID-494): staff sets a child on/off the bus. The write
// itself is setBusStatus (idempotent per day, dedupe on the latest event);
// the auto check-in/check-out side effects and the parent notification ride
// inside it, so the action only validates, scopes, audits and revalidates.
export async function busStatusAction(formData: FormData) {
  const childId = String(formData.get("childId") ?? "");
  const type = String(formData.get("type") ?? "") as "on" | "off";
  // KID-2590 fix: client controls ask for inline mode. No route refresh or
  // revalidatePath is sent; the row updates from the returned event.
  const inline = String(formData.get("inline") ?? "") === "1";
  const me = await requireAuthSession();
  if (childId && (type === "on" || type === "off")) {
    // Bus transitions are staff-controlled: parents set none.
    if (me.role === "parent") {
      if (inline) return { ok: false as const, code: "forbidden" as const, phase: null };
      redirect("/child?error=role");
    }
    await assertChildInScope(childId, me);
    let phase: string | null = null;
    try {
      const res = await setBusStatus({ childId, accountId: me.accountId, type });
      phase = res.phase;
      if (res.inserted) {
        // KID-477: bus transitions are user-visible mutations on the audit trail.
        const instituteId = await firstInstituteId();
        await recordAuditEvent({
          instituteId: instituteId ?? null,
          actorAccountId: me.accountId,
          action: type === "on" ? "bus_on" : "bus_off",
          entityType: "bus",
          entityId: childId,
          summary: type === "on" ? "Set on bus" : "Set off bus",
          metadata: { phase: res.phase },
        });
      }
      if (inline) {
        return {
          ok: true as const,
          childId,
          type,
          phase,
          next: res.next,
          dayCount: res.dayCount,
          inserted: res.inserted,
          sideEffect: res.sideEffect,
          recordedAt: String(res.event?.recorded_at ?? new Date().toISOString()),
        };
      }
      revalidatePath("/portal/attendance");
      return { ok: true as const, phase };
    } catch (err) {
      if (err instanceof BusCycleError) {
        if (!inline) revalidatePath("/portal/attendance");
        return { ok: false as const, code: err.code as BusCycleErrorCode, phase: null };
      }
      // KID-2552: bus tracking is excluded from Demo — the typed plan-limit
      // error maps onto the same result shape as the cycle errors.
      if (err instanceof PlanLimitError) {
        if (!inline) revalidatePath("/portal/attendance");
        return { ok: false as const, code: "plan_limit" as const, phase: null };
      }
      throw err;
    }
  }
  if (!inline) revalidatePath("/portal/attendance");
  return { ok: true as const, phase: null };
}

export async function saveDailyReportAction(formData: FormData) {
  const inline = String(formData.get("inline") ?? "") === "1";
  const childId = String(formData.get("childId") ?? "");
  // KID-472 item 4: the report is saved for the selected date (validated — a
  // missing or malformed value saves today, exactly as before), and the
  // redirect lands back on the daily tab of THAT date so the saved values
  // reload rather than swapping the view to today. KID-536 ("today" is UTC):
  // the fallback comes from todayIso() so this copy of the rule cannot drift
  // from the staff/parent page defaults.
  const reportDate = configuredReportDate(formData.get("reportDate"), todayIso());
  const me = await authAccount();
  if (childId) await assertChildInScope(childId, me);
  // KID-477: the audit row must distinguish a NEW report from an EDIT —
  // check presence before the upsert overwrites the row.
  const { reportFor } = await import("@/lib/store");
  const prior = childId ? await reportFor(childId, reportDate) : undefined;
  const report = await upsertDailyReport({
    childId,
    reportDate,
    summary: String(formData.get("summary") ?? ""),
    observation: String(formData.get("observation") ?? ""),
    mood: String(formData.get("mood") ?? ""),
    meal: JSON.stringify({
      breakfast: String(formData.get("breakfast") ?? ""),
      lunch: String(formData.get("lunch") ?? ""),
      snack: String(formData.get("snack") ?? ""),
    }),
    sleep: String(formData.get("sleep") ?? ""),
    diaper: String(formData.get("diaper") ?? ""),
    sick: formData.get("sick") === "on",
    note: String(formData.get("note") ?? ""),
    accountId: me.accountId,
  });
  // KID-477: one audit row per daily-report mutation (create or edit) with
  // the acting staff account snapped by the helper; never the report body.
  if (report) {
    const child = await queryGet(
      "SELECT institute_id, first_name, last_name FROM child WHERE id = ?",
      childId
    );
    await recordAuditEvent({
      instituteId: child ? String(child.institute_id ?? "") : null,
      actorAccountId: me.accountId,
      action: prior ? "update" : "create",
      entityType: "daily_report",
      entityId: String(report.id),
      summary: prior
        ? `Edited the daily report for ${String(child?.first_name ?? "")} ${String(child?.last_name ?? "")}`.trim()
        : `Created the daily report for ${String(child?.first_name ?? "")} ${String(child?.last_name ?? "")}`.trim(),
      metadata: { date: reportDate, fields: ["summary", "observation", "mood", "meal", "sleep", "diaper", "sick", "note"] },
    });
  }
  if (inline) {
    return {
      ok: true as const,
      reportId: report ? String(report.id) : null,
      savedAt: String(report?.updated_at ?? report?.created_at ?? new Date().toISOString()),
    };
  }
  redirect(`/portal/children/${childId}?tab=daily&date=${encodeURIComponent(reportDate)}`);
}

export async function createNewsfeedAction(formData: FormData) {
  const me = await authAccount();
  await ensureSchema();
  const instituteId = await firstInstituteId();
  // KID-2569: the composer posts hidden "0" + checkbox "1". When the field is
  // absent (older clients) the poster follows the center default; an explicit
  // unchecked box turns comments off for this post only.
  const allowComments =
    formData.get("allowComments") === null
      ? undefined
      : formData.getAll("allowComments").includes("1");
  const post = await createNewsfeedPost({
    instituteId,
    accountId: me.accountId,
    body: String(formData.get("body") ?? ""),
    tagChildIds: formData.getAll("childIds").map(String),
    allowComments,
  });
  // KID-477: one audit row per newsfeed post (never the body text).
  if (instituteId) {
    await recordAuditEvent({
      instituteId,
      actorAccountId: me.accountId,
      action: "create",
      entityType: "newsfeed_post",
      entityId: String(post.id),
      summary: "Posted to the newsfeed",
      metadata: { taggedChildren: formData.getAll("childIds").length, allowComments: Number(post.allow_comments ?? 1) === 1 },
    });
  }
  redirect("/portal/newsfeed");
}

export async function commentAction(formData: FormData) {
  const me = await authAccount();
  // KID-112: pickup accounts may only register pickup time — no commenting.
  await assertFamilyAction(me, "comment");
  const postId = String(formData.get("postId") ?? "");
  const back = formData.get("fromParent") === "1" ? "/child/newsfeed" : "/portal/newsfeed";
  // KID-2590: the client composer asks for an inline result so the new comment
  // appends under the post without navigating; non-inline callers keep the
  // legacy redirect and query-param refusal.
  const inline = String(formData.get("inline") ?? "") === "1";
  // KID-2535/F-03: resolve the post and enforce the newsfeed visibility rule
  // BEFORE any write. A foreign-tenant post (or one this account cannot see in
  // the request tenant) is refused with no comment row and no audit side effect.
  const instituteId = await firstInstituteId();
  if (!postId || !instituteId || !(await newsfeedPostVisibleToAccount(instituteId, me.accountId, me.role, postId))) {
    console.error("KID-2535 refused a comment on an invisible or foreign post:", me.email);
    if (inline) return { ok: false as const, error: "forbidden" as const };
    redirect(withQueryParam(back, "commentError", "forbidden"));
  }
  // KID-2569: a post with comments off refuses every write server-side, not
  // just hiding the composer. Read the flag from the same tenant-scoped post.
  const postRow = await queryGet(
    "SELECT allow_comments FROM newsfeed_post WHERE id = ? AND institute_id = ?",
    postId,
    instituteId
  );
  if (Number(postRow?.allow_comments ?? 1) === 0) {
    if (inline) return { ok: false as const, error: "closed" as const };
    redirect(withQueryParam(back, "commentError", "closed"));
  }
  const comment = await addComment(
    postId,
    me.accountId,
    String(formData.get("body") ?? ""),
    instituteId
  );
  // The tenant-constrained write can only refuse if the row moved between the
  // visibility check and the insert — treat it as a refusal, never an audit.
  if (!comment) {
    if (inline) return { ok: false as const, error: "forbidden" as const };
    redirect(withQueryParam(back, "commentError", "forbidden"));
  }
  // KID-477: comments join the audit trail with their post link only.
  await recordAuditEvent({
    instituteId: String(instituteId),
    actorAccountId: me.accountId,
    action: "create",
    entityType: "newsfeed_comment",
    entityId: String(comment.id),
    summary: "Commented on a newsfeed post",
    metadata: { postId: String(comment.post_id) },
  });
  if (inline) {
    const author = await queryGet("SELECT full_name FROM account WHERE id = ?", me.accountId);
    return {
      ok: true as const,
      postId,
      comment: {
        id: String(comment.id),
        full_name: String(author?.full_name ?? ""),
        body: String(comment.body ?? ""),
        created_at: String(comment.created_at ?? ""),
      },
    };
  }
  redirect(back);
}

export async function createConsentAction(formData: FormData) {
  await ensureSchema();
  const me = await authAccount();
  // KID-2494: only daycare staff roles compose consents. A parent account that
  // reaches this action must not fan a request out to every child.
  if (!canEditChildren(me.role)) redirect("/child");
  const instituteId = await firstInstituteId();
  const title = String(formData.get("title") ?? "");
  // KID-2494: classroom picks resolve to their current children; no picks
  // means All / general, which also resolves to the caller's visible children
  // so every recipient keeps its own response row.
  const audience = instituteId
    ? await resolveConsentRecipients(formData, me, instituteId)
    : { childIds: [], hadPicks: false };
  if (audience.hadPicks && audience.childIds.length === 0) {
    redirect("/portal/consents?error=audience");
  }
  const consents = await createConsents({
    instituteId,
    title,
    body: String(formData.get("body") ?? ""),
    childIds: audience.childIds,
  });
  // KID-477: consent requests are admin-authored changes to a record parents
  // must act on — attributed on the trail (title only, never the body). One
  // event per per-child row so every parent-facing request carries its author.
  if (instituteId) {
    for (const consent of consents) {
      await recordAuditEvent({
        instituteId,
        actorAccountId: me.accountId,
        action: "create",
        entityType: "consent_request",
        entityId: String(consent.id),
        summary: `Created the consent request “${title}”`,
        metadata: { childId: consent.child_id ? String(consent.child_id) : null },
      });
    }
  }
  redirect("/portal/consents");
}

export async function respondConsentAction(formData: FormData) {
  const me = await authAccount();
  const inline = String(formData.get("inline") ?? "") === "1";
  // KID-112: consent responses are parent-only (family/pickup denied).
  await assertFamilyAction(me, "respondConsent");
  const consentId = String(formData.get("id") ?? "");
  const status = String(formData.get("status") ?? "approved") as "approved" | "denied";
  const instituteId = await firstInstituteId();
  // KID-2534 (F-01): the raw consent id is not authorization. Load the row and
  // require the request tenant plus a child this account may see BEFORE any
  // write. A legacy general row has no child to prove ownership against, so it
  // fails closed here (parents never see those in the portal anyway).
  const consent = await queryGet(
    "SELECT id, institute_id, child_id FROM consent_request WHERE id = ? LIMIT 1",
    consentId
  );
  const childId = consent?.child_id ? String(consent.child_id) : "";
  const sameTenant =
    !!instituteId && !!consent && String(consent.institute_id ?? "") === instituteId;
  const owned =
    sameTenant && !!childId && (await isChildVisibleToAccount(instituteId, me.accountId, childId));
  if (!owned) {
    console.error("KID-2534 refused a consent response by raw id:", me.email);
    await recordAuditEvent({
      instituteId: instituteId || null,
      actorAccountId: me.accountId,
      action: "refuse",
      entityType: "consent_request",
      entityId: consentId || null,
      summary: "Refused a consent response attempt",
      metadata: { reason: sameTenant ? "not-family" : "tenant-or-child" },
    });
    if (inline) return { ok: false as const, error: "forbidden" as const };
    redirect(sameTenant ? "/child/consents?error=scope" : KID372_TENANT_REFUSAL);
  }
  const wrote = await respondConsentForAccount(consentId, status, me.accountId, instituteId, childId);
  if (!wrote) {
    // The row changed/disappeared between the ownership check and the write.
    console.error("KID-2534 consent response matched no owned row:", me.email);
    if (inline) return { ok: false as const, error: "scope" as const };
    redirect("/child/consents?error=scope");
  }
  // KID-477: a parent decision is a record mutation — attributed per parent.
  await recordAuditEvent({
    instituteId,
    actorAccountId: me.accountId,
    action: "respond",
    entityType: "consent_request",
    entityId: consentId,
    summary: `Responded “${status}” to a consent request`,
  });
  if (inline) return { ok: true as const, status };
  redirect("/child/consents");
}

export async function createIncidentAction(formData: FormData) {
  const me = await authAccount();
  await ensureSchema();
  const instituteId = await firstInstituteId();
  const childId = String(formData.get("childId") ?? "");
  if (childId) await assertChildInScope(childId, me);
  // KID-2413 (bug 7): an empty description used to create a blank incident
  // row. Validate server-side (HTML `required` alone is bypassable) and send
  // the user back to the incident tab with a localized message.
  const description = String(formData.get("description") ?? "").trim();
  if (!description) {
    const back = childId
      ? `/portal/children/${encodeURIComponent(childId)}?tab=incident&error=incident-description`
      : "/portal/incidents?error=incident-description";
    redirect(back);
  }
  const incident = await createIncident({
    instituteId,
    childId,
    accountId: me.accountId,
    type: String(formData.get("type") ?? "incident"),
    description,
  });
  // KID-477: reported incidents are on the trail (type only — the
  // description stays inside the incident record).
  if (incident) {
    await recordAuditEvent({
      instituteId: String(incident.institute_id ?? instituteId),
      actorAccountId: me.accountId,
      action: "create",
      entityType: "incident_report",
      entityId: String(incident.id),
      summary: `Reported a ${String(formData.get("type") ?? "incident")}`,
    });
  }
  redirect("/portal/incidents");
}

export async function acknowledgeIncidentAction(formData: FormData) {
  const me = await authAccount();
  const inline = String(formData.get("inline") ?? "") === "1";
  // KID-112: incident acknowledgement is parent-only (family/pickup denied).
  await assertFamilyAction(me, "acknowledgeIncident");
  const incidentId = String(formData.get("id") ?? "");
  const instituteId = await firstInstituteId();
  // KID-2534 (F-02): the raw incident id is not authorization. Load the row and
  // require the request tenant plus a child this account may see BEFORE any
  // write; refuse with a security audit entry otherwise.
  const incident = await queryGet(
    "SELECT id, institute_id, child_id FROM incident_report WHERE id = ? LIMIT 1",
    incidentId
  );
  const childId = incident?.child_id ? String(incident.child_id) : "";
  const sameTenant =
    !!instituteId && !!incident && String(incident.institute_id ?? "") === instituteId;
  const owned =
    sameTenant && !!childId && (await isChildVisibleToAccount(instituteId, me.accountId, childId));
  if (!owned) {
    console.error("KID-2534 refused an incident acknowledgement by raw id:", me.email);
    await recordAuditEvent({
      instituteId: instituteId || null,
      actorAccountId: me.accountId,
      action: "refuse",
      entityType: "incident_report",
      entityId: incidentId || null,
      summary: "Refused an incident acknowledgement attempt",
      metadata: { reason: sameTenant ? "not-family" : "tenant-or-child" },
    });
    if (inline) return { ok: false as const, error: "forbidden" as const };
    redirect(sameTenant ? "/child/incidents?error=scope" : KID372_TENANT_REFUSAL);
  }
  const wrote = await acknowledgeIncidentForAccount(incidentId, instituteId, childId);
  if (!wrote) {
    // The row changed/disappeared between the ownership check and the write.
    console.error("KID-2534 incident acknowledgement matched no owned row:", me.email);
    if (inline) return { ok: false as const, error: "scope" as const };
    redirect("/child/incidents?error=scope");
  }
  // KID-477: the acknowledgement flips the record — one attributed row per parent.
  await recordAuditEvent({
    instituteId,
    actorAccountId: me.accountId,
    action: "acknowledge",
    entityType: "incident_report",
    entityId: incidentId,
    summary: "Acknowledged an incident report",
  });
  if (inline) return { ok: true as const, id: incidentId };
  const fromPortal = String(formData.get("portal") ?? "") === "1";
  redirect(fromPortal ? "/portal/incidents" : "/child/incidents");
}

export async function addChildAction(formData: FormData) {
  await ensureSchema();
  const me = await authAccount();
  const instituteId = await firstInstituteId();

  // #4a: a child cannot exist without at least one parent/guardian who will
  // access the app. Require guardian name + relationship and at least one
  // contact channel (phone or email) up front.
  const guardianName = String(formData.get("guardianName") ?? "").trim();
  const guardianRelationship = String(formData.get("guardianRelationship") ?? "").trim();
  const guardianPhone = String(formData.get("guardianPhone") ?? "").trim();
  const guardianEmail = String(formData.get("guardianEmail") ?? "").trim();
  if (!guardianName || !guardianRelationship || (!guardianPhone && !guardianEmail)) {
    redirect("/portal/children?error=guardian");
  }
  // KID-112: relationship is a required 4-option enum — reject free text.
  const { isContactRelationship } = await import("@/lib/contact-relationship");
  if (!isContactRelationship(guardianRelationship)) {
    redirect("/portal/children?error=relationship");
  }

  // KID-733: "Add a child" can create (or link) the parent login in the same
  // flow through the optional temporary-password field. Every validation below
  // runs BEFORE the child is created, so a rejected form writes nothing.
  const parentLoginPassword = String(formData.get("parentLoginPassword") ?? "").trim();
  let existingLogin: Awaited<ReturnType<typeof findAccountByEmail>> = undefined;
  if (parentLoginPassword) {
    // A password without a guardian email has no address to sign in with —
    // refuse the whole flow instead of creating a login-less child.
    if (!guardianEmail) redirect("/portal/children?error=addChildLoginNoEmail");
    const loginEmail = guardianEmail.toLowerCase();
    if (!isValidInviteEmail(loginEmail)) redirect("/portal/children?error=addChildLoginEmail");
    // KID-495 parity: the 8-character minimum on every created password.
    if (parentLoginPassword.length < 8) redirect("/portal/children?error=addChildLoginPassword");
    existingLogin = await findAccountByEmail(loginEmail);
    if (existingLogin) {
      // Parent accounts are linked to the new child when they exist; any other
      // role (staff/admin/system) must never be turned into a family account,
      // and the child is not created for a refused enrollment.
      if (String((existingLogin as { role?: string }).role ?? "") !== "parent") {
        redirect("/portal/children?error=addChildLoginRole");
      }
    }
  }

  // KID-2482: every child must have a classroom. Refuse the whole create
  // (nothing is written) when the room is missing, does not belong to this
  // center, or is outside a staff member's assigned classrooms.
  const roomId = String(formData.get("roomId") ?? "").trim();
  if (!roomId) redirect("/portal/children?error=classroom");
  if (instituteId) {
    const room = await getRoom(roomId);
    if (!room || String(room.institute_id ?? "") !== instituteId) {
      redirect("/portal/children?error=classroom");
    }
    const allowed = await scopedRoomIds(instituteId, me.accountId);
    if (allowed !== null && !allowed.includes(roomId)) {
      redirect("/portal/children?error=scope");
    }
  }

  let child: Awaited<ReturnType<typeof createChild>>;
  try {
    child = await createChild({
      instituteId,
      firstName: String(formData.get("firstName") ?? ""),
      lastName: String(formData.get("lastName") ?? ""),
      dob: String(formData.get("dob") ?? "") || undefined,
      roomId,
      allergies: String(formData.get("allergies") ?? ""),
    });
  } catch (err) {
    // KID-2552: Demo centers cap at `demo.child_limit` children (pricing plan
    // v3 section 2). The banner names the limit and the upgrade path; nothing
    // was written.
    if (err instanceof PlanLimitError) redirect(`/portal/children?error=${err.code}`);
    throw err;
  }
  await addContact({
    childId: child.id,
    fullName: guardianName,
    relationship: guardianRelationship,
    phone: guardianPhone || undefined,
    email: guardianEmail || undefined,
    isPickup: formData.get("guardianIsPickup") === "on",
    isEmergency: formData.get("guardianIsEmergency") === "on",
  });

  // KID-733: the child is in; now the parent login. An existing parent account
  // is reused and linked (no duplicate account); a fresh account is born
  // parent-role, confirmed (the admin IS the authorization) and flagged for a
  // password change on first sign-in. The password itself never leaves this
  // flow — no logs, no URLs, no audit metadata.
  let loginOutcome = "" as "" | "created" | "linked";
  if (parentLoginPassword && existingLogin) {
    loginOutcome = "linked";
  } else if (parentLoginPassword && guardianEmail) {
    const account = await createAccount({
      email: guardianEmail.toLowerCase(),
      password: parentLoginPassword,
      fullName: guardianName,
      role: "parent",
      emailConfirmed: true,
      mustChangePassword: true,
    });
    await bestEffortParentGoTrueSignUp(guardianEmail.toLowerCase(), parentLoginPassword);
    if (instituteId) {
      await recordAuditEvent({
        instituteId,
        actorAccountId: me.accountId,
        action: "create",
        entityType: "account",
        entityId: String(account.id),
        summary: `Created a parent login for ${guardianName} (${guardianEmail.toLowerCase()})`,
        metadata: { from: "add-child", childId: String(child.id), relationship: guardianRelationship },
      });
    }
    loginOutcome = "created";
  }
  // The link itself is shared by both outcomes: an existing parent account is
  // attached to the new child exactly like a freshly minted one.
  if (loginOutcome && guardianEmail) {
    const loginEmail = guardianEmail.toLowerCase();
    const loginAccount =
      existingLogin ?? (await findAccountByEmail(loginEmail));
    if (loginAccount) {
      await linkFamily(String(loginAccount.id), String(child.id), guardianRelationship);
    }
    if (instituteId) {
      // KID-142-style sibling auto-link: a parent carrying this email on other
      // children in the same center also gains access to the new child.
      try {
        const { linkSiblingsByParentEmail } = await import("@/lib/store");
        if (loginAccount) {
          await linkSiblingsByParentEmail(String(loginAccount.id), loginEmail, String(instituteId), String(child.id));
        }
      } catch (err) {
        console.error(
          `KID-733 addChild: sibling auto-link failed for ${loginEmail}:`,
          err instanceof Error ? err.message : err
        );
      }
    }
  }
  // KID-477: child enrollment (the create + guardian contact) is one audit
  // row — the child's own name, never the guardian's contact details.
  if (instituteId) {
    await recordAuditEvent({
      instituteId,
      actorAccountId: me.accountId,
      action: "create",
      entityType: "child",
      entityId: String(child.id),
      summary: `Enrolled ${String(child.first_name)} ${String(child.last_name)}`.trim(),
      metadata: { room: roomId ?? null },
    });
  }
  redirect(
    loginOutcome
      ? `/portal/children/${child.id}?parent=${loginOutcome}&email=${encodeURIComponent(guardianEmail.toLowerCase())}`
      : `/portal/children/${child.id}`
  );
}

export async function addStaffAction(formData: FormData) {
  await requireAdmin("staff");
  await ensureSchema();
  const instituteId = await firstInstituteId();
  const me = await authAccount();
  const fullName = String(formData.get("fullName") ?? "").trim();
  // KID-2566: the Add-Staff form no longer offers "Carer"; the staff-row job
  // title defaults to the plain "staff" label (the linked ACCOUNT role is
  // always derived through accountRoleForStaffRole, so it is staff or admin).
  const role = String(formData.get("role") ?? "staff");
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const passwordInput = String(formData.get("password") ?? "").trim();
  const password = passwordInput || genTempPassword();

  const staff = await createStaff({
    instituteId,
    fullName,
    role,
    roomIds: formData.getAll("roomIds").map(String),
  });
  // KID-477: a new staff record joins the audit trail (name + role only —
  // never the generated password or the contact details).
  if (instituteId && staff) {
    await recordAuditEvent({
      instituteId,
      actorAccountId: me.accountId,
      action: "create",
      entityType: "staff",
      entityId: String(staff.id),
      summary: `Added ${fullName} as ${role}`.trim(),
    });
  }

  // #14: staff must be able to log in. When an email is supplied we create a
  // linked portal account (email + password) and record staff_id on the
  // account. The admin shares the credentials; staff can change the password
  // later via "Forgot password".
  if (email && !(await findAccountByEmail(email))) {
    // KID-495: this password is a temporary credential the admin shares
    // out-of-band, so the flag makes account settings prompt for a change.
    // KID-2531: the staff row role and the account role must agree. Every
    // isAdminRole(session.role) gate reads the ACCOUNT role, so a UI-created
    // admin used to land as a plain staff account and lose admin surfaces.
    const staffAccount = await createAccount({
      email,
      password,
      fullName,
      role: accountRoleForStaffRole(role),
      mustChangePassword: true,
    });
    await queryRun("UPDATE account SET staff_id = ? WHERE email = ?", staff.id, email);
    await syncChatwootContactForAccount(String(staffAccount.id));
    // Best-effort GoTrue identity so the reset-password email flow works later.
    if (supabaseConfigured()) {
      try {
        await getSupabase().auth.signUp({
          email,
          password,
          options: { emailRedirectTo: `${await publicOrigin(await requestOrigin())}/auth/confirm` },
        });
        console.log(`KID-111 staffInvite: GoTrue identity created for staff ${email}`);
      } catch (err) {
        // KID-111: never fail silently — the app-side account still works, but
        // the failure is logged so missing staff invite/reset emails are visible.
        console.error(`KID-111 staffInvite: GoTrue signUp failed for staff ${email}:`, err instanceof Error ? err.message : err);
      }
    }
  }

  redirect(`/portal/staff?added=1&email=${encodeURIComponent(email)}`);
}

// KID-171 (D2): give a staff record that already exists a portal login.
//
// `addStaffAction` can only ever create a *new* staff record, so a centre whose
// staff were added without an email had no way to reach parent→daycare messaging
// from the UI. `classroomStaffForParent` needs account → staff → staff_room, so a
// staff row with no login is invisible to every parent, and the only repair was a
// direct database write. Production 2026-10-03: every staff row on /portal/staff
// read "No login yet", so parent→daycare messaging was unavailable deployment-wide.
//
// This links a login to the existing staff record instead of duplicating the
// person. Classrooms stay where they are — the staff profile's existing editor
// owns room assignment. The password is required rather than generated, so no
// credential ever travels back through a redirect URL.
export async function linkStaffLoginAction(formData: FormData) {
  await requireAdmin("staff");
  await ensureSchema();
  const instituteId = await firstInstituteId();
  const staffId = String(formData.get("staffId") ?? "").trim();
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const passwordInput = String(formData.get("password") ?? "").trim();
  const back = staffId ? `/portal/staff/${staffId}` : "/portal/staff";

  if (!staffId || !instituteId) redirect(`/portal/staff?error=link`);
  if (!isValidInviteEmail(email)) redirect(`${back}?error=email`);

  // Authorize the resource, not just the role: the staff record must belong to
  // this institute, so a forged id from another centre cannot be linked.
  const staff = await queryGet("SELECT id, full_name FROM staff WHERE id = ? AND institute_id = ?", staffId, String(instituteId));
  if (!staff) redirect(`${back}?error=notfound`);

  const existing = await findAccountByEmail(email);
  if (existing) {
    // `findAccountByEmail` selects without `staff_id`, so read the link
    // explicitly — reading it off that row would silently pass every check and
    // let this action re-point an account that belongs to another staff record.
    const linked = await queryGet("SELECT staff_id FROM account WHERE id = ?", String(existing.id));
    // Never move a person's access between staff records: if this email already
    // belongs to a different staff member, say so instead of hijacking it.
    if (linked?.staff_id && String(linked.staff_id) !== staffId) {
      redirect(`${back}?error=belongs`);
    }
    if (String(linked?.staff_id ?? "") !== staffId) {
      await queryRun("UPDATE account SET staff_id = ? WHERE id = ?", staffId, String(existing.id));
    }
    await queryRun("UPDATE staff SET email = ? WHERE id = ?", email, staffId);
    await syncChatwootContactForAccount(String(existing.id));
    redirect(`${back}?linked=1&existing=1`);
  }

  const password = passwordInput;
  if (password.length < 8) redirect(`${back}?error=password`);
  const account = await createAccount({
    email,
    password,
    fullName: String(staff.full_name ?? ""),
    role: "staff",
    // KID-495: the admin-chosen password is shared out-of-band too.
    mustChangePassword: true,
  });
  await queryRun("UPDATE account SET staff_id = ? WHERE id = ?", staffId, String(account.id));
  await queryRun("UPDATE staff SET email = ? WHERE id = ?", email, staffId);
  await syncChatwootContactForAccount(String(account.id));
  // Best-effort GoTrue identity, same channel as addStaffAction, so the
  // reset-password email flow works later. A failure must not roll back the
  // app-side account — log it loudly instead.
  if (supabaseConfigured()) {
    try {
      await getSupabase().auth.signUp({
        email,
        password,
        options: { emailRedirectTo: `${await publicOrigin(await requestOrigin())}/auth/confirm` },
      });
    } catch (err) {
      console.error(
        `KID-171 linkStaffLogin: GoTrue signUp failed for staff ${email}:`,
        err instanceof Error ? err.message : err
      );
    }
  }

  redirect(`${back}?linked=1`);
}

function genTempPassword(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  let out = "";
  for (let i = 0; i < 12; i++) out += alphabet[Math.floor(Math.random() * alphabet.length)];
  return out;
}

// KID-733: shared GoTrue signUp tail of every temp-password parent creation
// (the Add-a-child login flow). A failure must never roll back the app-side
// account (logged, not silent) — the app-side hash already signs the parent in.
async function bestEffortParentGoTrueSignUp(email: string, password: string): Promise<void> {
  if (!supabaseConfigured()) return;
  try {
    await getSupabase().auth.signUp({
      email,
      password,
      options: { emailRedirectTo: `${await publicOrigin(await requestOrigin())}/auth/confirm` },
    });
  } catch (err) {
    console.error(
      `KID-733 parent temp login: GoTrue signUp failed for ${email}:`,
      err instanceof Error ? err.message : err
    );
  }
}

// KID-495: change-password for every signed-in surface (staff/admin and
// parent). Verifies the CURRENT password against the app hash, enforces a
// minimum of 8 characters, updates the Supabase GoTrue password when the
// account holds a GoTrue identity, and ALWAYS rewrites the app-side
// account.password_hash (that hash is what login falls back to). Success also
// clears must_change_password so the temp-password banner disappears.
export async function changePasswordAction(formData: FormData) {
  await ensureSchema();
  // Account security stays available in read-only mode.
  const me = await authAccount({ allowReadOnly: true });
  const account = await getAccount(me.accountId);
  if (!account) redirect("/login");

  const current = String(formData.get("currentPassword") ?? "");
  const next = String(formData.get("newPassword") ?? "");
  const confirm = String(formData.get("confirmPassword") ?? "");
  // KID-2439: a flagged account changes the password on the forced screen, so
  // status feedback returns there (the role settings page would bounce back).
  const mustChange = mustChangePasswordFor(account);
  const back = mustChange ? "/change-password" : me.role === "parent" ? "/child/settings" : "/portal/account";

  if (next.length < 8) redirect(`${back}?pw=short`);
  if (next !== confirm) redirect(`${back}?pw=mismatch`);
  if (!current || !verifyPassword(current, account.password_hash)) redirect(`${back}?pw=wrong`);
  // KID-2439: the replacement must actually change the credential — reusing
  // the temporary password clears the flag but defeats the forced rotation.
  if (next === current || verifyPassword(next, account.password_hash)) redirect(`${back}?pw=same`);

  // GoTrue side (existence-gated, non-blocking): the signInWithPassword call
  // proves the CURRENT password against GoTrue and establishes the session
  // updateUser needs. A GoTrue failure never aborts the change — the app-side
  // hash is the login fallback, and the failure is logged loudly so a stale
  // GoTrue password is visible instead of silent.
  if (supabaseConfigured() && account.auth_user_id) {
    try {
      const { data, error } = await getSupabase().auth.signInWithPassword({
        email: account.email,
        password: current,
      });
      if (error || !data.user) {
        console.error(
          `KID-495 changePassword: GoTrue sign-in failed for ${account.email} — updating the app-side hash only:`,
          error instanceof Error ? error.message : error ?? new Error("no user")
        );
      } else {
        const { error: updateError } = await getSupabase().auth.updateUser({ password: next });
        if (updateError) {
          console.error(
            `KID-495 changePassword: GoTrue password update failed for ${account.email} — updating the app-side hash only:`,
            updateError.message
          );
        }
      }
    } catch (err) {
      console.error(
        `KID-495 changePassword: GoTrue call threw for ${account.email} — updating the app-side hash only:`,
        err instanceof Error ? err.message : err
      );
    }
  }

  await updateAccountPassword(account.id, next);
  redirect(`${back}?pw=changed`);
}

// KID-495: after /reset-password updates the password in Supabase GoTrue, the
// verified client passes the reset session's access token so the server can
// project the same change onto the app-side account.password_hash (login
// falls back to that hash). Unauthenticated calls are rejected: only a
// Supabase access token that verifies NOW and belongs to exactly this email
// authorizes the write.
export async function syncAppPasswordAfterResetAction(email: string, password: string, accessToken: string) {
  if (!supabaseConfigured()) return { ok: false as const, reason: "not-configured" };
  const cleanEmail = String(email ?? "").trim().toLowerCase();
  if (!isValidInviteEmail(cleanEmail) || !password || !accessToken) {
    return { ok: false as const, reason: "missing-input" };
  }
  const { data, error } = await getSupabase().auth.getUser(String(accessToken));
  if (error || !data.user || String(data.user.email ?? "").toLowerCase() !== cleanEmail) {
    console.error(
      "KID-495 reset-sync: reset token did not verify against GoTrue for the submitted email; app-side hash left unchanged."
    );
    return { ok: false as const, reason: "unverified" };
  }
  const account = await findAccountByEmail(cleanEmail);
  if (!account) return { ok: false as const, reason: "no-account" };
  await updateAccountPassword(account.id, password);
  return { ok: true as const };
}

export async function addRoomAction(formData: FormData) {
  await requireAdmin("rooms");
  await ensureSchema();
  const instituteId = await firstInstituteId();
  const me = await authAccount();
  let room: Awaited<ReturnType<typeof createRoom>>;
  try {
    room = await createRoom(
      String(instituteId),
      String(formData.get("name") ?? ""),
      Number(formData.get("capacity")) || undefined,
      String(formData.get("colour") ?? "") || undefined
    );
  } catch (err) {
    // KID-2552: Demo centers get one room (pricing plan v3 section 2). The
    // banner names the limit and the upgrade path; nothing was written.
    if (err instanceof PlanLimitError) redirect(`/portal/rooms?error=${err.code}`);
    throw err;
  }
  // KID-477: rooms are settings on the trail.
  if (instituteId && room) {
    await recordAuditEvent({
      instituteId,
      actorAccountId: me.accountId,
      action: "create",
      entityType: "room",
      entityId: String(room.id),
      summary: `Created the classroom “${String(formData.get("name") ?? "")}”`,
    });
  }
  redirect("/portal/rooms");
}

// #6 room settings: name / colour / capacity.
export async function updateRoomAction(formData: FormData) {
  const me = await requireAdmin("rooms");
  await ensureSchema();
  const roomId = String(formData.get("roomId") ?? "");
  // KID-372: the admin gate alone let an admin EDIT another center's room by
  // raw id — the room must belong to the request tenant.
  if (roomId) await assertInstituteOwned(me, "room", roomId, "institute_id");
  const capacityRaw = String(formData.get("capacity") ?? "").trim();
  const room = await getRoom(roomId);
  await updateRoom(roomId, {
    name: String(formData.get("name") ?? ""),
    colour: String(formData.get("colour") ?? ""),
    capacity: capacityRaw ? Number(capacityRaw) : null,
  });
  // KID-477: settings edits are attributed.
  if (room) {
    await recordAuditEvent({
      instituteId: String(room.institute_id ?? ""),
      actorAccountId: me.accountId,
      action: "update",
      entityType: "room",
      entityId: roomId,
      summary: `Updated the classroom “${String(formData.get("name") ?? room.name ?? "")}”`,
    });
  }
  redirect(`/portal/rooms/${roomId}`);
}

// KID-2481: room photo upload. Admin-only (the same gate that edits a room),
// and the room must belong to the request tenant before any write.
export async function uploadRoomPhotoAction(formData: FormData) {
  await ensureSchema();
  const me = await requireAdmin("rooms");
  if (!(await throttle("upload", RATE_LIMIT_RULES.uploadAccount, me.accountId)).ok) {
    throttledRedirect();
  }
  const roomId = String(formData.get("roomId") ?? "");
  if (!roomId) redirect("/portal/rooms");
  await assertInstituteOwned(me, "room", roomId, "institute_id");
  const room = await getRoom(roomId);
  if (!room) redirect("/portal/rooms");
  const instituteId = String(room.institute_id ?? "");
  const photoBack = `/portal/rooms/${roomId}`;

  // KID-2453: presigned direct upload first (the REF is re-verified by
  // takeUploadedRef); the multipart file stays the fallback.
  const presignedPhoto = await finalizeUploadedRef(formData, {
    purpose: "photo",
    instituteId,
    field: "fileRef",
    actor: { accountId: me.accountId, role: me.role },
    entityType: "room",
    entityId: roomId,
  });
  let file: File | null = null;
  let photoPath = "";
  if (!presignedPhoto.ok) {
    file = formData.get("file") as File | null;
    if (!file || file.size === 0) redirect(`${photoBack}?error=photoType`);
    // The same cap as child/staff avatars (KID-2450/2481).
    const photo = validatePhotoFile(file);
    if (!photo.ok) {
      redirect(`${photoBack}?error=${photo.code === "size" ? "photoSize" : "photoType"}`);
    }
    photoPath = `photos/${instituteId}/room/${roomId}/photo-${Date.now()}.${photo.ext}`;
  }

  if (storageAdminConfigured()) {
    let storedRef: string | null = presignedPhoto.ok ? presignedPhoto.ref : null;
    if (!storedRef && file) {
      const uploaded = await uploadPrivateObject(photoPath, file, file.type);
      if (!uploaded.error) storedRef = uploaded.ref;
    }
    if (storedRef) {
      await updateRoomPhoto(roomId, storedRef);
      await recordAuditEvent({
        instituteId,
        actorAccountId: me.accountId,
        action: "update",
        entityType: "room",
        entityId: roomId,
        summary: `Changed the photo for the classroom “${String(room.name ?? "")}”`,
      });
    }
  }
  redirect(photoBack);
}

// KID-2481: remove a room photo so the room falls back to its colour dot.
export async function removeRoomPhotoAction(formData: FormData) {
  await ensureSchema();
  const me = await requireAdmin("rooms");
  const roomId = String(formData.get("roomId") ?? "");
  if (!roomId) redirect("/portal/rooms");
  await assertInstituteOwned(me, "room", roomId, "institute_id");
  const room = await getRoom(roomId);
  if (room) {
    await updateRoomPhoto(roomId, null);
    await recordAuditEvent({
      instituteId: String(room.institute_id ?? ""),
      actorAccountId: me.accountId,
      action: "update",
      entityType: "room",
      entityId: roomId,
      summary: `Removed the photo for the classroom “${String(room.name ?? "")}”`,
    });
  }
  redirect(`/portal/rooms/${roomId}`);
}

// #5b child status log: one timestamped entry per interaction, multiple per day.
export async function saveChildStatusAction(formData: FormData) {
  const me = await authAccount();
  await ensureSchema();
  const childId = String(formData.get("childId") ?? "");
  if (childId) await assertChildInScope(childId, me);
  const kind = String(formData.get("kind") ?? "").trim();
  const value = String(formData.get("value") ?? "").trim();
  const recordedAt = String(formData.get("recordedAt") ?? "").trim();
  // KID-2590: the daily-page client panel asks for an inline result so the
  // status log updates in place instead of reloading the whole child profile.
  const inline = String(formData.get("inline") ?? "") === "1";
  // KID-472 item 4: stay on the daily tab of the date the staff member was
  // viewing (status logging itself stays today-anchored, "logged instantly").
  // KID-536: the fallback is the same UTC todayIso() as every other surface.
  const dailyHref = `/portal/children/${childId}?tab=daily&date=${encodeURIComponent(
    configuredReportDate(formData.get("statusDate"), todayIso())
  )}`;
  let created: Record<string, unknown> | undefined;
  if (childId && kind && value) {
    try {
      created = await logChildStatus({
        childId,
        kind,
        value,
        note: String(formData.get("note") ?? "").trim() || undefined,
        accountId: me.accountId,
        recordedAt: recordedAt || undefined,
      });
    } catch (err) {
      // KID-2454: the server guard rejects a duplicate "fell asleep" or an
      // accidental double-tap. Send the staff member back to the same daily
      // view with a visible reason instead of silently dropping the submit.
      if (err instanceof ChildStatusGuardError) {
        const code =
          err.reason === "sleep-state"
            ? "sleep_state"
            : err.reason === "no-sleep"
              ? "no_sleep"
              : err.reason === "not-checked-in"
                ? "not_checked_in"
                : err.reason === "checked-out"
                  ? "checked_out"
                  : "duplicate";
        if (inline) return { ok: false as const, error: code };
        redirect(`${dailyHref}&error=${code}`);
      }
      throw err;
    }
  }
  if (inline) {
    if (!created) return { ok: false as const, error: "invalid" as const };
    const actor = await queryGet("SELECT full_name FROM account WHERE id = ?", me.accountId);
    return {
      ok: true as const,
      entry: {
        id: String(created.id),
        kind: String(created.kind),
        value: String(created.value),
        note: created.note == null ? null : String(created.note),
        recorded_by_name: actor?.full_name ? String(actor.full_name) : null,
        recorded_at: String(created.recorded_at),
        canDelete: isAdminRole(me.role) || me.role === "staff",
      },
    };
  }
  redirect(dailyHref);
}

// KID-2549: a mistaken status entry can be removed, but never edited (delete
// then log again). Owner/admin remove any entry; a teacher (account role
// "staff") removes only their own entries from the current center-local day; a
// caregiver ("carer") and every other role are refused. Every delete writes an
// audit_event row before the hard delete.
export async function deleteChildStatusAction(formData: FormData) {
  const me = await authAccount();
  await ensureSchema();
  const childId = String(formData.get("childId") ?? "");
  const statusId = String(formData.get("statusId") ?? "");
  const dailyHref = `/portal/children/${childId}?tab=daily&date=${encodeURIComponent(
    configuredReportDate(formData.get("statusDate"), todayIso())
  )}`;
  // KID-2590: inline delete removes the row from the client list without a
  // redirect back to the daily tab; legacy callers keep the redirect.
  const inline = String(formData.get("inline") ?? "") === "1";
  if (!childId || !statusId) {
    if (inline) return { ok: false as const, error: "invalid" as const };
    redirect(dailyHref);
  }
  await assertChildInScope(childId, me);

  const entry = await queryGet(
    "SELECT id, child_id, kind, value, recorded_by_account_id, recorded_at FROM child_status WHERE id = ? AND child_id = ?",
    statusId,
    childId
  );
  if (!entry) {
    if (inline) return { ok: false as const, error: "invalid" as const };
    redirect(dailyHref);
  }

  const child = await getChild(childId);
  const instituteId = String(child?.institute_id ?? "");
  const { getCenterSchedule } = await import("@/lib/store");
  const timeZone = instituteId ? (await getCenterSchedule(instituteId)).timeZone : undefined;
  const recordedAt = new Date(String(entry.recorded_at));
  const entryDay = timeZone ? zonedDateKey(recordedAt, timeZone) : String(entry.recorded_at).slice(0, 10);
  const currentDay = timeZone ? zonedDateKey(new Date(), timeZone) : todayIso();

  const allowed =
    isAdminRole(me.role) ||
    (me.role === "staff" &&
      String(entry.recorded_by_account_id ?? "") === me.accountId &&
      entryDay === currentDay);
  if (!allowed) {
    if (inline) return { ok: false as const, error: "delete_forbidden" as const };
    redirect(`${dailyHref}&error=delete_forbidden`);
  }

  await queryRun("DELETE FROM child_status WHERE id = ? AND child_id = ?", statusId, childId);
  await recordAuditEvent({
    instituteId,
    actorAccountId: me.accountId,
    action: "delete",
    entityType: "child_status",
    entityId: statusId,
    summary: `Deleted a ${String(entry.kind)} status entry`,
    metadata: {
      childId,
      day: entryDay,
      kind: String(entry.kind),
      value: String(entry.value),
      recordedByAccountId: entry.recorded_by_account_id ?? null,
    },
  });
  if (inline) return { ok: true as const, deletedId: statusId };
  redirect(`${dailyHref}&deleted=1`);
}

// KID-2553: a mistaken attendance record can be removed. The permission ladder
// matches KID-2549 status deletes, with one extra restriction: a teacher may
// only remove their own MANUAL row from the current center-local day, never a
// bus or auto-end-of-day row. Owner/admin remove any row; caregiver is refused.
// Every successful delete writes an audit_event row before the hard delete, and
// the roster state follows naturally from the remaining rows.
export async function deleteCheckInRecordAction(formData: FormData) {
  const me = await authAccount();
  const inline = String(formData.get("inline") ?? "") === "1";
  await ensureSchema();
  const childId = String(formData.get("childId") ?? "");
  const attendanceId = String(formData.get("attendanceId") ?? "");
  const dailyHref = `/portal/children/${childId}?tab=daily&date=${encodeURIComponent(
    configuredReportDate(formData.get("day"), todayIso())
  )}`;
  if (!childId || !attendanceId) {
    if (inline) return { ok: false as const, error: "invalid" as const };
    redirect(dailyHref);
  }
  await assertChildInScope(childId, me);

  const entry = await queryGet(
    "SELECT id, child_id, account_id, type, source, recorded_at FROM check_in WHERE id = ? AND child_id = ?",
    attendanceId,
    childId
  );
  if (!entry) {
    if (inline) return { ok: false as const, error: "invalid" as const };
    redirect(dailyHref);
  }

  const child = await getChild(childId);
  const instituteId = String(child?.institute_id ?? "");
  const { getCenterSchedule, attendanceHistoryForChild } = await import("@/lib/store");
  const timeZone = instituteId ? (await getCenterSchedule(instituteId)).timeZone : undefined;
  const recordedAt = new Date(String(entry.recorded_at));
  const entryDay = timeZone
    ? zonedDateKey(recordedAt, timeZone)
    : String(entry.recorded_at).slice(0, 10);
  const currentDay = timeZone ? zonedDateKey(new Date(), timeZone) : todayIso();

  const { canDeleteAttendanceRecord } = await import("@/lib/attendance-permissions");
  const allowed = canDeleteAttendanceRecord({
    role: me.role,
    accountId: me.accountId,
    record: entry,
    centerToday: currentDay,
    timeZone,
  });
  if (!allowed) {
    if (inline) return { ok: false as const, error: "forbidden" as const };
    redirect(`${dailyHref}&error=attendance_delete_forbidden`);
  }

  // KID-2549 follow-up (founder review): deleting a check-in that a later
  // check-out depends on would leave an orphan "out" for the day (the roster
  // would show a child checked out who was never checked in). Refuse that
  // delete; the check-out must be removed first, then the check-in. Deleting
  // an "out" is always structurally safe because it reopens the child.
  if (String(entry.type) === "in") {
    const history = await attendanceHistoryForChild(childId, {
      from: entryDay,
      to: entryDay,
      limit: 500,
    });
    const index = history.findIndex((row) => String(row.id) === attendanceId);
    const newer =
      index >= 0
        ? history.slice(0, index)
        : history.filter((row) => String(row.recorded_at) > String(entry.recorded_at));
    if (newer.some((row) => String(row.type) === "out")) {
      if (inline) return { ok: false as const, error: "dependent" as const };
      redirect(`${dailyHref}&error=attendance_delete_dependent`);
    }
  }

  await queryRun("DELETE FROM check_in WHERE id = ? AND child_id = ?", attendanceId, childId);
  await recordAuditEvent({
    instituteId,
    actorAccountId: me.accountId,
    action: "delete",
    entityType: "attendance",
    entityId: attendanceId,
    summary: `Deleted a ${String(entry.type)} attendance record`,
    metadata: {
      childId,
      day: entryDay,
      source: String(entry.source ?? "manual"),
      direction: String(entry.type),
      recordedByAccountId: entry.account_id ?? null,
      recordedAt: String(entry.recorded_at),
    },
  });
  if (inline) return { ok: true as const, deletedId: attendanceId };
  redirect(`${dailyHref}&histDeleted=1`);
}

export async function addContactAction(formData: FormData) {
  const me = await authAccount();
  const childId = String(formData.get("childId") ?? "");
  if (childId) await assertChildInScope(childId, me);
  // KID-112: relationship is a required 4-option enum — reject free text.
  const relationship = String(formData.get("relationship") ?? "").trim();
  const { isContactRelationship } = await import("@/lib/contact-relationship");
  if (!isContactRelationship(relationship)) {
    // Stay on the family tab so the rejected form stays in front of the staff
    // member instead of a bare drop back to the first tab (KID-180).
    redirect(`/portal/children/${childId}?tab=family&error=relationship`);
  }
  const email = String(formData.get("email") ?? "").trim();
  await addContact({
    childId,
    fullName: String(formData.get("fullName") ?? ""),
    relationship,
    phone: String(formData.get("phone") ?? ""),
    email,
    isPickup: formData.get("isPickup") === "on",
    isEmergency: formData.get("isEmergency") === "on",
  });
  // KID-180: adding a contact is adding a person the daycare must reach out
  // to, so an email-bearing contact invites its parent in the same action —
  // no separate "Send invite" click that history shows gets forgotten.
  // Invite sending stays admin-only, like every other invite surface: a
  // carer adding a pickup/emergency contact just saves the contact.
  const params = new URLSearchParams({ tab: "family" });
  if (email && isAdminRole(me.role)) {
    const outcome = await sendContactInvite({
      childId,
      email,
      relationship,
      adminAccountId: me.accountId,
      logTag: "KID-180 add contact",
    });
    params.set("email", email.toLowerCase());
    if (outcome.status !== "skipped") params.set("invite", outcome.status);
    if (outcome.status === "pending" || outcome.status === "failed") {
      params.set("inviteDetail", outcome.detail);
      if (outcome.activationUrl) params.set("activationUrl", outcome.activationUrl);
    }
  }
  // Land back on this child's family tab with the invite outcome, instead of
  // a bare redirect that reads as if the whole entry was lost.
  redirect(`/portal/children/${childId}?${params.toString()}`);
}

/** KID-142: edit an existing contact. The store layer re-runs the sibling
 *  auto-link after the write, so correcting a parent's email here immediately
 *  grants that account access to every child sharing the address.
 *  Admin-only, and scoped to the caller's classrooms.
 */
export async function updateContactAction(formData: FormData) {
  await requireAdmin();
  const me = await authAccount();
  const contactId = String(formData.get("contactId") ?? "").trim();
  if (!contactId) redirect("/portal/children?error=contact");

  const childId = String(formData.get("childId") ?? "").trim();
  if (childId) await assertChildInScope(childId, me);

  // KID-112: relationship is still a strict 4-option enum on edit.
  const relationship = String(formData.get("relationship") ?? "").trim();
  const { isContactRelationship } = await import("@/lib/contact-relationship");
  if (!isContactRelationship(relationship)) {
    redirect(`/portal/children/${childId}?error=relationship`);
  }

  const { updateContact } = await import("@/lib/store");
  const existing = await queryGet("SELECT child_id FROM contact WHERE id = ?", contactId);
  if (!existing) redirect(`/portal/children/${childId}?error=contact`);
  // Authorize against the contact's real child, not a caller-supplied one.
  await assertChildInScope(String(existing.child_id), me);

  await updateContact(contactId, {
    fullName: String(formData.get("fullName") ?? "").trim(),
    relationship,
    phone: String(formData.get("phone") ?? ""),
    email: String(formData.get("email") ?? "").trim(),
    isPickup: formData.get("isPickup") === "on",
    isEmergency: formData.get("isEmergency") === "on",
  });
  redirect(`/portal/children/${String(existing.child_id)}`);
}

// KID-111: resend a pending parent invite — the activation path for existing
// unactivated parents. If the parent already registered but never confirmed,
// prefer the GoTrue confirmation resend; otherwise re-attempt invite delivery.
// Always bumps resend_count and logs the outcome. Returns a result object
// (no redirect) so both form and client-component callers can render feedback.
export async function resendParentInviteAction(formData: FormData) {
  await ensureSchema();
  const me = await authAccount();
  if (!isAdminRole(me.role)) return { error: await gateMessage("act.onlyAdminsResendInvites", null) };
  const inviteId = String(formData.get("inviteId") ?? "").trim();
  const invite = inviteId ? await getInviteById(inviteId) : undefined;
  if (!invite) return { error: await gateMessage("act.inviteRowNotFound", null) };
  if (String(invite.status ?? "pending") !== "pending") return { error: await gateMessage("act.inviteAlreadyUsed", null) };
  const email = String(invite.email ?? "").trim().toLowerCase();
  // KID-111 + KID-113: share the resend rate limit and audit log so invite
  // resends and account resends have one trail and one budget.
  const {
    decideRateLimit,
    countRecentResendsForEmail,
    countRecentResendsForAdmin,
    logResendAttempt,
  } = await import("@/lib/activation");
  const [recentForEmail, recentForAdmin] = await Promise.all([
    countRecentResendsForEmail(email),
    countRecentResendsForAdmin(me.accountId),
  ]);
  const decision = decideRateLimit(recentForEmail, recentForAdmin);
  if (decision.limited) {
    const { recordInviteEmailAttempt } = await import("@/lib/invite-email");
    await recordInviteEmailAttempt({ inviteId: String(invite.id), ok: false, error: decision.reason, isResend: true });
    await logResendAttempt({
      targetEmail: email,
      adminAccountId: me.accountId,
      channel: "invite",
      status: "rate_limited",
      detail: decision.reason,
    });
    return { error: decision.reason };
  }

  // Registered-but-unconfirmed parent: resend the GoTrue confirmation email.
  if (supabaseConfigured()) {
    const account = await findAccountByEmail(email);
    if (account && !emailConfirmedFor(account)) {
      const { error } = await getSupabase().auth.resend({ type: "signup", email });
      const { recordInviteEmailAttempt } = await import("@/lib/invite-email");
      if (!error) {
        console.log(`KID-111 resendInvite: GoTrue confirm email resent to ${email} (invite ${String(invite.id)})`);
        await recordInviteEmailAttempt({ inviteId: String(invite.id), ok: true, isResend: true });
        await logResendAttempt({
          targetEmail: email,
          adminAccountId: me.accountId,
          channel: "supabase",
          status: "sent",
          detail: `invite ${String(invite.id)} resend via signup confirm.`,
        });
        return { ok: true as const };
      }
      console.error(`KID-111 resendInvite: GoTrue resend failed for ${email}:`, error.message);
      // Fall through to the invite-delivery attempt below; the failure is
      // recorded there along with the recovery outcome.
    }
  }

  // KID-119: parent devices fetch this link, so use the public host.
  const origin = await publicOrigin(await requestOrigin());
  const parentName = await contactNameForInvite(
    invite.child_id ? String(invite.child_id) : null,
    email
  );
  const result = await sendParentInviteEmail(invite, {
    origin,
    isResend: true,
    prefill: { email, name: parentName },
  });
  await logResendAttempt({
    targetEmail: email,
    adminAccountId: me.accountId,
    channel: result.status === "sent" ? "supabase-admin-invite" : "invite",
    status: result.status === "sent" ? "sent" : "failed",
    detail: `invite ${String(invite.id)} resend: ${result.detail}`,
  });
  if (result.status === "sent") return { ok: true as const };
  return {
    error: result.activationUrl
      ? `${result.detail} Manual link: ${result.activationUrl}`
      : result.detail,
  };
}

// KID-115: one-click invite send from the child-detail family tab. Creates a
// pending invite with a server-generated code for a contact email and sends
// it through the admin-invite channel — no navigation, no manual code entry.
// Returns a result object so the button confirms inline like the resend
// buttons. Logs every attempt on the invite row + activation_resend_log.
export async function sendInviteForContactAction(formData: FormData) {
  await ensureSchema();
  const me = await authAccount();
  if (!isAdminRole(me.role)) return { error: await gateMessage("act.onlyAdminsSendInvites", null) };
  // KID-1178/F-06: admin invite-mail budget (resendParentInviteAction's
  // resends already ride the KID-111 decideRateLimit trail).
  if (!(await throttle("invite", RATE_LIMIT_RULES.inviteAccount, me.accountId)).ok) {
    throttledRedirect();
  }
  const childId = String(formData.get("childId") ?? "").trim();
  if (!childId) return { error: await gateMessage("act.missingChild", null) };
  await assertChildInScope(childId, me);
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  // Normalize (never reject): stored contact relationships predate the
  // 4-role enum or may be blank — KID-115 showed "Unknown relationship"
  // blocking real parents. Legacy values map to the canonical role.
  const { normalizeLegacyRelationship } = await import("@/lib/contact-relationship");
  const relationship = normalizeLegacyRelationship(String(formData.get("relationship") ?? "parent"));

  // KID-180: delivery is decided in one shared place — same resend-or-create
  // logic, same account-existence guard (KID-135) — as the Add-contact
  // auto-send. Only the result presentation (inline button feedback) differs.
  const outcome = await sendContactInvite({
    childId,
    email,
    relationship,
    adminAccountId: me.accountId,
    logTag: "KID-115 contact send",
  });
  if (outcome.status === "sent" || outcome.status === "activated") return { ok: true as const };
  if (outcome.status === "pending") {
    return {
      error: outcome.activationUrl
        ? `Invite saved but no mail provider is configured. Manual link: ${outcome.activationUrl}`
        : outcome.detail,
    };
  }
  if (outcome.status === "skipped") return { error: outcome.detail };
  return {
    error: outcome.activationUrl
      ? `${outcome.detail} Manual link: ${outcome.activationUrl}`
      : outcome.detail,
  };
}

export async function saveBrandingAction(formData: FormData) {
  const me = await requireAdmin();
  await ensureSchema();
  const instituteId = await firstInstituteId();
  if (instituteId) {
    await updateInstitute(String(instituteId), {
      primary_color: String(formData.get("primaryColor") ?? "#3B82F6"),
      accent_color: String(formData.get("accentColor") ?? "#10B981"),
      font: String(formData.get("font") ?? "Inter"),
    });
    // KID-477: branding settings changes are attributed.
    await recordAuditEvent({
      instituteId,
      actorAccountId: me.accountId,
      action: "update",
      entityType: "institute_settings",
      entityId: instituteId,
      summary: "Updated the center branding",
      metadata: { primaryColor: String(formData.get("primaryColor") ?? ""), accentColor: String(formData.get("accentColor") ?? "") },
    });
  }
  const { clearBrandingCache } = await import("@/lib/theme");
  // KID-493: name/color saves purge the branding cache so the updated
  // name/logo/banner renders on the next navigation, not after the TTL window.
  clearBrandingCache();
  revalidatePath("/", "layout");
  redirect("/portal/settings");
}

export async function saveCenterDetailsAction(formData: FormData) {
  const me = await requireAdmin();
  await ensureSchema();
  const instituteId = await firstInstituteId();
  if (instituteId) {
    const patch: Record<string, unknown> = {};
    // KID-2486: the center name is owned by the platform view and is never
    // written from the center's own settings. A tampered `name` field is
    // ignored here (the stored institute.name stays the single source of
    // truth); `updateDaycareNameAction` is the only writer.
    const contact = String(formData.get("contact") ?? "").trim();
    const address = String(formData.get("address") ?? "").trim();
    patch.contact = contact || null;
    patch.address = address || null;
    // KID-489 item 1 (KID-490): the center's default currency. Only written
    // when the field is present so callers that predate it keep their shape;
    // the value is normalized against the central list (invalid → platform
    // default) so the stored column always holds a supported code.
    if (formData.get("defaultCurrency") !== null) {
      patch.default_currency = normalizeCurrency(formData.get("defaultCurrency"));
    }
    // KID-2437: the center's IANA timezone. Reject an unknown zone up front
    // instead of storing a value every working-hours comparison would fall
    // back on — the banner names the field and nothing else is saved.
    if (formData.get("timezone") !== null) {
      const timezone = String(formData.get("timezone") ?? "").trim();
      if (!isValidTimeZone(timezone)) redirect("/portal/settings?error=timezone");
      patch.timezone = timezone;
    }
    // KID-2570: the four parent toggles moved to Settings > Parents
    // (saveParentSettingsAction). This general save ignores a stale
    // allowParentCheckInout field so an old cached form cannot rewrite it.
    // KID-2503: premises geofence. Both coordinates are required together;
    // leaving both blank clears the fence (feature off). The radius accepts
    // exactly the three presets and defaults to 150 m. Any invalid value
    // rejects the whole save with a localized banner so a half-configured
    // fence never reaches the check-in path.
    if (formData.get("premisesLat") !== null || formData.get("premisesLng") !== null) {
      const lat = parseLatitude(formData.get("premisesLat"));
      const lng = parseLongitude(formData.get("premisesLng"));
      if (lat === undefined || lng === undefined) redirect("/portal/settings?error=geofence");
      if ((lat === null) !== (lng === null)) redirect("/portal/settings?error=geofence");
      patch.premises_lat = lat;
      patch.premises_lng = lng;
    }
    if (formData.get("geofenceRadius") !== null) {
      const rawRadius = formData.get("geofenceRadius");
      if (!isGeofenceRadius(rawRadius)) redirect("/portal/settings?error=geofence");
      patch.geofence_radius_m = Number(rawRadius);
    }
    // KID-489 item 2 (KID-491): the center's Instapay payment link. An
    // invalid value is rejected up front with a redirect back to a localized
    // banner — nothing (including the invalid URL) is stored.
    if (formData.get("instapayUrl") !== null) {
      const link = parsePaymentLink(formData.get("instapayUrl"));
      if (!link.ok) redirect("/portal/settings?error=instapay");
      patch.instapay_url = link.value;
    }
    await updateInstitute(String(instituteId), patch);
    // KID-477: center details changes are attributed.
    await recordAuditEvent({
      instituteId,
      actorAccountId: me.accountId,
      action: "update",
      entityType: "institute_settings",
      entityId: instituteId,
      summary: "Updated the center profile",
      metadata: {
        ...(patch.default_currency ? { defaultCurrency: String(patch.default_currency) } : {}),
        ...(patch.timezone ? { timezone: String(patch.timezone) } : {}),
      },
    });
  }
  redirect("/portal/settings");
}

// KID-2570: Settings > Parents. Four center-level toggles, all default ON.
// The form posts a hidden "0" plus a "1" checkbox for each field, so a save
// without the checkbox is an explicit OFF, never a silent keep-as-was — the
// same contract KID-1329 used. Enforcement lives in the write paths that can
// act for a parent (check-in/out, newsfeed tagging, child data, contacts).
export async function saveParentSettingsAction(formData: FormData) {
  const me = await requireAdmin(settingsSavePageKey("saveParentSettingsAction"));
  const inline = String(formData.get("inline") ?? "") === "1";
  await ensureSchema();
  const instituteId = await firstInstituteId();
  if (instituteId) {
    const on = (field: string) => (formData.getAll(field).includes("1") ? 1 : 0);
    const patch: Record<string, unknown> = {
      allow_parent_check_inout: on("allowParentCheckInout"),
      allow_parent_media_tagging: on("allowParentMediaTagging"),
      allow_parent_child_data: on("allowParentChildData"),
      allow_parent_child_contacts: on("allowParentChildContacts"),
    };
    await updateInstitute(String(instituteId), patch);
    await recordAuditEvent({
      instituteId,
      actorAccountId: me.accountId,
      action: "update",
      entityType: "institute_settings",
      entityId: instituteId,
      summary: "Updated the parent permissions",
      metadata: {
        checkInOut: patch.allow_parent_check_inout === 1,
        mediaTagging: patch.allow_parent_media_tagging === 1,
        childData: patch.allow_parent_child_data === 1,
        childContacts: patch.allow_parent_child_contacts === 1,
      },
    });
  }
  if (inline) return { ok: true as const };
  revalidatePath("/portal/settings/parents");
  redirect("/portal/settings/parents?saved=1");
}

// KID-55 item 3 / KID-58: per-day open/close editor persisted on the institute.
export async function saveWorkingHoursAction(formData: FormData) {
  const me = await requireAdmin("staff-hours");
  await ensureSchema();
  const instituteId = await firstInstituteId();
  if (!instituteId) return { ok: false, error: await gateMessage("act.noCenterConfigured", null) };
  const week: WorkingWeek = {};
  for (let day = 0; day <= 6; day++) {
    if (formData.get(`closed_${day}`) === "on") continue;
    const open = String(formData.get(`open_${day}`) ?? "").trim();
    const close = String(formData.get(`close_${day}`) ?? "").trim();
    if (open && close) week[String(day)] = { open, close };
  }
  await saveWorkingHours(String(instituteId), week);
  // KID-477: working-hours edits are attributed settings changes.
  await recordAuditEvent({
    instituteId,
    actorAccountId: me.accountId,
    action: "update",
    entityType: "institute_settings",
    entityId: instituteId,
    summary: "Updated the working hours",
    metadata: { openDays: Object.keys(week).length },
  });
  return { ok: true, days: Object.keys(week).length };
}

// KID-2569: Communication > Newsfeed settings. One center-wide switch that is
// the default for NEW posts; a poster can still override per post. The hidden
// "0" + checkbox "1" pattern makes an unchecked save an explicit OFF.
export async function saveNewsfeedSettingsAction(formData: FormData) {
  const me = await requireAdmin(settingsSavePageKey("saveNewsfeedSettingsAction"));
  const inline = String(formData.get("inline") ?? "") === "1";
  await ensureSchema();
  const instituteId = await firstInstituteId();
  if (!instituteId) redirect("/portal/dashboard");
  const enabled = formData.getAll("newsfeedCommentsEnabled").includes("1");
  await updateInstitute(String(instituteId), { newsfeed_comments_enabled: enabled ? 1 : 0 });
  await recordAuditEvent({
    instituteId,
    actorAccountId: me.accountId,
    action: "update",
    entityType: "institute_settings",
    entityId: instituteId,
    summary: "Updated the newsfeed comments setting",
    metadata: { newsfeedCommentsEnabled: enabled },
  });
  if (inline) return { ok: true as const };
  revalidatePath("/portal/settings/newsfeed");
  revalidatePath("/portal/newsfeed");
  redirect("/portal/settings/newsfeed?saved=1");
}

// KID-2569: Communication > Messenger settings — staff<->parent and
// staff<->staff messaging plus owner/admin monitoring. Defaults are ON, ON and
// OFF respectively; a save posts every field so the state is explicit.
export async function saveMessengerSettingsAction(formData: FormData) {
  const me = await requireAdmin(settingsSavePageKey("saveMessengerSettingsAction"));
  const inline = String(formData.get("inline") ?? "") === "1";
  await ensureSchema();
  const instituteId = await firstInstituteId();
  if (!instituteId) redirect("/portal/dashboard");
  const staffParent = formData.getAll("messagingStaffParentEnabled").includes("1");
  const staffStaff = formData.getAll("messagingStaffStaffEnabled").includes("1");
  const monitoring = formData.getAll("messagingMonitoringEnabled").includes("1");
  await updateInstitute(String(instituteId), {
    messaging_staff_parent_enabled: staffParent ? 1 : 0,
    messaging_staff_staff_enabled: staffStaff ? 1 : 0,
    messaging_monitoring_enabled: monitoring ? 1 : 0,
  });
  await recordAuditEvent({
    instituteId,
    actorAccountId: me.accountId,
    action: "update",
    entityType: "institute_settings",
    entityId: instituteId,
    summary: "Updated the messenger settings",
    metadata: {
      messagingStaffParentEnabled: staffParent,
      messagingStaffStaffEnabled: staffStaff,
      messagingMonitoringEnabled: monitoring,
    },
  });
  if (inline) return { ok: true as const };
  revalidatePath("/portal/settings/messenger");
  revalidatePath("/portal/messages");
  revalidatePath("/child/messages");
  redirect("/portal/settings/messenger?saved=1");
}

// KID-2568: create or edit one closing-day registry row (Center > Closings).
// Dates are inclusive ISO keys; a single day posts start == end. A classroom
// scope must carry a room of THIS institute; daycare scope clears the room.
// Create and edit fan out a notice to all parents + all staff and are
// attributed on the audit trail.
export async function saveClosingDayAction(formData: FormData) {
  const me = await requireAdmin(settingsSavePageKey("saveClosingDayAction"));
  await ensureSchema();
  const instituteId = await firstInstituteId();
  if (!instituteId) return { ok: false, error: await gateMessage("act.noCenterConfigured", null) };
  const base = "/portal/settings/closings";
  const scope = String(formData.get("scope") ?? "daycare").trim() === "classroom" ? "classroom" : "daycare";
  const roomId = String(formData.get("roomId") ?? "").trim();
  const startDate = String(formData.get("startDate") ?? "").trim();
  const endDate = String(formData.get("endDate") ?? "").trim() || startDate;
  const title = String(formData.get("title") ?? "").trim() || null;
  const note = String(formData.get("note") ?? "").trim() || null;
  if (!isIsoDate(startDate) || !isIsoDate(endDate) || endDate < startDate) redirect(`${base}?error=dates`);
  if (scope === "classroom") {
    const room = roomId ? await getRoom(roomId) : undefined;
    if (!room || String(room.institute_id ?? "") !== instituteId) redirect(`${base}?error=room`);
  }
  const patch = {
    scope: scope as "daycare" | "classroom",
    roomId: scope === "classroom" ? roomId : null,
    startDate,
    endDate,
    title,
    note,
  };
  const existingId = String(formData.get("id") ?? "").trim();
  if (existingId) {
    const existing = await getClosingDay(instituteId, existingId);
    if (!existing) redirect(`${base}?error=notfound`);
    await updateClosingDay(instituteId, existingId, patch);
    await notifyClosingDay(
      instituteId,
      {
        ...existing,
        ...patch,
        room_id: patch.roomId,
        start_date: patch.startDate,
        end_date: patch.endDate,
      },
      "updated"
    );
    await recordAuditEvent({
      instituteId,
      actorAccountId: me.accountId,
      action: "update",
      entityType: "closing_day",
      entityId: existingId,
      summary: "Updated a closing day",
      metadata: { scope, roomId: patch.roomId, startDate, endDate },
    });
  } else {
    const row = await createClosingDay({
      instituteId,
      ...patch,
      createdBy: me.accountId,
    });
    await notifyClosingDay(instituteId, row, "created");
    await recordAuditEvent({
      instituteId,
      actorAccountId: me.accountId,
      action: "create",
      entityType: "closing_day",
      entityId: String(row.id),
      summary: "Added a closing day",
      metadata: { scope, roomId: patch.roomId, startDate, endDate },
    });
  }
  revalidatePath(base);
  redirect(`${base}?saved=1`);
}

// KID-2568: cancel a registered closing day (remove) — the audit trail keeps
// the deletion attributed, and everyone gets a re-notice.
export async function cancelClosingDayAction(formData: FormData) {
  const me = await requireAdmin(settingsSavePageKey("cancelClosingDayAction"));
  await ensureSchema();
  const instituteId = await firstInstituteId();
  if (!instituteId) redirect("/portal/dashboard");
  const base = "/portal/settings/closings";
  const id = String(formData.get("id") ?? "").trim();
  const existing = id ? await getClosingDay(instituteId, id) : undefined;
  if (!existing) redirect(`${base}?error=notfound`);
  await deleteClosingDay(instituteId, id);
  await notifyClosingDay(instituteId, existing, "cancelled");
  await recordAuditEvent({
    instituteId,
    actorAccountId: me.accountId,
    action: "delete",
    entityType: "closing_day",
    entityId: id,
    summary: "Cancelled a closing day",
    metadata: {
      scope: String(existing.scope),
      roomId: existing.room_id ? String(existing.room_id) : null,
      startDate: String(existing.start_date),
      endDate: String(existing.end_date),
    },
  });
  revalidatePath(base);
  redirect(`${base}?cancelled=1`);
}

export async function submitContactAction(formData: FormData) {
  const name = String(formData.get("name") ?? "").trim();
  const email = String(formData.get("email") ?? "").trim();
  const phone = String(formData.get("phone") ?? "").trim();
  const role = String(formData.get("role") ?? "parent");
  const interest = String(formData.get("interest") ?? "demo");
  const message = String(formData.get("message") ?? "").trim();
  // KID-1178/F-06: the public contact form drives outbound mail — per-IP.
  if (!(await throttle("contact", RATE_LIMIT_RULES.contactIp, clientIpFrom(await headers()))).ok) {
    throttledRedirect();
  }

  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  if (!name || name.length > 120) redirect("/contact?error=name");
  if (!emailOk || email.length > 200) redirect("/contact?error=email");
  if (message.length > 2000) redirect("/contact?error=long");

  let saved: Awaited<ReturnType<typeof createContactRequest>> | null = null;
  try {
    await ensureSchema();
    saved = await createContactRequest({ name, email, phone, role, interest, message });
  } catch (err) {
    console.error("submitContactAction failed:", err);
    redirect("/contact?error=server");
  }
  // KID-238 / KID-2407 / KID-2564: the email notification channel to the
  // platform team is disabled — no mail goes out for public contact/demo
  // submissions (they are all recorded in the portal inbox above). The
  // notifier only logs the forwardable content; recording its skipped
  // outcome on the row (email_sent_at / email_error) keeps that observable.
  // Record + continue: the visitor's submission must never block or fail
  // here. The inner guard is belt-and-braces so a contract regression in
  // the notifier can never turn a saved request into a fake server error.
  try {
    const { notifyPlatformInbox } = await import("@/lib/contact-notify");
    const { recordContactMailAttempt } = await import("@/lib/store");
    const outcome = await notifyPlatformInbox(saved!);
    await recordContactMailAttempt(String(saved!.id), {
      ok: outcome.status === "sent",
      error: outcome.status === "sent" ? undefined : outcome.detail,
    });
  } catch (err) {
    console.error(`KID-2407: contact notification failed for request ${String(saved?.id)}:`, err);
  }
  redirect("/contact?sent=1");
}

// ---- T5 / M5 extra kept areas: server actions ----

function requireInstitute(): Promise<string> {
  return (async () => {
    await ensureSchema();
    return firstInstituteId();
  })();
}

export async function createEventAction(formData: FormData) {
  const me = await authAccount();
  const instituteId = await requireInstitute();
  if (instituteId) {
    // KID-2480 (founder rule): owners/admins may post center-wide or to any
    // class; teachers/caregivers may post only to their own classrooms.
    if (!canTargetWholeCenter(me.role) && me.role !== "staff") {
      redirect("/portal/events");
    }
    const isAdmin = canTargetWholeCenter(me.role);
    const allowedRoomIds = isAdmin
      ? null
      : (await scopedRoomIds(instituteId, me.accountId)) ?? [];
    const legacyClassroomId = String(formData.get("classroomId") ?? "").trim() || null;
    const hasAudienceFields =
      formData.get("recipientChannel") !== null ||
      formData.getAll("recipientRoomIds").length > 0 ||
      formData.getAll("childIds").length > 0;

    // KID-2482: the composer uses the classroom-aware recipients picker on the
    // standalone Events page and on Activities. Resolve the same audience the
    // newsfeed uses, then write one event per targeted classroom (or a single
    // centre-wide event). A teacher can never reach the centre channel.
    const audience = hasAudienceFields
      ? await resolveRecipientAudience(formData, me, instituteId)
      : null;
    // null = whole center; a room id = that classroom.
    const eventTargets: (string | null)[] = [];

    if (audience) {
      if (audience.channel === "center") {
        eventTargets.push(null);
      } else if (audience.channel === "rooms") {
        if (audience.roomIds.length === 0) redirect("/portal/events?error=eventClass");
        eventTargets.push(...audience.roomIds);
      } else if (audience.channel === "children") {
        // Keep the event itself classroom-scoped: derive the picked children's
        // rooms so a targeted child never turns into a centre-wide event.
        const { listChildren } = await import("@/lib/store");
        const wanted = new Set(audience.childIds);
        const rooms = new Set<string>();
        for (const child of await listChildren(instituteId)) {
          if (wanted.has(String(child.id)) && child.room_id) rooms.add(String(child.room_id));
        }
        if (rooms.size === 0) {
          if (!isAdmin) redirect("/portal/events?error=eventClass");
          eventTargets.push(null);
        } else {
          eventTargets.push(...Array.from(rooms));
        }
      } else {
        // Nothing picked. Admins keep the old centre-wide default; staff must
        // pick one of their classrooms.
        if (!isAdmin) redirect("/portal/events?error=eventClass");
        eventTargets.push(null);
      }
    } else if (legacyClassroomId) {
      // Back-compat with the old single-class form/API.
      await assertInstituteOwned(me, "room", legacyClassroomId, "institute_id");
      if (!canTargetClassroom(me.role, allowedRoomIds, legacyClassroomId)) {
        redirect("/portal/events?error=eventClass");
      }
      eventTargets.push(legacyClassroomId);
    } else {
      if (!isAdmin) redirect("/portal/events?error=eventClass");
      eventTargets.push(null);
    }

    for (const classroomId of eventTargets) {
      if (classroomId) await assertInstituteOwned(me, "room", classroomId, "institute_id");
      const event = await createEvent({
        instituteId,
        title: String(formData.get("title") ?? ""),
        eventDate: String(formData.get("eventDate") ?? ""),
        startTime: String(formData.get("startTime") ?? "") || undefined,
        endTime: String(formData.get("endTime") ?? "") || undefined,
        location: String(formData.get("location") ?? "") || undefined,
        description: String(formData.get("description") ?? "") || undefined,
        classroomId,
        accountId: me.accountId,
      });
      // KID-477: events are user-visible records — attributed on the trail.
      await recordAuditEvent({
        instituteId,
        actorAccountId: me.accountId,
        action: "create",
        entityType: "event",
        entityId: String(event.id),
        summary: `Created the activity “${String(formData.get("title") ?? "")}”`,
        metadata: { classroomId: classroomId ?? null },
      });
    }

    // KID-2619: activities stay on the Activities/Events surfaces only — the
    // event row and its parent notification are the whole write; no newsfeed post.
  }
  // KID-55 #10: activities page posts inline with returnTo=/portal/learning/activities.
  const returnTo = String(formData.get("returnTo") ?? "");
  redirect(returnTo.startsWith("/portal/") ? returnTo : "/portal/events");
}

// KID-2480/KID-2619: edit an existing activity, including its classroom target.
export async function updateEventAction(formData: FormData) {
  const me = await authAccount();
  const instituteId = await requireInstitute();
  const eventId = String(formData.get("eventId") ?? "").trim();
  const returnTo = String(formData.get("returnTo") ?? "");
  const back = returnTo.startsWith("/portal/") ? returnTo : "/portal/events";
  const errorUrl = (code: string) => `${back}${back.includes("?") ? "&" : "?"}error=${code}`;
  if (!instituteId || !eventId) redirect(back);
  if (!canTargetWholeCenter(me.role) && me.role !== "staff") {
    redirect(back);
  }
  await assertInstituteOwned(me, "event", eventId, "institute_id");
  const existing = await getEvent(eventId);
  if (!existing) redirect(back);
  const allowedRoomIds = canTargetWholeCenter(me.role)
    ? null
    : (await scopedRoomIds(instituteId, me.accountId)) ?? [];
  // KID-2480 (founder rule): a teacher may edit events targeted at one of
  // their rooms. KID-2619: the staff account that posted the activity may also
  // edit its own activity afterwards; owners/admins may edit anything.
  const existingClassroomId = existing.classroom_id ? String(existing.classroom_id) : null;
  const isCreator =
    !!me.accountId &&
    String(existing.created_by_account_id ?? "") === String(me.accountId);
  if (
    !eventEditableBy(me.role, allowedRoomIds, existingClassroomId, {
      eventCreatedByAccountId: existing.created_by_account_id
        ? String(existing.created_by_account_id)
        : null,
      viewerAccountId: me.accountId,
    })
  ) {
    redirect(errorUrl("eventClass"));
  }
  const classroomId = String(formData.get("classroomId") ?? "").trim() || null;
  if (classroomId) await assertInstituteOwned(me, "room", classroomId, "institute_id");
  // The creator keeps the ability to save edits to their own activity even if
  // they are no longer assigned to its classroom, but cannot move it to a
  // classroom outside their current scope.
  if (
    !canTargetClassroom(me.role, allowedRoomIds, classroomId) &&
    !(isCreator && classroomId === existingClassroomId)
  ) {
    redirect(errorUrl("eventClass"));
  }
  await updateEvent(eventId, {
    title: String(formData.get("title") ?? ""),
    eventDate: String(formData.get("eventDate") ?? ""),
    startTime: String(formData.get("startTime") ?? "") || null,
    endTime: String(formData.get("endTime") ?? "") || null,
    location: String(formData.get("location") ?? "") || null,
    description: String(formData.get("description") ?? "") || null,
    classroomId,
  });
  await recordAuditEvent({
    instituteId,
    actorAccountId: me.accountId,
    action: "update",
    entityType: "event",
    entityId: eventId,
    summary: `Updated the activity “${String(formData.get("title") ?? "")}”`,
    metadata: { classroomId: classroomId ?? null },
  });
  redirect(back);
}

export async function addEventMediaAction(formData: FormData) {
  const me = await authAccount();
  // KID-1178/F-06: activity media uploads — per-account budget.
  if (!(await throttle("upload", RATE_LIMIT_RULES.uploadAccount, me.accountId)).ok) {
    throttledRedirect();
  }
  const instituteId = await requireInstitute();
  const eventId = String(formData.get("eventId") ?? "").trim();
  if (!instituteId || !eventId) redirect("/portal/events?error=eventMedia");
  const back = `/portal/events?open=${encodeURIComponent(eventId)}`;
  // KID-2466: never attach to an event that does not belong to this tenant.
  const event = await queryGet(
    "SELECT id FROM event WHERE id = ? AND institute_id = ?",
    eventId,
    String(instituteId)
  );
  if (!event) {
    console.error("KID-2466 refused event media for a foreign or missing event:", eventId);
    redirect("/portal/events?error=eventMedia");
  }

  let mediaRef: string | null = null;
  let kind = "image";
  const caption = String(formData.get("caption") ?? "").trim() || undefined;

  // KID-2453/2466: a direct upload submits only `attachmentRef`; validate the
  // REF first (tenant prefix, HEAD size and MIME) before it can reach a row.
  const presigned = await finalizeUploadedRef(formData, {
    purpose: "event",
    instituteId: String(instituteId),
    field: "attachmentRef",
    actor: { accountId: me.accountId, role: me.role },
  });
  if (presigned.ok) {
    mediaRef = presigned.ref;
    kind = mediaKind(presigned.contentType) === "video" ? "video" : "image";
  } else {
    const attachment = formData.get("attachment");
    if (!(attachment instanceof File) || attachment.size === 0) {
      redirect(`${back}&error=eventMedia`);
    }
    // Server-side boundary for the multipart fallback: photos/videos only,
    // with the same byte and duration limits the client applies.
    // KID-2509: videos may use the 30 MB direct-upload cap; photos keep the
    // event ceiling.
    const media = validateMediaAttachment(
      attachment,
      maxUploadBytesFor("event", attachment.type)
    );
    if (!media.ok || media.kind === "pdf") redirect(`${back}&error=eventMedia`);
    kind = media.kind === "video" ? "video" : "image";
    const buf = Buffer.from(await attachment.arrayBuffer());
    if (media.kind === "video") {
      const seconds = mp4DurationSeconds(buf);
      if (seconds !== null && seconds > MAX_VIDEO_DURATION_SECONDS) {
        redirect(`${back}&error=eventMedia`);
      }
    }
    const mime = attachment.type || "application/octet-stream";
    if (storageAdminConfigured()) {
      const uploaded = await uploadPrivateObject(
        `events/${String(instituteId)}/${crypto.randomUUID()}.${media.ext}`,
        attachment,
        mime
      );
      if (uploaded.error || !uploaded.ref) {
        console.error("KID-2466 event media upload failed:", uploaded.error?.message ?? "no provider");
        redirect(`${back}&error=eventMedia`);
      }
      mediaRef = uploaded.ref;
    } else {
      mediaRef = `data:${mime};base64,${buf.toString("base64")}`;
    }
  }
  if (!mediaRef) redirect(`${back}&error=eventMedia`);

  await addEventMedia({
    eventId,
    instituteId: String(instituteId),
    url: mediaRef,
    kind,
    caption,
    accountId: me.accountId,
  });
  // KID-477: media additions are attributed to the acting account.
  await recordAuditEvent({
    instituteId: String(instituteId),
    actorAccountId: me.accountId,
    action: "create",
    entityType: "event_media",
    entityId: eventId,
    summary: "Attached media to an activity",
    metadata: { kind },
  });
  redirect(back);
}

export async function createFormAction(formData: FormData) {
  const me = await authAccount();
  const instituteId = await requireInstitute();
  const title = String(formData.get("title") ?? "").trim();
  const kind = String(formData.get("kind") ?? "form");
  // KID-2413 (bug 7): these redirect targets are resolved before validation so
  // an empty title can be reported on the page that submitted the form
  // (Surveys or Forms) instead of silently doing nothing.
  const rawReturnTo = String(formData.get("returnTo") ?? "/portal/forms");
  const returnTo = rawReturnTo.startsWith("/portal/") ? rawReturnTo : "/portal/forms";
  if (!title) {
    redirect(`${returnTo}${returnTo.includes("?") ? "&" : "?"}error=form-title`);
  }
  // KID-2485: a survey is a broadcast, so it needs an explicit audience. The
  // picker omits every field when nothing was chosen; forged values are
  // narrowed by the same resolver activities/newsfeed use. Forms and lists
  // keep their old center-wide behavior (no audience written).
  let audience: RecipientAudience | undefined;
  if (kind === "survey") {
    const isAdmin = me.role === "owner" || me.role === "admin";
    const rawChannel = String(formData.get("recipientChannel") ?? "").trim();
    const channel = rawChannel === "everyone" ? "center" : rawChannel;
    const errorUrl = `${returnTo}${returnTo.includes("?") ? "&" : "?"}error=form-recipients`;
    // The admin-only whole-center option is enforced server-side, exactly like
    // the other composers. A staff POST that forges it gets the same refusal.
    if (channel === "center" && !isAdmin) redirect(errorUrl);
    audience = await resolveRecipientAudience(formData, me, instituteId);
    const hasChannel =
      audience.channel === "center" ||
      (audience.channel === "rooms" && audience.roomIds.length > 0) ||
      (audience.channel === "children" && audience.childIds.length > 0);
    if (!hasChannel) redirect(errorUrl);
  }
  let fieldsJson = [];
  for (let i = 0; i < 20; i++) {
    const label = String(formData.get(`field_${i}_label`) ?? "").trim();
    if (!label) continue;
    const ftype = String(formData.get(`field_${i}_type`) ?? "text").trim();
    const options = String(formData.get(`field_${i}_options`) ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    fieldsJson.push({ id: `f${i}`, label, type: ftype, required: formData.get(`field_${i}_required`) === "on", options });
  }
  if (instituteId && title) {
    const form = await createForm({
      instituteId,
      kind,
      title,
      description: String(formData.get("description") ?? ""),
      fieldsJson: JSON.stringify(fieldsJson),
      accountId: me.accountId,
      audience,
    });
    // KID-477: a published form/survey is an admin change parents see —
    // attributed without the field structure.
    if (form) {
      await recordAuditEvent({
        instituteId,
        actorAccountId: me.accountId,
        action: "create",
        entityType: "form_template",
        entityId: String(form.id),
        summary: `Created the ${kind === "survey" ? "survey" : "form"} “${title}”`,
        metadata: {
          fields: fieldsJson.length,
          audienceChannel: audience?.channel ?? null,
          audienceCount: audience?.childIds.length ?? 0,
        },
      });
    }
  }
  // KID-52 #10: allow callers (e.g. the Surveys tab) to create forms/surveys
  // without leaving their page — the resolved returnTo above wins over
  // /portal/forms.
  redirect(returnTo);
}

export async function submitFormAction(formData: FormData) {
  const me = await authAccount();
  const inline = String(formData.get("inline") ?? "") === "1";
  // KID-112: form submissions are parent-only (family/pickup denied).
  await assertFamilyAction(me, "submitForm");
  const formId = String(formData.get("formId") ?? "");
  await ensureSchema();
  // KID-2587: one response per parent per form. Checked before building or
  // saving anything so a replayed POST gets the already-responded state; the
  // database unique index catches concurrent submits that race this check.
  const respondentKey = formRespondentAccountKey(me.accountId);
  const existing = await findFormResponseForRespondent(formId, {
    accountId: me.accountId,
    respondentKey,
  });
  if (existing) {
    if (inline) return { ok: false as const, error: "already" as const };
    redirect(`/child/forms?already=${encodeURIComponent(formId)}`);
  }
  const answers: Record<string, string> = {};
  for (let i = 0; i < 20; i++) {
    if (formData.get(`field_${i}_label`) === null) continue;
    const key = String(formData.get(`field_${i}_key`) ?? `field_${i}`);
    answers[key] = String(formData.get(`field_${i}`) ?? "").trim();
  }
  let response;
  try {
    response = await saveFormResponse({
      formId,
      accountId: me.accountId,
      childId: String(formData.get("childId") ?? "") || undefined,
      answersJson: JSON.stringify(answers),
      respondentKey,
    });
  } catch (err) {
    if (err instanceof DuplicateFormResponseError) {
      if (inline) return { ok: false as const, error: "already" as const };
      redirect(`/child/forms?already=${encodeURIComponent(formId)}`);
    }
    throw err;
  }
  // KID-477: parents filling a form/survey is a record mutation — attributed
  // per parent (answer keys are in the record, never on the trail).
  const formMeta = await queryGet(
    "SELECT institute_id, title FROM form_template WHERE id = ?",
    formId
  );
  if (response && formMeta) {
    await recordAuditEvent({
      instituteId: String(formMeta.institute_id ?? ""),
      actorAccountId: me.accountId,
      action: "create",
      entityType: "form_response",
      entityId: String(response.id),
      summary: `Submitted “${String(formMeta.title ?? "a form")}”`,
    });
  }
  if (inline) return { ok: true as const, formId };
  redirect(`/child/forms?sent=${formId}`);
}

export async function createTagAction(formData: FormData) {
  // KID-372: this action had no session guard and requireInstitute() fell
  // back to the first-created institute — an unauthenticated POST wrote a tag
  // into that daycare. Tags belong to the signed-in session's request tenant.
  const me = await requireAuthSession();
  const instituteId = await requireInstitute();
  if (instituteId) {
    await createTag(
      String(instituteId),
      String(formData.get("name") ?? ""),
      String(formData.get("color") ?? "#3B82F6")
    );
  } else if (!isPlatformOperatorRole(me.role)) {
    console.error("KID-372 refused a tag write with no request tenant (cross-tenant session):", me.email);
    redirect(KID372_TENANT_REFUSAL);
  }
  redirect("/portal/tags");
}

export async function setChildTagsAction(formData: FormData) {
  const me = await authAccount();
  const childId = String(formData.get("childId") ?? "");
  if (childId) {
    await assertChildInScope(childId, me);
    await setChildTags(childId, formData.getAll("tagIds").map(String));
  }
  redirect(`/portal/children/${childId}`);
}

export async function addDriveFileAction(formData: FormData) {
  const me = await authAccount();
  const instituteId = await requireInstitute();
  // KID-1178/F-06: drive uploads — per-account budget.
  if (!(await throttle("upload", RATE_LIMIT_RULES.uploadAccount, me.accountId)).ok) {
    throttledRedirect();
  }
  const childId = String(formData.get("childId") ?? "") || undefined;
  if (instituteId) {
    if (childId) await assertChildInScope(childId, me);
    // KID-2482: the share control is the classroom-aware recipients picker.
    // Resolve the same audience the newsfeed composers use. "Everyone" (or no
    // pick) keeps the original center-wide share; a targeted pick writes one
    // row per child so a whole classroom is shared without picking each child.
    let shareCenterWide = !childId;
    let shareChildIds: string[] = childId ? [childId] : [];
    const hasAudienceFields =
      formData.get("recipientChannel") !== null || formData.getAll("childIds").length > 0;
    if (hasAudienceFields) {
      const audience = await resolveRecipientAudience(formData, me, instituteId);
      if (audience.channel === "center" || audience.channel === "") {
        shareCenterWide = true;
        shareChildIds = [];
      } else {
        shareChildIds = Array.from(new Set(audience.childIds));
        shareCenterWide = false;
        if (shareChildIds.length === 0) redirect("/portal/drive?error=scope");
      }
    }
    // #4: upload from local drive only — no file-URL input, no size field.
    const uploaded = formData.get("file");
    let filename = String(formData.get("filename") ?? "").trim();
    let url = "";
    // KID-2467: the drive stores documents only. Older clients may still
    // submit photo/video kinds; they are normalized to a document kind.
    let kind = String(formData.get("kind") ?? "file") === "pdf" ? "pdf" : "file";
    let sizeBytes: number | undefined;
    // KID-2453: the browser may have already streamed the file to R2 and
    // submitted only its verified private REF.
    const presigned = await finalizeUploadedRef(formData, {
      purpose: "drive",
      instituteId,
      field: "fileRef",
      actor: { accountId: me.accountId, role: me.role },
    });
    if (presigned.ok) {
      url = presigned.ref;
      sizeBytes = presigned.size;
      filename = filename || String(formData.get("fileRefName") ?? "").trim() || "upload";
      if (kind === "file" && presigned.contentType === "application/pdf") kind = "pdf";
    } else if (presigned.code === "type" && !(uploaded instanceof File && uploaded.size > 0)) {
      // A stale tab uploaded a now-refused type straight to storage.
      redirect("/portal/drive?error=document");
    } else if (uploaded instanceof File && uploaded.size > 0) {
      // KID-2467: documents only. The declared MIME must be on the drive
      // whitelist before the bytes are read or stored.
      const mime = uploaded.type || "application/octet-stream";
      if (!isAllowedPurposeMime("drive", mime)) redirect("/portal/drive?error=document");
      // KID-2450: server mirror of the drive's client cap (4 MB).
      if (uploaded.size > MAX_DRIVE_FILE_BYTES) redirect("/portal/drive?error=attachment");
      filename = filename || uploaded.name || "upload";
      sizeBytes = uploaded.size;
      const buf = Buffer.from(await uploaded.arrayBuffer());
      if (kind === "file" && mime === "application/pdf") kind = "pdf";
      // KID-2453: private object in the tenant's drive folder. The data-URI
      // fallback keeps local development (no storage env) working.
      if (storageAdminConfigured()) {
        const ext = DOCUMENT_MIME_EXT[mime] ?? "bin";
        const uploadedObject = await uploadPrivateObject(
          `drive/${instituteId}/${crypto.randomUUID()}.${ext}`,
          uploaded,
          mime
        );
        if (uploadedObject.error || !uploadedObject.ref) {
          console.error("KID-2453 drive upload failed:", uploadedObject.error?.message ?? "no provider");
          redirect("/portal/drive?error=attachment");
        }
        url = uploadedObject.ref;
      } else {
        url = `data:${mime};base64,${buf.toString("base64")}`;
      }
    } else {
      // Back-compat: older form posts still carry url/sizeBytes
      url = String(formData.get("url") ?? "");
      sizeBytes = Number(formData.get("sizeBytes")) || undefined;
    }
    if (filename && url) {
      const description = String(formData.get("description") ?? "");
      if (shareCenterWide) {
        await addDriveFile({
          instituteId,
          filename,
          url,
          kind,
          sizeBytes,
          description,
          accountId: me.accountId,
        });
      } else {
        for (const targetChildId of shareChildIds) {
          await addDriveFile({
            instituteId,
            filename,
            url,
            kind,
            sizeBytes,
            description,
            childId: targetChildId,
            accountId: me.accountId,
          });
        }
      }
    }
  }
  redirect("/portal/drive");
}

// KID-2618: resolve observation attachments from either the direct-to-R2 REFs
// (preferred: large videos never touch the server action body) or the
// multipart fallback. Every REF is finalized (tenant folder, HEAD size/MIME)
// before it can be stored on the observation row.
async function resolveObservationAttachments(
  formData: FormData,
  instituteId: string,
  actor: { accountId: string; role: string }
): Promise<ObservationAttachment[]> {
  const out: ObservationAttachment[] = [];
  const rawRefs = formData.getAll("attachmentsRef").map(String).filter(Boolean);
  const rawNames = formData.getAll("attachmentsName").map(String);
  for (let i = 0; i < rawRefs.length; i += 1) {
    const probe = new FormData();
    probe.set("attachmentsRef", rawRefs[i]);
    const finalized = await finalizeUploadedRef(probe, {
      purpose: "observation",
      instituteId,
      field: "attachmentsRef",
      actor,
    });
    if (!finalized.ok) {
      console.error(`KID-2618 observation attachment REF refused (${finalized.code})`);
      redirect("/portal/learning?error=observationAttachment");
    }
    out.push({
      ref: finalized.ref,
      name: String(rawNames[i] ?? "").trim() || "attachment",
      kind: observationAttachmentKind(finalized.contentType),
    });
  }
  const files = formData
    .getAll("attachments")
    .filter((value): value is File => value instanceof File && value.size > 0);
  for (const file of files) {
    const mime = (file.type || "application/octet-stream").toLowerCase();
    const validated = validateUploadIntent({
      purpose: "observation",
      contentType: mime,
      size: file.size,
    });
    if (!validated.ok) {
      console.error(`KID-2618 observation attachment refused (${validated.code}): ${mime} ${file.size}`);
      redirect("/portal/learning?error=observationAttachment");
    }
    const kind = observationAttachmentKind(mime);
    const bytes = Buffer.from(await file.arrayBuffer());
    if (kind === "video") {
      const seconds = mp4DurationSeconds(bytes);
      if (seconds !== null && seconds > MAX_VIDEO_DURATION_SECONDS) {
        redirect("/portal/learning?error=observationAttachment");
      }
    }
    const name = file.name || "attachment";
    if (storageAdminConfigured()) {
      const uploaded = await uploadPrivateObject(
        `observations/${instituteId}/${crypto.randomUUID()}.${validated.ext}`,
        file,
        mime
      );
      if (uploaded.error || !uploaded.ref) {
        console.error(
          "KID-2618 observation attachment upload failed:",
          uploaded.error?.message ?? "no provider"
        );
        redirect("/portal/learning?error=observationAttachment");
      }
      out.push({ ref: uploaded.ref, name, kind });
    } else {
      out.push({ ref: `data:${mime};base64,${bytes.toString("base64")}`, name, kind });
    }
  }
  return out;
}

export async function createObservationAction(formData: FormData) {
  const me = await authAccount();
  const instituteId = await requireInstitute();
  const childId = String(formData.get("childId") ?? "");
  const body = String(formData.get("body") ?? "").trim();
  // #6: validate before write so a bad child/body can't crash the server component
  if (!instituteId || !childId || !body) {
    redirect("/portal/learning?error=observation");
  }
  await assertChildInScope(childId, me);
  const hasAttachments =
    formData.getAll("attachmentsRef").some((v) => String(v).length > 0) ||
    formData.getAll("attachments").some((v) => v instanceof File && v.size > 0);
  if (hasAttachments) {
    if (!(await throttle("upload", RATE_LIMIT_RULES.uploadAccount, me.accountId)).ok) {
      throttledRedirect();
    }
  }
  const { ensureCurriculumSeeded } = await import("@/lib/curriculum");
  // KID-47 fix: seeding must never break observation logging on the live DB.
  try {
    await ensureCurriculumSeeded();
  } catch {}
  const ageGroup = String(formData.get("ageGroup") ?? "").trim();
  let learningPointId: string | undefined =
    String(formData.get("learningPointId") ?? "") || undefined;
  let milestoneId: string | undefined =
    String(formData.get("milestoneId") ?? "") || undefined;
  // #6: stale/tampered curriculum ids must not raise FK violations — null them
  if (learningPointId) {
    const lp = await queryGet("SELECT id FROM curriculum_learning_point WHERE id = ?", learningPointId);
    if (!lp) learningPointId = undefined;
  }
  if (milestoneId) {
    const ms = await queryGet("SELECT id FROM curriculum_milestone WHERE id = ?", milestoneId);
    if (!ms) milestoneId = undefined;
  }
  // KID-55 #7: single curriculum goal (radio). Older multi-goal posts still
  // validate — keep the first as milestone_id and persist the valid set.
  let curriculumGoalIds: string[] | undefined;
  const rawGoals = formData.getAll("goalIds").map(String).filter(Boolean);
  if (rawGoals.length > 0) {
    const unique = Array.from(new Set(rawGoals));
    if (!milestoneId) milestoneId = unique[0];
    const existing = await queryAll(
      `SELECT id FROM curriculum_milestone WHERE id IN (${unique.map(() => "?").join(", ")})`,
      ...unique
    );
    const valid = new Set(existing.map((e) => String(e.id)));
    curriculumGoalIds = unique.filter((id) => valid.has(id));
    if (curriculumGoalIds.length > 0 && !learningPointId) {
      learningPointId = await curriculumPointForMilestone(curriculumGoalIds[0]);
    }
  }
  const attachments = hasAttachments
    ? await resolveObservationAttachments(formData, String(instituteId), {
        accountId: me.accountId,
        role: me.role,
      })
    : [];
  await createObservation({
    instituteId,
    childId,
    accountId: me.accountId,
    kind: String(formData.get("kind") ?? "observation"),
    title: String(formData.get("title") ?? "") || undefined,
    body,
    ageGroup: ageGroup || undefined,
    learningPointId,
    milestoneId,
    curriculumGoalIds,
    recordedAt: String(formData.get("recordedAt") ?? "") || undefined,
    attachments,
  });
  redirect("/portal/learning");
}

async function curriculumPointForMilestone(milestoneId: string): Promise<string | undefined> {
  const row = await queryGet("SELECT learning_point_id FROM curriculum_milestone WHERE id = ?", milestoneId);
  return row ? String(row.learning_point_id) : undefined;
}

export async function accountName(accountId: string): Promise<string> {
  const row = await queryGet("SELECT COALESCE(full_name, email, id) AS name FROM account WHERE id = ?", accountId);
  return row ? String(row.name) : accountId;
}

export async function createSupportTicketAction(formData: FormData) {
  // Contacting the platform stays available in read-only mode.
  const me = await authAccount({ allowReadOnly: true });
  // KID-112: support tickets are parent-only (family/pickup denied).
  await assertFamilyAction(me, "createSupportTicket");
  const instituteId = await requireInstitute();
  if (instituteId) {
    const ticket = await createSupportTicket({
      instituteId,
      accountId: me.accountId,
      subject: String(formData.get("subject") ?? ""),
      body: String(formData.get("body") ?? ""),
    });
    // KID-477: a new ticket is on the trail (subject only, never the body).
    if (ticket) {
      await recordAuditEvent({
        instituteId,
        actorAccountId: me.accountId,
        action: "create",
        entityType: "support_ticket",
        entityId: String(ticket.id),
        summary: `Opened a support ticket (${String(formData.get("subject") ?? "")})`,
      });
    }
  }
  redirect("/child/support?sent=1");
}

export async function setTicketStatusAction(formData: FormData) {
  // KID-372: this action had no session guard at all and updated ANY support
  // ticket by raw id (a cross-center write an anonymous POST could reach).
  // The ticket must belong to the signed-in session's request tenant.
  const me = await requireAuthSession();
  const inline = String(formData.get("inline") ?? "") === "1";
  await ensureSchema();
  const ticketId = String(formData.get("ticketId") ?? "");
  const status = String(formData.get("status") ?? "open");
  if (ticketId) {
    await assertInstituteOwned(me, "support_ticket", ticketId, "institute_id");
    const before = await queryGet("SELECT institute_id, subject FROM support_ticket WHERE id = ?", ticketId);
    await setTicketStatus(ticketId, status);
    // KID-477: status flips on a support ticket are attributed.
    if (before) {
      await recordAuditEvent({
        instituteId: String(before.institute_id ?? ""),
        actorAccountId: me.accountId,
        action: "update",
        entityType: "support_ticket",
        entityId: ticketId,
        summary: `Set a ticket (${String(before.subject ?? "")}) to ${status}`,
      });
    }
  }
  // KID-260: the staff inbox lives at /portal/support-inbox (/portal/support
  // is the Help Center now) — land back on the list that posted the form.
  if (inline) return { ok: true as const, status };
  redirect("/portal/support-inbox");
}

type ResolvedMessageAttachment =
  | { ok: true; url: string | null; name: string | null }
  | { ok: false };

/**
 * KID-2455: resolve the optional attachment carried by a message form.
 *
 * The direct-upload REF is verified first (tenant folder, HEAD size and MIME);
 * the multipart file is the fallback. Both end at the same storage model as
 * KID-182/KID-2453: a private REF when storage is configured, otherwise a data
 * URL so local development keeps working. Any failure returns ok:false and the
 * caller redirects with an explicit error — nothing is sent silently.
 */
async function resolveMessageAttachment(
  formData: FormData,
  instituteId: string,
  me: SessionCookie
): Promise<ResolvedMessageAttachment> {
  const rawRef = String(formData.get("attachmentRef") ?? "").trim();
  const presigned = await finalizeUploadedRef(formData, {
    purpose: "message",
    instituteId,
    field: "attachmentRef",
    actor: { accountId: me.accountId, role: me.role },
  });
  if (presigned.ok) {
    const name =
      String(formData.get("attachmentName") ?? "").trim().slice(0, 200) || "attachment";
    return { ok: true, url: presigned.ref, name };
  }
  // A submitted REF that fails verification must never fall through to "no
  // attachment" — that would drop the file the sender believes they attached.
  if (rawRef) return { ok: false };

  const attachment = formData.get("attachment");
  if (!(attachment instanceof File) || attachment.size === 0) {
    return { ok: true, url: null, name: null };
  }
  const mime = attachment.type || "application/octet-stream";
  if (!attachment.name || attachment.size > MAX_MESSAGE_ATTACHMENT_BYTES) {
    return { ok: false };
  }
  if (!isAllowedPurposeMime("message", mime)) return { ok: false };
  const bytes = Buffer.from(await attachment.arrayBuffer());
  // KID-2450: client-side video guard mirrored at the server boundary.
  if (mediaKind(mime) === "video") {
    const seconds = mp4DurationSeconds(bytes);
    if (seconds !== null && seconds > MAX_MESSAGE_VIDEO_DURATION_SECONDS) return { ok: false };
  }
  if (storageAdminConfigured()) {
    const ext =
      String(mime)
        .split("/")[1]
        ?.replace(/[^a-z0-9]+/gi, "")
        .slice(0, 8) || "bin";
    const uploadedObject = await uploadPrivateObject(
      `messages/${instituteId}/${crypto.randomUUID()}.${ext}`,
      attachment,
      mime
    );
    if (uploadedObject.error || !uploadedObject.ref) {
      console.error("KID-2455 message upload failed:", uploadedObject.error?.message ?? "no provider");
      return { ok: false };
    }
    return { ok: true, url: uploadedObject.ref, name: attachment.name };
  }
  return {
    ok: true,
    url: `data:${mime};base64,${bytes.toString("base64")}`,
    name: attachment.name,
  };
}

export async function sendMessageAction(formData: FormData) {
  const me = await authAccount();
  // KID-1178/F-06: per-account burst budget for message sends.
  if (!(await throttle("messaging", RATE_LIMIT_RULES.messagingAccount, me.accountId)).ok) {
    throttledRedirect();
  }
  const recipient = String(formData.get("recipientId") ?? "");
  const body = String(formData.get("body") ?? "").trim();
  await ensureSchema();
  const instituteId = await firstInstituteId();
  if (recipient && body && instituteId) {
    // KID-2569: the center can disable staff<->parent or staff<->staff
    // messaging. Refuse before any attachment/row work, server-side.
    const flags = messagingFlagsFromInstitute(await getInstitute(String(instituteId)));
    const recipientAccount = await getAccount(recipient);
    const kind = pairMessagingKind(me.role, recipientAccount?.role);
    if (kind !== "other" && !messagingKindAllowed(kind, flags)) {
      redirect(`/portal/messages?with=${recipient}&error=disabled`);
    }
    const attachment = await resolveMessageAttachment(formData, String(instituteId), me);
    if (!attachment.ok) redirect(`/portal/messages?with=${recipient}&error=attachment`);
    const { latestPairThread } = await import("@/lib/store");
    const threadId = await latestPairThread(me.accountId, recipient);
    const message = await sendMessage({
      instituteId,
      senderAccountId: me.accountId,
      recipientAccountId: recipient,
      body,
      threadId,
      attachmentUrl: attachment.url,
      attachmentName: attachment.name,
    });
    // KID-477: one audit row per send — the thread link only, never the body.
    await recordAuditEvent({
      instituteId,
      actorAccountId: me.accountId,
      action: "send",
      entityType: "message",
      entityId: message ? String(message.id) : null,
      summary: "Sent a message",
      metadata: { threadId: threadId ?? null, recipientCount: 1 },
    });
  }
  redirect(`/portal/messages?with=${recipient}`);
}

// KID-56 / KID-182: composer send — per-classroom audience channels, individual
// parents, and optional attachment. Each picked classroom carries an audience:
// "whole" = parents + staff of the room, "children" = parents only, "staff" =
// staff only. Group on: one shared thread, every reply stays visible to all.
// Group off: one private thread per recipient.

export async function sendComposerAction(formData: FormData) {
  const me = await authAccount();
  // KID-1178/F-06: per-account burst budget — the composer fans out to whole
  // rooms, so this is the cheapest message-spam ceiling.
  if (!(await throttle("messaging", RATE_LIMIT_RULES.messagingAccount, me.accountId)).ok) {
    throttledRedirect();
  }
  await ensureSchema();
  const instituteId = await firstInstituteId();
  const body = String(formData.get("body") ?? "").trim();
  if (!instituteId || !body) redirect("/portal/messages");
  const { parentAccountsScoped, roomParentIds, roomStaffIds, createMessageThread, setThreadAttachment } =
    await import("@/lib/store");

  const pickedParents = formData.getAll("recipients").map(String).filter(Boolean);
  const pickedRooms = formData.getAll("channels").map(String).filter(Boolean);
  // Per-room audience mode arrives as form fields named `audience:<roomId>`
  // (hidden inputs paired with the channel checkboxes), so checkbox -> select
  // ordering can never desync.
  const pickedChannelSet = new Set(pickedRooms);
  const audienceByRoom = new Map<string, string>();
  for (const [key, value] of formData.entries()) {
    if (!key.startsWith("audience:") || !pickedChannelSet.has(key.slice(9))) continue;
    const mode = String(value ?? "whole");
    audienceByRoom.set(key.slice(9), mode === "children" || mode === "staff" ? mode : "whole");
  }
  const groupMode = String(formData.get("groupMode") ?? "") === "on";

  // Attachment (KID-182, per-message since KID-2455): one optional file on
  // each message row. The thread row keeps a copy for legacy thread headers.
  const resolvedAttachment = await resolveMessageAttachment(formData, String(instituteId), me);
  if (!resolvedAttachment.ok) {
    redirect(`/portal/messages?error=attachment&preserve=${encodeURIComponent(String(formData.get("body") ?? ""))}`);
  }
  const attachmentUrl = resolvedAttachment.url ?? undefined;
  const attachmentName = resolvedAttachment.name ?? undefined;

  // Resolve + scope-check: parents must be in the sender's classroom scope,
  // channels must be rooms in scope. KID-207: the scope is the composer's own
  // one — family-derived for parents (messagingRoomIds), assigned rooms for
  // staff — so a parent can only pick channels of the rooms their children
  // attend and only recipients the same scope returned.
  const allowedParents = new Set((await parentAccountsScoped(String(instituteId), me.accountId)).map((p) => String(p.id)));
  const scopeRooms = await messagingRoomIds(String(instituteId), me.accountId);
  const allowedRooms = new Set(
    scopeRooms === null
      ? (await (await import("@/lib/store")).listRooms(String(instituteId))).map((r) => String(r.id))
      : scopeRooms
  );
  const recipientIds = new Set<string>();
  // KID-2569: track each candidate's role so the center's messaging toggles
  // can drop a whole direction (staff<->parent / staff<->staff) before a thread
  // or message row is written.
  const recipientRoles = new Map<string, string>();
  const flags = messagingFlagsFromInstitute(await getInstitute(String(instituteId)));
  for (const pid of pickedParents) {
    if (allowedParents.has(pid) && pid !== me.accountId) {
      recipientIds.add(pid);
      recipientRoles.set(pid, "parent");
    }
  }

  const channelNames: string[] = [];
  for (const rid of pickedRooms) {
    if (!allowedRooms.has(rid)) continue;
    const room = await (await import("@/lib/store")).getRoom(rid);
    if (room) channelNames.push(String(room.name));
    const mode = audienceByRoom.get(rid) ?? "whole";
    if (mode === "whole" || mode === "children") {
      for (const pid of await roomParentIds(String(instituteId), rid)) {
        if (pid !== me.accountId) {
          recipientIds.add(pid);
          recipientRoles.set(pid, "parent");
        }
      }
    }
    if (mode === "whole" || mode === "staff") {
      for (const sid of await roomStaffIds(String(instituteId), rid)) {
        if (sid !== me.accountId) {
          recipientIds.add(sid);
          recipientRoles.set(sid, "staff");
        }
      }
    }
  }
  if (recipientIds.size === 0) redirect("/portal/messages?error=norecipients");
  // KID-2569: a disabled direction is refused server-side. If the picks were
  // all in the disabled direction, tell the sender instead of silently sending
  // to nobody; otherwise send only the still-allowed recipients.
  for (const id of Array.from(recipientIds)) {
    const kind = pairMessagingKind(me.role, recipientRoles.get(id) ?? "");
    if (kind !== "other" && !messagingKindAllowed(kind, flags)) recipientIds.delete(id);
  }
  if (recipientIds.size === 0) redirect("/portal/messages?error=disabled");

  const recipients = Array.from(recipientIds);
  if (groupMode) {
    const names = (await parentAccountsScoped(String(instituteId), me.accountId)).filter((p) => recipientIds.has(String(p.id)));
    const title = channelNames.length > 0 ? channelNames.join(", ") : names.map((p) => String(p.full_name)).slice(0, 3).join(", ");
    const thread = await createMessageThread({
      instituteId: String(instituteId),
      title,
      isGroup: true,
      createdBy: me.accountId,
      participantIds: recipients,
      attachmentUrl,
      attachmentName,
    });
    for (const rid of recipients) {
      await sendMessage({
        instituteId: String(instituteId),
        senderAccountId: me.accountId,
        recipientAccountId: rid,
        body,
        threadId: String(thread.id),
        attachmentUrl,
        attachmentName,
      });
    }
    // KID-477: one audit row per composer send (group blast = one row) —
    // channel/audience shape is recorded, message texts are not.
    await recordAuditEvent({
      instituteId,
      actorAccountId: me.accountId,
      action: "send",
      entityType: "message",
      entityId: String(thread.id),
      summary: "Sent a group message",
      metadata: {
        threadId: String(thread.id),
        newThread: true,
        isGroup: true,
        recipientCount: recipients.length,
        hasAttachment: !!attachmentUrl,
      },
    });
    redirect(`/portal/messages?thread=${thread.id}`);
  }
  // Private mode: one private thread per recipient.
  let firstThread: string | null = null;
  for (const rid of recipients) {
    const thread = await createMessageThread({
      instituteId: String(instituteId),
      isGroup: false,
      createdBy: me.accountId,
      participantIds: [rid],
      attachmentUrl,
      attachmentName,
    });
    await sendMessage({
      instituteId: String(instituteId),
      senderAccountId: me.accountId,
      recipientAccountId: rid,
      body,
      threadId: String(thread.id),
      attachmentUrl,
      attachmentName,
    });
    if (!firstThread) firstThread = String(thread.id);
  }
  // KID-477: the private blast is one user action — one attributed row.
  if (firstThread) {
    await recordAuditEvent({
      instituteId,
      actorAccountId: me.accountId,
      action: "send",
      entityType: "message",
      entityId: firstThread,
      summary: "Sent a message",
      metadata: {
        threadId: firstThread,
        newThread: true,
        isGroup: false,
        recipientCount: recipients.length,
        hasAttachment: !!attachmentUrl,
      },
    });
  }
  redirect(firstThread ? `/portal/messages?thread=${firstThread}` : "/portal/messages");
}

// KID-56: reply inside a thread — fans out to every other participant so a
// group reply stays in the same shared thread for all to see.
export async function replyThreadAction(formData: FormData) {
  const me = await authAccount();
  // KID-1178/F-06: per-account burst budget for thread replies.
  if (!(await throttle("messaging", RATE_LIMIT_RULES.messagingAccount, me.accountId)).ok) {
    throttledRedirect();
  }
  await ensureSchema();
  const instituteId = await firstInstituteId();
  const threadId = String(formData.get("threadId") ?? "");
  const body = String(formData.get("body") ?? "").trim();
  const returnTo = String(formData.get("returnTo") ?? "");
  if (!instituteId || !threadId || !body) redirect("/portal/messages");
  const { threadForViewer, threadParticipantIds } = await import("@/lib/store");
  const thread = await threadForViewer(threadId, me.accountId);
  if (!thread) redirect("/portal/messages?error=thread");
  const backTo = returnTo.startsWith("/") ? returnTo : `/portal/messages?thread=${threadId}`;
  // KID-2569: replying into a thread follows the same direction toggles as a
  // new send. A staff<->parent or staff<->staff thread can be read-only when
  // the owner turned that direction off.
  const flags = messagingFlagsFromInstitute(await getInstitute(String(instituteId)));
  const kind = threadMessagingKind(await threadParticipantRoles(threadId));
  if (kind !== "other" && !messagingKindAllowed(kind, flags)) {
    redirect(`${backTo}${backTo.includes("?") ? "&" : "?"}error=disabled`);
  }
  const attachment = await resolveMessageAttachment(formData, String(instituteId), me);
  if (!attachment.ok) {
    const separator = backTo.includes("?") ? "&" : "?";
    redirect(`${backTo}${separator}error=attachment`);
  }
  const others = (await threadParticipantIds(threadId)).filter((pid) => pid !== me.accountId);
  for (const rid of others) {
    await sendMessage({
      instituteId,
      senderAccountId: me.accountId,
      recipientAccountId: rid,
      body,
      threadId,
      attachmentUrl: attachment.url,
      attachmentName: attachment.name,
    });
  }
  // KID-477: a thread reply is one audit row (thread link, no body).
  if (others.length > 0) {
    await recordAuditEvent({
      instituteId,
      actorAccountId: me.accountId,
      action: "send",
      entityType: "message",
      entityId: threadId,
      summary: "Replied in a thread",
      metadata: { threadId, recipientCount: others.length },
    });
  }
  const fallback = returnTo.startsWith("/child/") ? "/child/messages" : `/portal/messages?thread=${threadId}`;
  redirect(returnTo.startsWith("/") ? returnTo : fallback);
}

// KID-2455: archive/unarchive is per viewer. The participant row is the only
// row touched, so other participants (and the other side of the conversation)
// keep their own Active/Archived state.
export async function setThreadArchivedAction(formData: FormData) {
  const me = await authAccount();
  await ensureSchema();
  const threadId = String(formData.get("threadId") ?? "");
  const archived = String(formData.get("archived") ?? "") === "1";
  const requested = String(formData.get("returnTo") ?? "");
  const returnTo =
    requested.startsWith("/portal/messages") || requested.startsWith("/child/messages")
      ? requested
      : "/portal/messages";
  const { threadForViewer, setThreadArchived } = await import("@/lib/store");
  // threadForViewer is the membership check: a non-participant cannot change
  // any archive state, not even their own non-existent row.
  const thread = threadId ? await threadForViewer(threadId, me.accountId) : undefined;
  if (thread) await setThreadArchived(threadId, me.accountId, archived);
  redirect(returnTo);
}

export async function sendParentMessageAction(formData: FormData) {
  const me = await authAccount();
  // KID-1178/F-06: per-account burst budget for parent portal messages.
  if (!(await throttle("messaging", RATE_LIMIT_RULES.messagingAccount, me.accountId)).ok) {
    throttledRedirect();
  }
  // KID-112: pickup accounts may only register pickup time — no messaging.
  await assertFamilyAction(me, "sendMessage");
  const recipient = String(formData.get("recipientId") ?? "");
  const body = String(formData.get("body") ?? "").trim();
  const threadId = String(formData.get("threadId") ?? "");
  await ensureSchema();
  const instituteId = await firstInstituteId();
  if (!instituteId) redirect("/child/messages");

  // KID-2569: the owner can turn staff <-> parent messaging off. Parent
  // messaging has no other direction, so refuse every parent send here — the
  // page hides the composer too, but the server is authoritative.
  const flags = messagingFlagsFromInstitute(await getInstitute(String(instituteId)));
  if (!flags.staffParent) redirect("/child/messages?error=disabled");

  // KID-2455: one optional attachment per message, resolved before any write so
  // a bad file never leaves a body-only message behind.
  const attachment = await resolveMessageAttachment(formData, String(instituteId), me);
  if (!attachment.ok) {
    redirect(
      threadId
        ? `/child/messages?thread=${encodeURIComponent(threadId)}&error=attachment`
        : "/child/messages?error=attachment"
    );
  }

  // KID-144/KID-169: parents may only message staff assigned to their children's
  // classrooms. The allowed set comes from lib/parent-messaging.ts, the same
  // module the /child/messages page renders its recipient list from, so the
  // offered recipients and the accepted recipients cannot drift apart.
  let allowedIds: Set<string> | null = null;
  if (me.role === "parent") {
    const { parentRecipientIds } = await import("@/lib/parent-messaging");
    allowedIds = await parentRecipientIds(me.accountId);
  }

  if (recipient && body) {
    const { latestPairThread, threadForViewer, threadParticipantIds } = await import("@/lib/store");
    if (threadId) {
      // Reply inside a thread: fan out to every other participant so group
      // threads stay shared, private threads stay private.
      const thread = await threadForViewer(threadId, me.accountId);
      if (thread) {
        const others = (await threadParticipantIds(threadId)).filter((pid) => pid !== me.accountId);
        // KID-2449: the room rule only guards threads the parent opened. A
        // staff/admin-initiated thread is always replyable, so an admin who
        // messages a parent can receive the answer.
        if (allowedIds) {
          const { parentMayUseThread } = await import("@/lib/parent-thread-policy");
          if (
            !parentMayUseThread({
              viewerId: me.accountId,
              participantIds: await threadParticipantIds(threadId),
              creatorRole: thread.creator_role,
              allowedStaffIds: allowedIds,
              staffParentMessagingEnabled: flags.staffParent,
            })
          ) {
            redirect("/child/messages?error=thread-reply");
          }
        }
        for (const rid of others) {
          await sendMessage({
            instituteId,
            senderAccountId: me.accountId,
            recipientAccountId: rid,
            body,
            threadId,
            attachmentUrl: attachment.url,
            attachmentName: attachment.name,
          });
        }
        // KID-477: parent thread replies are attributed too.
        if (others.length > 0) {
          await recordAuditEvent({
            instituteId,
            actorAccountId: me.accountId,
            action: "send",
            entityType: "message",
            entityId: threadId,
            summary: "Replied in a thread",
            metadata: { threadId, recipientCount: others.length },
          });
        }
      }
    } else if (!allowedIds || allowedIds.has(recipient)) {
      const tid = await latestPairThread(me.accountId, recipient);
      const message = await sendMessage({
        instituteId,
        senderAccountId: me.accountId,
        recipientAccountId: recipient,
        body,
        threadId: tid,
        attachmentUrl: attachment.url,
        attachmentName: attachment.name,
      });
      // KID-477: a parent DM is attributed (recipient never named on the trail).
      await recordAuditEvent({
        instituteId,
        actorAccountId: me.accountId,
        action: "send",
        entityType: "message",
        entityId: message ? String(message.id) : null,
        summary: "Sent a message",
        metadata: { threadId: tid ?? null, recipientCount: 1 },
      });
    } else {
      redirect("/child/messages?error=recipient");
    }
  }
  redirect(threadId ? `/child/messages?thread=${threadId}` : "/child/messages");
}

// ---- #1 Logo / branding image upload ----
export async function uploadBrandingImageAction(formData: FormData) {
  await ensureSchema();
  const instituteId = await firstInstituteId();
  const me = await requireAdmin();
  // KID-1178/F-06: branding asset uploads — per-account budget.
  if (!(await throttle("upload", RATE_LIMIT_RULES.uploadAccount, me.accountId)).ok) {
    throttledRedirect();
  }
  if (!instituteId) redirect("/portal/settings");
  const file = formData.get("file") as File | null;
  const kind = String(formData.get("kind") ?? "logo"); // "logo" | "brandImage"
  if (!file || file.size === 0) redirect("/portal/settings");
  // KID-2450: the same brand-image cap the client enforces (type + 4 MB),
  // so an old client cannot bypass the compressed upload boundary.
  const branding = validateBrandingFile(file);
  if (!branding.ok) {
    redirect(`/portal/settings?error=${branding.code === "size" ? "upload-size" : "upload-type"}`);
  }

  // KID-199.4r: shares the storage path with the /platform daycare creation.
  // KID-493: upload feedback is honest now — missing storage or a failed
  // upload redirects back with an error banner instead of silently keeping
  // the previous branding, and a success purges the short-lived branding
  // cache + revalidates so the banner/logo updates on the next navigation.
  // KID-1177: uploads ride the service-key client, so the gate is the
  // service key, not the anon one — an anon-only configuration can no longer
  // write to storage at all (migration 0041).
  if (!storageAdminConfigured()) {
    redirect("/portal/settings?error=upload-storage");
  }
  const url = await uploadBrandingFile(file, instituteId, kind);
  if (!url) {
    redirect("/portal/settings?error=upload-failed");
  }
  const column = kind === "logo" ? "logo_url" : "brand_image_url";
  await updateInstitute(instituteId, { [column]: url });
  const { clearBrandingCache } = await import("@/lib/theme");
  clearBrandingCache();
  revalidatePath("/", "layout");
  redirect("/portal/settings");
}

// ---- #5a / #7b Photo upload ----
export async function uploadPhotoAction(formData: FormData) {
  await ensureSchema();
  const me = await authAccount();
  // KID-1178/F-06: photo uploads — per-account budget.
  if (!(await throttle("upload", RATE_LIMIT_RULES.uploadAccount, me.accountId)).ok) {
    throttledRedirect();
  }
  const entityType = String(formData.get("entityType") ?? ""); // "child" | "staff"
  const entityId = String(formData.get("entityId") ?? "");
  if (!entityId || (entityType !== "child" && entityType !== "staff")) {
    redirect(entityType === "child" ? "/portal/children" : "/portal/staff");
  }
  if (entityType === "child") {
    // KID-2481: changing a child's photo is a child edit, not a parent action.
    if (!canEditChildren(me.role)) redirect("/portal/children?error=scope");
    await assertChildInScope(entityId, me);
  } else {
    // KID-2579/F-4: the target staff row must belong to the request tenant
    // before a self-or-admin check can mean anything. Without this an admin
    // of one center could upload a photo onto another center's staff row
    // (the photoInstituteId below was read from the victim row).
    await assertInstituteOwned(me, "staff", entityId, "institute_id");
    // KID-2535/F-04: the staff photo surface is self-or-admin, matching the
    // presign/finalize guard. A plain staff account cannot edit a colleague.
    if (!isAdminRole(me.role)) {
      const myStaffId = await staffIdForAccount(me.accountId);
      if (!myStaffId || myStaffId !== entityId) redirect("/portal/staff?error=scope");
    }
  }
  const photoBack = entityType === "child" ? `/portal/children/${entityId}` : `/portal/staff/${entityId}`;
  const photoInstituteId = String(
    (
      await queryGet(
        entityType === "child"
          ? "SELECT institute_id FROM child WHERE id = ?"
          : "SELECT institute_id FROM staff WHERE id = ?",
        entityId
      )
    )?.institute_id ?? ""
  );

  // KID-2453: prefer the presigned direct upload (the REF was HEAD-verified
  // against the same caps); the multipart file remains the fallback. The
  // direct path submits only `fileRef`, so the file check must come after.
  const presignedPhoto = await finalizeUploadedRef(formData, {
    purpose: "photo",
    instituteId: photoInstituteId,
    field: "fileRef",
    actor: { accountId: me.accountId, role: me.role },
    entityType,
    entityId,
  });
  let file: File | null = null;
  let photoPath = "";
  if (!presignedPhoto.ok) {
    file = formData.get("file") as File | null;
    if (!file || file.size === 0) redirect(`${photoBack}?error=photoType`);
    // KID-2450: mirror the client's photo cap at the server boundary.
    const photo = validatePhotoFile(file);
    if (!photo.ok) {
      redirect(`${photoBack}?error=${photo.code === "size" ? "photoSize" : "photoType"}`);
    }
    // KID-1177: child/staff photos are sensitive — the object part is
    // unchanged (the per-scope folder + file name), but it goes to the
    // kiddy-private bucket and the row keeps the private REF, not a public URL
    // (render sites mint signed URLs from it via lib/storage.ts storageSrcFor).
    photoPath = `${entityType}/${entityId}/photo-${Date.now()}.${photo.ext}`;
  }

  if (storageAdminConfigured()) {
    let storedRef: string | null = presignedPhoto.ok ? presignedPhoto.ref : null;
    if (!storedRef && file) {
      const uploaded = await uploadPrivateObject(photoPath, file, file.type);
      if (!uploaded.error) storedRef = uploaded.ref;
    }
    if (storedRef) {
      if (entityType === "child") {
        await updateChildPhoto(entityId, storedRef);
        // KID-477: photo changes are attributed (no URL data on the trail).
        const child = await queryGet(
          "SELECT institute_id, first_name, last_name FROM child WHERE id = ?",
          entityId
        );
        if (child) {
          await recordAuditEvent({
            instituteId: String(child.institute_id ?? ""),
            actorAccountId: me.accountId,
            action: "update",
            entityType: "child",
            entityId,
            summary: `Changed the photo for ${String(child.first_name)} ${String(child.last_name)}`.trim(),
          });
        }
      } else {
        await updateStaffPhoto(entityId, storedRef);
        // KID-477: staff photo changes are attributed the same way.
        const staff = await queryGet("SELECT institute_id, full_name FROM staff WHERE id = ?", entityId);
        if (staff) {
          await recordAuditEvent({
            instituteId: String(staff.institute_id ?? ""),
            actorAccountId: me.accountId,
            action: "update",
            entityType: "staff",
            entityId,
            summary: `Changed the photo for ${String(staff.full_name ?? "")}`.trim(),
          });
        }
      }
    }
  }
  redirect(entityType === "child" ? `/portal/children/${entityId}` : "/portal/staff");
}

// KID-2481: remove a child's photo. The stored object is left in place (the
// same replace-by-upload pattern the avatar upload already uses); the row
// falls back to initials/colour the moment photo_url is NULL.
export async function removeChildPhotoAction(formData: FormData) {
  await ensureSchema();
  const me = await authAccount();
  if (!canEditChildren(me.role)) redirect("/portal/children?error=scope");
  const childId = String(formData.get("childId") ?? "");
  if (!childId) redirect("/portal/children");
  await assertChildInScope(childId, me);
  const child = await queryGet(
    "SELECT institute_id, first_name, last_name FROM child WHERE id = ?",
    childId
  );
  if (child) {
    await updateChildPhoto(childId, null);
    await recordAuditEvent({
      instituteId: String(child.institute_id ?? ""),
      actorAccountId: me.accountId,
      action: "update",
      entityType: "child",
      entityId: childId,
      summary: `Removed the photo for ${String(child.first_name)} ${String(child.last_name)}`.trim(),
    });
  }
  redirect(`/portal/children/${childId}`);
}

// KID-107: staff upload their own photo from Account Settings.
export async function uploadAccountPhotoAction(formData: FormData) {
  await ensureSchema();
  const me = await authAccount();
  // KID-1178/F-06: account photo uploads — per-account budget.
  if (!(await throttle("upload", RATE_LIMIT_RULES.uploadAccount, me.accountId)).ok) {
    throttledRedirect();
  }
  const staffId = String(formData.get("staffId") ?? "");
  if (!staffId) {
    redirect("/portal/account");
  }
  // Staff may only update their own linked profile.
  const myStaffId = await staffIdForAccount(me.accountId);
  if (!myStaffId || myStaffId !== staffId) {
    redirect("/portal/account");
  }
  const accountInstituteId = String(
    (await queryGet("SELECT institute_id FROM staff WHERE id = ?", staffId))?.institute_id ?? ""
  );
  const presignedPhoto = await finalizeUploadedRef(formData, {
    purpose: "photo",
    instituteId: accountInstituteId,
    field: "fileRef",
    actor: { accountId: me.accountId, role: me.role },
    entityType: "staff",
    entityId: staffId,
  });
  let file: File | null = null;
  let photoPath = "";
  if (!presignedPhoto.ok) {
    file = formData.get("file") as File | null;
    if (!file || file.size === 0) redirect("/portal/account?error=photoType");
    // KID-2450: the account photo carries the same server-side cap.
    const photo = validatePhotoFile(file);
    if (!photo.ok) {
      redirect(`/portal/account?error=${photo.code === "size" ? "photoSize" : "photoType"}`);
    }
    // KID-1177: same private-bucket treatment as every other photo.
    photoPath = `staff/${staffId}/photo-${Date.now()}.${photo.ext}`;
  }

  if (storageAdminConfigured()) {
    let storedRef: string | null = presignedPhoto.ok ? presignedPhoto.ref : null;
    if (!storedRef && file) {
      const uploaded = await uploadPrivateObject(photoPath, file, file.type);
      if (!uploaded.error) storedRef = uploaded.ref;
    }
    if (storedRef) {
      await updateStaffPhoto(staffId, storedRef);
    }
  }
  redirect("/portal/account");
}

// KID-55 #5: edit child's details from the About tab.
export async function updateChildDetailsAction(formData: FormData) {
  await ensureSchema();
  const me = await authAccount();
  const childId = String(formData.get("childId") ?? "");
  if (!childId) redirect("/portal/children");
  await assertChildInScope(childId, me);
  // KID-103 / KID-2482: a child can never be edited to have no classroom.
  // Staff also cannot move a child into a classroom they are not assigned to.
  const instituteId = await firstInstituteId();
  const roomId = String(formData.get("roomId") ?? "").trim();
  if (!roomId) redirect(`/portal/children/${childId}?error=classroom`);
  if (instituteId) {
    const room = await getRoom(roomId);
    if (!room || String(room.institute_id ?? "") !== instituteId) {
      redirect(`/portal/children/${childId}?error=classroom`);
    }
    const allowed = await scopedRoomIds(instituteId, me.accountId);
    if (allowed !== null && !allowed.includes(roomId)) {
      redirect("/portal/children?error=scope");
    }
  }
  const { updateChildDetails } = await import("@/lib/store");
  await updateChildDetails(childId, {
    firstName: String(formData.get("firstName") ?? "").trim() || undefined,
    lastName: String(formData.get("lastName") ?? "").trim() || undefined,
    dob: String(formData.get("dob") ?? "") || null,
    gender: String(formData.get("gender") ?? "") || null,
    roomId,
    status: String(formData.get("status") ?? "") || null,
    lastDate: String(formData.get("lastDate") ?? "") || null,
  });
  // KID-477: child profile edits join the audit trail — field names only,
  // the values stay in the record.
  if (instituteId) {
    await recordAuditEvent({
      instituteId,
      actorAccountId: me.accountId,
      action: "update",
      entityType: "child",
      entityId: childId,
      summary: `Updated the profile of ${String(formData.get("firstName") ?? "")} ${String(formData.get("lastName") ?? "")}`.trim(),
      metadata: {
        fields: ["firstName", "lastName", "dob", "gender", "roomId", "status", "lastDate"].filter(
          (f) => formData.get(f) !== null
        ),
      },
    });
  }
  redirect(`/portal/children/${childId}`);
}

// ---- #4b Admin child billing ----
// KID-2570: parent-app write guard. A parent may act only on a child they are
// linked to with the full `parent` relationship (family and pickup links stay
// read-only/limited by the KID-112 action matrix), only inside the request
// tenant, and only while the matching Parents toggle is ON. The toggle is
// re-read here on every write — hiding the form is never the enforcement.
async function assertParentOwnsChild(
  childId: string,
  me: SessionCookie,
  toggle: "childData" | "childContacts"
): Promise<{ child: Record<string, unknown>; instituteId: string }> {
  if (me.role !== "parent") redirect("/portal/dashboard");
  const instituteId = await firstInstituteId();
  const child = childId ? await getChild(childId) : undefined;
  if (!child || !instituteId || String(child.institute_id ?? "") !== instituteId) {
    redirect("/child");
  }
  const role = await familyRoleForChild(me.accountId, childId);
  if (role !== "parent") redirect(`/child/${childId}?error=parentOnly`);
  const allowed =
    toggle === "childData"
      ? await parentChildDataAllowed(instituteId)
      : await parentChildContactsAllowed(instituteId);
  if (!allowed) redirect(`/child/${childId}?error=parentToggle`);
  return { child, instituteId };
}

/** KID-2570: a parent edits their own child's profile + health fields. Room,
 *  enrollment status and last date stay center-managed: they are operational
 *  decisions, not the child's own data. */
export async function updateOwnChildDataAction(formData: FormData) {
  await ensureSchema();
  const me = await authAccount();
  const childId = String(formData.get("childId") ?? "");
  const { instituteId } = await assertParentOwnsChild(childId, me, "childData");

  const firstName = String(formData.get("firstName") ?? "").trim();
  const lastName = String(formData.get("lastName") ?? "").trim();
  if (!firstName || !lastName || firstName.length > 80 || lastName.length > 80) {
    redirect(`/child/${childId}?error=childName`);
  }
  const dobRaw = String(formData.get("dob") ?? "").trim();
  if (dobRaw && !isIsoDate(dobRaw)) redirect(`/child/${childId}?error=childDob`);
  const genderRaw = String(formData.get("gender") ?? "").trim();
  if (genderRaw && genderRaw !== "male" && genderRaw !== "female") {
    redirect(`/child/${childId}?error=childGender`);
  }
  const trimmed = (field: string) => String(formData.get(field) ?? "").trim().slice(0, 2000);

  await updateChildDetails(childId, {
    firstName,
    lastName,
    dob: dobRaw || null,
    gender: genderRaw || null,
  });
  await upsertChildHealth(childId, {
    allergies: trimmed("allergies"),
    conditions: trimmed("conditions"),
    notes: trimmed("healthNotes"),
  });
  await recordAuditEvent({
    instituteId,
    actorAccountId: me.accountId,
    action: "update",
    entityType: "child",
    entityId: childId,
    summary: `Parent updated the profile of ${firstName} ${lastName}`.trim(),
    metadata: { fields: ["firstName", "lastName", "dob", "gender", "health"], by: "parent" },
  });
  revalidatePath(`/child/${childId}`);
  redirect(`/child/${childId}?saved=childData`);
}

/** KID-2570: parent photo upload. KID-2650: the prepared file rides the
 *  presigned path when R2 is configured (the REF was HEAD-verified against the
 *  same caps and re-authorized here through lib/media-finalize.ts); the
 *  multipart path is the same private-object helper the staff fallback uses. */
export async function uploadOwnChildPhotoAction(formData: FormData) {
  await ensureSchema();
  const me = await authAccount();
  if (!(await throttle("upload", RATE_LIMIT_RULES.uploadAccount, me.accountId)).ok) {
    throttledRedirect();
  }
  const childId = String(formData.get("childId") ?? "");
  const { instituteId } = await assertParentOwnsChild(childId, me, "childData");
  // KID-2650: prefer the presigned direct upload; the multipart file remains
  // the fallback. The direct path submits only `fileRef`, so the file check
  // must come after.
  const presigned = await finalizeUploadedRef(formData, {
    purpose: "photo",
    instituteId,
    field: "fileRef",
    actor: { accountId: me.accountId, role: me.role },
    entityType: "child",
    entityId: childId,
  });
  const rawFile = formData.get("file");
  const file = rawFile instanceof File && rawFile.size > 0 ? rawFile : null;
  let photoExt = "";
  if (!presigned.ok) {
    if (!file) redirect(`/child/${childId}?error=photoType`);
    const photo = validatePhotoFile(file!);
    if (!photo.ok) {
      redirect(`/child/${childId}?error=${photo.code === "size" ? "photoSize" : "photoType"}`);
    }
    photoExt = photo.ext;
  }
  let storedRef: string | null = presigned.ok ? presigned.ref : null;
  if (!storedRef && file) {
    if (storageAdminConfigured()) {
      const uploaded = await uploadPrivateObject(
        `child/${childId}/photo-${Date.now()}.${photoExt}`,
        file,
        file.type
      );
      if (uploaded.error || !uploaded.ref) {
        console.error("KID-2570 parent child photo upload failed:", uploaded.error?.message ?? "no provider");
        redirect(`/child/${childId}?error=photoUpload`);
      }
      storedRef = uploaded.ref;
    } else {
      storedRef = `data:${file.type || "image/png"};base64,${Buffer.from(await file.arrayBuffer()).toString("base64")}`;
    }
  }
  if (!storedRef) redirect(`/child/${childId}?error=photoUpload`);
  await updateChildPhoto(childId, storedRef);
  await recordAuditEvent({
    instituteId,
    actorAccountId: me.accountId,
    action: "update",
    entityType: "child",
    entityId: childId,
    summary: "Parent changed the child's photo",
    metadata: { by: "parent" },
  });
  revalidatePath(`/child/${childId}`);
  redirect(`/child/${childId}?saved=childPhoto`);
}

/** KID-2570: parent photo removal (falls back to initials/colour). */
export async function removeOwnChildPhotoAction(formData: FormData) {
  await ensureSchema();
  const me = await authAccount();
  const childId = String(formData.get("childId") ?? "");
  const { instituteId } = await assertParentOwnsChild(childId, me, "childData");
  await updateChildPhoto(childId, null);
  await recordAuditEvent({
    instituteId,
    actorAccountId: me.accountId,
    action: "update",
    entityType: "child",
    entityId: childId,
    summary: "Parent removed the child's photo",
    metadata: { by: "parent" },
  });
  revalidatePath(`/child/${childId}`);
  redirect(`/child/${childId}?saved=childPhoto`);
}

// Contact relationships a parent may set. "no_access" is an access revocation
// and stays an admin-only decision.
const PARENT_CONTACT_RELATIONSHIPS = new Set(["parent", "family", "pickup"]);

async function readParentContactForm(formData: FormData, childId: string) {
  const relationship = String(formData.get("relationship") ?? "").trim();
  if (!PARENT_CONTACT_RELATIONSHIPS.has(relationship)) {
    redirect(`/child/${childId}?error=contactRelationship`);
  }
  const fullName = String(formData.get("fullName") ?? "").trim();
  if (!fullName || fullName.length > 120) redirect(`/child/${childId}?error=contactName`);
  return {
    fullName,
    relationship,
    phone: String(formData.get("phone") ?? "").trim().slice(0, 40) || undefined,
    email: String(formData.get("email") ?? "").trim().slice(0, 200) || undefined,
    isPickup: formData.get("isPickup") === "on",
    isEmergency: formData.get("isEmergency") === "on",
  };
}

/** KID-2570: parents add a contact to their own child. No invite is sent from
 *  this path — invites stay an admin surface. */
export async function addOwnChildContactAction(formData: FormData) {
  await ensureSchema();
  const me = await authAccount();
  const childId = String(formData.get("childId") ?? "");
  const { instituteId } = await assertParentOwnsChild(childId, me, "childContacts");
  const data = await readParentContactForm(formData, childId);
  const contact = await addContact({ childId, ...data });
  await recordAuditEvent({
    instituteId,
    actorAccountId: me.accountId,
    action: "create",
    entityType: "contact",
    entityId: String(contact.id),
    summary: "Parent added a contact",
    metadata: { childId, relationship: data.relationship, by: "parent" },
  });
  revalidatePath(`/child/${childId}`);
  redirect(`/child/${childId}?saved=contacts`);
}

/** KID-2570: parents edit a contact on their own child. The row's real
 *  child_id is the authorization key, never a caller-supplied child. */
export async function updateOwnChildContactAction(formData: FormData) {
  await ensureSchema();
  const me = await authAccount();
  const contactId = String(formData.get("contactId") ?? "").trim();
  const childId = String(formData.get("childId") ?? "");
  const { instituteId } = await assertParentOwnsChild(childId, me, "childContacts");
  const existing = contactId
    ? await queryGet("SELECT child_id FROM contact WHERE id = ?", contactId)
    : undefined;
  if (!existing || String(existing.child_id) !== childId) {
    redirect(`/child/${childId}?error=contactNotFound`);
  }
  const data = await readParentContactForm(formData, childId);
  const { updateContact } = await import("@/lib/store");
  await updateContact(contactId, data);
  await recordAuditEvent({
    instituteId,
    actorAccountId: me.accountId,
    action: "update",
    entityType: "contact",
    entityId: contactId,
    summary: "Parent edited a contact",
    metadata: { childId, relationship: data.relationship, by: "parent" },
  });
  revalidatePath(`/child/${childId}`);
  redirect(`/child/${childId}?saved=contacts`);
}

/** KID-2570: parents remove a contact from their own child. */
export async function deleteOwnChildContactAction(formData: FormData) {
  await ensureSchema();
  const me = await authAccount();
  const contactId = String(formData.get("contactId") ?? "").trim();
  const childId = String(formData.get("childId") ?? "");
  const { instituteId } = await assertParentOwnsChild(childId, me, "childContacts");
  const existing = contactId
    ? await queryGet("SELECT child_id FROM contact WHERE id = ?", contactId)
    : undefined;
  if (!existing || String(existing.child_id) !== childId) {
    redirect(`/child/${childId}?error=contactNotFound`);
  }
  await deleteContact(contactId);
  await recordAuditEvent({
    instituteId,
    actorAccountId: me.accountId,
    action: "delete",
    entityType: "contact",
    entityId: contactId,
    summary: "Parent removed a contact",
    metadata: { childId, by: "parent" },
  });
  revalidatePath(`/child/${childId}`);
  redirect(`/child/${childId}?saved=contacts`);
}

export async function addChildBillingAction(formData: FormData) {
  await ensureSchema();
  const me = await authAccount();
  const instituteId = await firstInstituteId();
  const childId = String(formData.get("childId") ?? "");
  if (!instituteId || !childId) redirect("/portal/children");
  await assertChildInScope(childId, me);
  // KID-489 item 1 (KID-490): a missing/blank currency choice falls back to
  // the center's default currency (seeded EGP), never the old hardcoded CAD.
  const center = instituteId ? await getInstitute(instituteId) : undefined;
  const centerCurrency = normalizeCurrency(center?.default_currency);
  // KID-489 item 2 (KID-491): the payment link is stored PER invoice. A blank
  // field means "no link" (so clearing the center default in the prefill keeps
  // the invoice linkless); an invalid value rejects the whole create with a
  // redirect back to the billing page's banner — no half-written invoice.
  const link = parsePaymentLink(formData.get("paymentLink"));
  if (!link.ok) redirect(`/portal/children/${childId}/billing?error=paymentlink`);
  const billing = await createChildBilling({
    childId,
    instituteId,
    description: String(formData.get("description") ?? ""),
    amountCents: Math.round(Number(formData.get("amountCents") ?? 0)),
    currency: normalizeCurrency(formData.get("currency"), centerCurrency),
    period: String(formData.get("period") ?? "") || undefined,
    dueDate: String(formData.get("dueDate") ?? "") || undefined,
    status: String(formData.get("status") ?? "pending"),
    paymentLink: link.value,
  });
  // KID-477: billing line items are attributed (description + status only).
  if (billing) {
    await recordAuditEvent({
      instituteId,
      actorAccountId: me.accountId,
      action: "create",
      entityType: "child_billing",
      entityId: String(billing.id),
      summary: `Added a billing item (${String(formData.get("description") ?? "")})`,
      metadata: {
        status: String(formData.get("status") ?? "pending"),
        childId,
        ...(link.value ? { hasPaymentLink: true } : {}),
      },
    });
  }
  redirect(`/portal/children/${childId}/billing`);
}

export async function updateBillingStatusAction(formData: FormData) {
  const me = await authAccount();
  const inline = String(formData.get("inline") ?? "") === "1";
  const billingId = String(formData.get("billingId") ?? "");
  const status = String(formData.get("status") ?? "pending");
  const childId = String(formData.get("childId") ?? "");
  if (childId) await assertChildInScope(childId, me);
  if (billingId) {
    const before = await queryGet("SELECT institute_id FROM child_billing WHERE id = ?", billingId);
    await updateChildBilling(billingId, { status });
    // KID-477: status moves are attributed; the amount never rides the trail.
    if (before) {
      await recordAuditEvent({
        instituteId: String(before.institute_id ?? ""),
        actorAccountId: me.accountId,
        action: "update",
        entityType: "child_billing",
        entityId: billingId,
        summary: `Changed a billing item status to ${status}`,
        metadata: { childId },
      });
    }
  }
  if (inline) return { ok: true as const, status };
  redirect(`/portal/children/${childId}/billing`);
}

// ---- KID-489 item 3 (KID-492): the parent's payment-proof upload ----
// A parent attaches a payment screenshot/PDF to one of their OWN family's
// invoices. The action authorizes FIRST (raw-id fail-closed, KID-372), then
// validates the file at the boundary, then uploads, then writes the row —
// so an unsupported/oversize file never creates a partial record. It never
// touches the status column: a proof arriving keeps the invoice pending; the
// center admin reviews the proof and updates the status themselves through
// the existing control. The upload is also the only writer of the proof
// columns, so the admin's derived activity item (recentActivityFeed, fed by
// payment_proof_uploaded_at) appears once per invoice state, never per page
// load.
export async function uploadPaymentProofAction(formData: FormData) {
  const me = await requireAuthSession();
  // KID-1178/F-06: payment proof uploads — per-account budget.
  if (!(await throttle("upload", RATE_LIMIT_RULES.uploadAccount, me.accountId)).ok) {
    throttledRedirect();
  }
  const billingId = String(formData.get("billingId") ?? "");
  const file = formData.get("file") as File | null;
  // The invoice row is the authority for tenancy AND the family check below;
  // authorize before anything else, exactly like the other KID-372 guards.
  const billing = billingId
    ? await queryGet("SELECT id, child_id, institute_id FROM child_billing WHERE id = ?", billingId)
    : null;
  const requestIid = await firstInstituteId();
  if (!billing || !requestIid || String(billing.institute_id ?? "") !== requestIid) {
    // A missing row or a foreign institute is refused fail closed: no data
    // leaks back — the child id this form came from may be forged together
    // with it.
    console.error("KID-492 refused a payment-proof upload by raw id:", me.email);
    redirect(KID372_TENANT_REFUSAL);
  }
  const billingChildId = String(billing!.child_id ?? "");
  const back = `/child/${billingChildId}`;
  // "A parent must not overwrite another family's upload": the session needs
  // its own family_member link to THIS child (a no_access link is not family
  // access). Staff/admin never appear on the parent surface's invoice card.
  const family = await queryGet(
    "SELECT 1 AS ok FROM family_member WHERE account_id = ? AND child_id = ? AND role != 'no_access'",
    me.accountId,
    billingChildId
  );
  if (!family) {
    console.error("KID-492 refused a payment-proof upload with no family link:", me.email);
    redirect(KID372_TENANT_REFUSAL);
  }
  // KID-2453: a direct upload submits only `fileRef`, so check the REF first
  // and validate the multipart file only for the fallback path.
  const presigned = await finalizeUploadedRef(formData, {
    purpose: "proof",
    instituteId: String(billing!.institute_id),
    field: "fileRef",
    actor: { accountId: me.accountId, role: me.role },
    entityType: "billing",
    entityId: billingId,
  });
  let proofExt = "";
  // Boundary validation — before any storage or DB write.
  if (!presigned.ok) {
    if (!file || file.size === 0) redirect(`${back}?error=proofType`);
    const proof = validatePaymentProof(file);
    if (!proof.ok) redirect(`${back}?error=proof${proof.code === "size" ? "Size" : "Type"}`);
    proofExt = proof.ext;
  }
  // Storage upload into the per-invoice folder, following the existing
  // path pattern; a random suffix keeps the object unguessable.
  // KID-1177: proofs are financial documents — they live in kiddy-private
  // now and the row keeps the private REF (rendered through signed URLs),
  // so "unguessable name" is no longer the only wall.
  if (!storageAdminConfigured()) {
    console.error("KID-492 payment proof upload: no storage configured; nothing stored");
    redirect(`${back}?error=proofUpload`);
  }
  let storedRef: string | null = presigned.ok ? presigned.ref : null;
  if (!storedRef && file) {
    const filename = paymentProofFilename(
      String(billing!.institute_id),
      billingId,
      proofExt,
      crypto.randomUUID()
    );
    const uploaded = await uploadPrivateObject(filename, file, file.type);
    if (uploaded.error) {
      console.error("KID-492 payment proof storage upload failed:", uploaded.error.message);
      redirect(`${back}?error=proofUpload`);
    }
    storedRef = uploaded.ref;
  }
  if (!storedRef) redirect(`${back}?error=proofUpload`);
  const reference = String(formData.get("paymentReference") ?? "").trim().slice(0, 200) || null;
  // Only now the row is touched — columns move together, status untouched.
  await setChildBillingPaymentProof(billingId, {
    proofUrl: storedRef,
    proofUploadedAt: new Date().toISOString(),
    reference,
  });
  // KID-477: attribution without URL data on the trail.
  await recordAuditEvent({
    instituteId: String(billing!.institute_id),
    actorAccountId: me.accountId,
    action: "update",
    entityType: "child_billing",
    entityId: billingId,
    summary: "Payment proof uploaded for an invoice",
    metadata: { childId: billingChildId, hasPaymentProof: true },
  });
  redirect(`${back}?proof=uploaded`);
}

// ---- KID-737: the daycare owner's subscription-payment proof ----
// The same authorize -> validate -> upload -> write chain as the parent proof
// above, but for the DAYCARE'S OWN subscription invoices (daycare_invoice):
// an owner attaches a payment screenshot/PDF to one of their daycare's unpaid
// invoices before paying via the platform Instapay link. Role, tenancy and
// invoice-status checks run BEFORE any storage or database write, so a wrong
// caller never leaves a partial record. The upload never writes the status
// column: the platform operator reviews the proof and keeps marking the
// invoice paid through the existing control, and the proof stays visible for
// history afterwards. A replacement upload before payment replaces the whole
// proof snapshot (three columns move together — lib/billing.ts writer).
export async function uploadDaycareInvoiceProofAction(formData: FormData) {
  // Paying an overdue invoice is how read-only is lifted — always allowed.
  const me = await requireAuthSession({ allowReadOnly: true });
  // KID-1178/F-06: invoice proof uploads — per-account budget.
  if (!(await throttle("upload", RATE_LIMIT_RULES.uploadAccount, me.accountId)).ok) {
    throttledRedirect();
  }
  const invoiceId = String(formData.get("invoiceId") ?? "");
  const file = formData.get("file") as File | null;
  const back = "/portal/account-billing";
  // Owner-only: admins and staff do not pay the daycare's subscription; the
  // page tabs agree (exact-owner gate), a forged POST must not drift.
  if (!isOwnerRole(me.role)) {
    console.error("KID-737 refused a subscription payment-proof upload by a non-owner role:", me.email);
    redirect(KID372_TENANT_REFUSAL);
  }
  // KID-372: the raw invoice id alone is not authorization — the row's
  // institute must match the REQUEST tenant (a foreign id is a refusal with
  // no leak, never a first-institute fallback).
  const requestIid = await firstInstituteId();
  const invoice = invoiceId
    ? await queryGet("SELECT id, institute_id, status FROM daycare_invoice WHERE id = ?", invoiceId)
    : null;
  if (!invoice || !requestIid || String(invoice.institute_id ?? "") !== requestIid) {
    console.error("KID-737 refused a subscription payment-proof upload by raw id:", me.email);
    redirect(KID372_TENANT_REFUSAL);
  }
  // A proof rides an UNPAID invoice only: a paid invoice no longer accepts
  // one (fail closed BEFORE validation/storage), and only pending/overdue
  // rows exist on this surface — anything else is refused at the boundary.
  const status = String(invoice!.status ?? "");
  if (status !== "pending" && status !== "overdue") {
    console.error("KID-737 refused a payment-proof upload for invoice status:", status);
    redirect(`${back}?proofError=paid`);
  }
  // KID-2453: a direct upload submits only `fileRef`, so check the REF first
  // and validate the multipart file only for the fallback path.
  const presigned = await finalizeUploadedRef(formData, {
    purpose: "proof",
    instituteId: String(invoice!.institute_id),
    field: "fileRef",
    actor: { accountId: me.accountId, role: me.role },
    entityType: "invoice",
    entityId: invoiceId,
  });
  let proofExt = "";
  // Boundary validation — before any storage or DB write.
  if (!presigned.ok) {
    if (!file || file.size === 0) redirect(`${back}?proofError=proofType`);
    const proof = validatePaymentProof(file);
    if (!proof.ok) redirect(`${back}?proofError=proof${proof.code === "size" ? "Size" : "Type"}`);
    proofExt = proof.ext;
  }
  // Storage upload into the per-invoice folder under the same payments/
  // root the parent proofs use; the random suffix keeps the object
  // unguessable to another daycare.
  // KID-1177: kiddy-private + a stored private REF — see the KID-492 note.
  if (!storageAdminConfigured()) {
    console.error("KID-737 payment proof upload: no storage configured; nothing stored");
    redirect(`${back}?proofError=proofUpload`);
  }
  let storedRef: string | null = presigned.ok ? presigned.ref : null;
  if (!storedRef && file) {
    const filename = paymentProofFilename(
      String(invoice!.institute_id),
      invoiceId,
      proofExt,
      crypto.randomUUID()
    );
    const uploaded = await uploadPrivateObject(filename, file, file.type);
    if (uploaded.error) {
      console.error("KID-737 payment proof storage upload failed:", uploaded.error.message);
      redirect(`${back}?proofError=proofUpload`);
    }
    storedRef = uploaded.ref;
  }
  if (!storedRef) redirect(`${back}?proofError=proofUpload`);
  const reference = String(formData.get("paymentReference") ?? "").trim().slice(0, 200) || null;
  // Only now the row is touched — the three proof columns move together,
  // the status column is untouched.
  const { setDaycareInvoicePaymentProof } = await import("@/lib/billing");
  await setDaycareInvoicePaymentProof(invoiceId, {
    proofUrl: storedRef,
    proofUploadedAt: new Date().toISOString(),
    reference,
  });
  // KID-477: attribution without URL data on the trail.
  await recordAuditEvent({
    instituteId: String(invoice!.institute_id),
    actorAccountId: me.accountId,
    action: "update",
    entityType: "daycare_invoice",
    entityId: invoiceId,
    summary: "Payment proof uploaded for a subscription invoice",
    metadata: { statusBefore: status, hasPaymentProof: true },
  });
  redirect(`${back}?proof=uploaded`);
}

// ---- KID-745: the operator's signed daycare contract ----
// The per-daycare settings page (the same gear-icon surface as
// updateDaycareBillingAction) carries a signed-contract upload. Operator-only
// (requirePlatformOperator — a non-operator POST is bounced to /login before
// anything else), authorize -> validate -> upload -> write, the same chain as
// the two proof uploads above. A replacement upload replaces the whole signed
// snapshot (lib/contract.ts writer); every upload records exactly one audit
// event carrying ids only — never the URL and never file content.
export async function uploadDaycareContractAction(formData: FormData) {
  const operator = await requirePlatformOperator();
  const instituteId = String(formData.get("instituteId") ?? "");
  const file = formData.get("file") as File | null;
  // The daycare must exist: the raw id alone is not a row, and the settings
  // surface is reachable only through a known institute id.
  const inst = instituteId
    ? await queryGet("SELECT id FROM institute WHERE id = ?", instituteId)
    : null;
  if (!inst) redirect("/platform?error=missing-id");
  const back = `/platform/daycares/${instituteId}/settings/billing`;
  // Boundary validation — before any storage or DB write. Wrong type,
  // oversize and empty files are refused with a localized error code.
  if (!file || file.size === 0) redirect(`${back}?error=contractType`);
  const contract = validateContract(file);
  if (!contract.ok) {
    redirect(`${back}?error=contract${contract.code === "size" ? "Size" : "Type"}`);
  }
  // Storage upload into the per-daycare contracts folder. KID-1177: the
  // long random suffix is no longer the confidentiality story — the object
  // goes to kiddy-private and the row keeps the private REF.
  if (!storageAdminConfigured()) {
    console.error("KID-745 contract upload: no storage configured; nothing stored");
    redirect(`${back}?error=contractUpload`);
  }
  const filename = contractStorageFilename(instituteId, contract.ext, crypto.randomUUID());
  // KID-2453: the operator surface has no tenant session, so this stays a
  // server-side upload — through the adapter, which prefers R2 when set.
  const uploaded = await uploadPrivateObject(filename, file, file.type);
  if (uploaded.error || !uploaded.ref) {
    console.error("KID-745 contract storage upload failed:", uploaded.error?.message ?? "no provider");
    redirect(`${back}?error=contractUpload`);
  }
  // Only now the row is touched — replace-or-create, the three signed
  // columns + uploader move together, the draft columns stay untouched.
  const { setDaycareContractSigned } = await import("@/lib/contract");
  await setDaycareContractSigned(instituteId, {
    signedUrl: uploaded.ref,
    signedFileName: String(file.name ?? "").slice(0, 200),
    signedUploadedAt: new Date().toISOString(),
    uploadedByAccountId: operator.accountId,
  });
  // KID-477: every upload is an audit event — actor + daycare + flag only,
  // never the URL, filename or file content.
  await recordAuditEvent({
    instituteId,
    actorAccountId: operator.accountId,
    action: "update",
    entityType: "daycare_contract",
    entityId: instituteId,
    summary: "Signed daycare contract uploaded",
    metadata: { contractUpload: true },
  });
  revalidatePath(back);
  redirect(`${back}?contract=uploaded`);
}

// ---- #8 Newsfeed likes (client calls this) ----
export async function toggleLikeAction(formData: FormData) {
  const me = await authAccount();
  // KID-112: pickup accounts may only register pickup time — no likes.
  await assertFamilyAction(me, "toggleLike");
  const postId = String(formData.get("postId") ?? "");
  const referer = (await headers()).get("referer") || "/portal/newsfeed";
  const back = pathAndQuery(referer);
  // KID-2590: client like buttons ask for the updated like state inline;
  // legacy non-inline callers keep the old redirect behavior.
  const inline = String(formData.get("inline") ?? "") === "1";
  if (postId) {
    // KID-2535/F-03: same visibility gate as commenting — resolve the post in
    // the request tenant first and refuse before the like row moves.
    const instituteId = await firstInstituteId();
    if (!instituteId || !(await newsfeedPostVisibleToAccount(instituteId, me.accountId, me.role, postId))) {
      console.error("KID-2535 refused a like on an invisible or foreign post:", me.email);
      if (inline) return { ok: false as const, error: "forbidden" as const };
      redirect(withQueryParam(back, "likeError", "forbidden"));
    }
    const result = await toggleLike(postId, me.accountId, instituteId);
    // KID-477: likes/unlikes are attributed one-row-per-toggle.
    const post = await queryGet(
      "SELECT institute_id FROM newsfeed_post WHERE id = ? AND institute_id = ?",
      postId,
      instituteId
    );
    if (post) {
      await recordAuditEvent({
        instituteId: String(post.institute_id ?? ""),
        actorAccountId: me.accountId,
        action: result.liked ? "like" : "unlike",
        entityType: "newsfeed_post",
        entityId: postId,
        summary: result.liked ? "Liked a newsfeed post" : "Removed a like on a newsfeed post",
      });
    }
    if (inline) {
      const likers = await listPostLikers(postId);
      return {
        ok: true as const,
        postId,
        liked: result.liked,
        like_count: likers.length,
        likers: likers.map((l: any) => ({
          id: String(l.id),
          full_name: String(l.full_name),
          role: String(l.role),
        })),
      };
    }
  }
  if (inline) return { ok: false as const, error: "forbidden" as const };
  redirect(referer);
}

// KID-2487: staff tag/untag children on a newsfeed post photo. The store
// enforces the room scope and the audience guard; this action only adds the
// audit trail and turns the structured result into a visible outcome.
export async function setNewsfeedPhotoTagsAction(formData: FormData) {
  const me = await authAccount();
  const inline = String(formData.get("inline") ?? "") === "1";
  const postId = String(formData.get("postId") ?? "");
  const instituteId = await firstInstituteId();
  const referer = (await headers()).get("referer") || "/portal/newsfeed";
  const back = pathAndQuery(referer);
  // KID-2570: the Parents > "Tag children in newsfeed media" toggle governs
  // every parent tagging path (the staff media-tagging surface is unaffected).
  // Checked before any write so a future parent posting/tagging UI cannot
  // bypass it from the client.
  if (me.role === "parent" && !(await parentMediaTaggingAllowed(String(instituteId)))) {
    if (inline) return { ok: false as const, error: "disabled" as const };
    redirect(withQueryParam(back, "tagError", "disabled"));
  }
  const canTag = me.role === "owner" || me.role === "admin" || me.role === "staff";
  if (!canTag || !postId || !instituteId) {
    if (inline) return { ok: false as const, error: "forbidden" as const };
    redirect(withQueryParam(back, "tagError", "forbidden"));
  }
  const childIds = formData.getAll("childIds").map((id) => String(id)).filter(Boolean);
  const result = await setNewsfeedPhotoTags({
    instituteId: String(instituteId),
    accountId: me.accountId,
    role: me.role,
    postId,
    childIds,
  });
  if (result.ok) {
    await recordAuditEvent({
      instituteId: String(instituteId),
      actorAccountId: me.accountId,
      action: "update",
      entityType: "newsfeed_post",
      entityId: postId,
      summary: "Updated photo tags on a newsfeed post",
      metadata: { taggedChildren: result.taggedChildIds.length },
    });
    if (inline) return { ok: true as const, taggedChildIds: result.taggedChildIds };
    revalidatePath(pathOnly(back));
    redirect(withQueryParam(back, "tagged", "1"));
  }
  if (inline) return { ok: false as const, error: result.error ?? "audience" };
  revalidatePath(pathOnly(back));
  redirect(withQueryParam(back, "tagError", result.error ?? "audience"));
}

function pathOnly(url: string): string {
  try {
    return new URL(url, "http://kiddy.local").pathname || "/portal/newsfeed";
  } catch {
    return "/portal/newsfeed";
  }
}

function pathAndQuery(url: string): string {
  try {
    const parsed = new URL(url, "http://kiddy.local");
    return parsed.pathname + parsed.search;
  } catch {
    return "/portal/newsfeed";
  }
}

function withQueryParam(url: string, key: string, value: string): string {
  try {
    const parsed = new URL(url, "http://kiddy.local");
    parsed.searchParams.set(key, value);
    return parsed.pathname + parsed.search;
  } catch {
    return url;
  }
}

// ---- #3 Newsfeed post with local-drive attachment (no URL field) ----
export async function createNewsfeedWithAttachmentAction(formData: FormData) {
  const me = await authAccount();
  // KID-1178/F-06: newsfeed attachment uploads — per-account budget.
  if (!(await throttle("upload", RATE_LIMIT_RULES.uploadAccount, me.accountId)).ok) {
    throttledRedirect();
  }
  await ensureSchema();
  const instituteId = await firstInstituteId();
  const body = String(formData.get("body") ?? "");
  let mediaUrl: string | undefined;
  const attachment = formData.get("attachment");
  const rawAttachmentRef = String(formData.get("attachmentRef") ?? "").trim();
  // KID-2453: direct-upload REF first; the multipart file is the fallback.
  const presigned = await finalizeUploadedRef(formData, {
    purpose: "newsfeed",
    instituteId: String(instituteId ?? ""),
    field: "attachmentRef",
    actor: { accountId: me.accountId, role: me.role },
  });
  if (presigned.ok) {
    mediaUrl = presigned.ref;
  } else if (attachment instanceof File && attachment.size > 0) {
    // KID-2450: the client prepares the photo/video first; this is the
    // server mirror (type + byte cap + MP4/MOV duration) for old clients.
    // KID-2509: videos may use the 30 MB direct-upload cap; photos keep the
    // newsfeed ceiling.
    const media = validateMediaAttachment(
      attachment,
      maxUploadBytesFor("newsfeed", attachment.type)
    );
    if (!media.ok) redirect("/portal/newsfeed?error=attachment");
    const buf = Buffer.from(await attachment.arrayBuffer());
    if (media.kind === "video") {
      const seconds = mp4DurationSeconds(buf);
      if (seconds !== null && seconds > MAX_VIDEO_DURATION_SECONDS) {
        redirect("/portal/newsfeed?error=attachment");
      }
    }
    const mime = attachment.type || "application/octet-stream";
    if (storageAdminConfigured()) {
      const uploadedObject = await uploadPrivateObject(
        `newsfeed/${String(instituteId ?? "")}/${crypto.randomUUID()}.${media.ext}`,
        attachment,
        mime
      );
      if (uploadedObject.error || !uploadedObject.ref) {
        console.error("KID-2453 newsfeed upload failed:", uploadedObject.error?.message ?? "no provider");
        redirect("/portal/newsfeed?error=attachment");
      }
      mediaUrl = uploadedObject.ref;
    } else {
      mediaUrl = `data:${mime};base64,${buf.toString("base64")}`;
    }
  } else if (rawAttachmentRef) {
    // KID-2509 record-after-success: a REF that failed verification must never
    // be dropped silently. Refuse the post instead of publishing without the
    // attachment the author selected.
    console.error("KID-2509 refused an invalid newsfeed attachment REF");
    redirect("/portal/newsfeed?error=attachment");
  }

  // KID-53 #1 / KID-104 #6: pre-defined recipient channels scoped by role.
  // The helper also enforces on the server that only admins may use Center.
  const tagChildIds = await resolveNewsfeedRecipients(formData, me, instituteId);
  // KID-2569: per-post comments override (hidden "0" + checkbox "1").
  const allowComments =
    formData.get("allowComments") === null
      ? undefined
      : formData.getAll("allowComments").includes("1");
  if (body) {
    const post = await createNewsfeedPost({ instituteId, accountId: me.accountId, body, mediaUrl, tagChildIds, allowComments });
    // KID-477: one audit row per newsfeed post (never the body text).
    if (instituteId) {
      await recordAuditEvent({
        instituteId,
        actorAccountId: me.accountId,
        action: "create",
        entityType: "newsfeed_post",
        entityId: String(post.id),
        summary: "Posted to the newsfeed",
        metadata: { taggedChildren: tagChildIds.length, hasMedia: !!mediaUrl, allowComments: Number(post.allow_comments ?? 1) === 1 },
      });
    }
  }
  redirect("/portal/newsfeed");
}

// ---- KID-47 Round 6: homework assign (#8) ----
export async function assignHomeworkAction(formData: FormData) {
  const me = await authAccount();
  await ensureSchema();
  // KID-2660: homework no longer broadcasts to the newsfeed — parents read it
  // on their own Homework tab, so the post fan-out (and its import) is gone.
  const { createHomework, listChildren } = await import("@/lib/store");
  const instituteId = await requireInstitute();
  const title = String(formData.get("title") ?? "").trim();
  if (instituteId && title) {
    const isAdmin = isAdminRole(me.role);
    // KID-2482: the composer now uses the classroom-aware recipients picker.
    // Resolve the same audience the newsfeed/activities composers use, then
    // create one row per targeted child, or one center-wide row.
    const hasAudienceFields =
      formData.get("recipientChannel") !== null || formData.getAll("childIds").length > 0;
    let centerWide = false;
    let targetChildIds: string[] = [];
    if (hasAudienceFields) {
      const audience = await resolveRecipientAudience(formData, me, instituteId);
      if (audience.channel === "center") {
        centerWide = true;
      } else if (audience.channel === "rooms" || audience.channel === "children") {
        targetChildIds = Array.from(new Set(audience.childIds));
        if (targetChildIds.length === 0) redirect("/portal/learning/homework?error=scope");
      } else if (isAdmin) {
        // Nothing picked: keep the old "All children" default for admins.
        centerWide = true;
      } else {
        redirect("/portal/learning/homework?error=scope");
      }
    } else {
      // Back-compat with the old single-child form/API.
      const childId = String(formData.get("childId") ?? "") || undefined;
      if (childId) {
        await assertChildInScope(childId, me);
        targetChildIds = [childId];
      } else if (isAdmin) {
        centerWide = true;
      } else {
        redirect("/portal/learning/homework?error=scope");
      }
    }
    const dueDate = String(formData.get("dueDate") ?? "") || undefined;
    const description = String(formData.get("description") ?? "");
    if (centerWide) {
      await createHomework({
        instituteId,
        title,
        description,
        dueDate,
        accountId: me.accountId,
      });
      targetChildIds = (await listChildren(instituteId, { accountId: me.accountId })).map((c) =>
        String(c.id)
      );
    } else {
      for (const childId of targetChildIds) {
        await createHomework({
          instituteId,
          childId,
          title,
          description,
          dueDate,
          accountId: me.accountId,
        });
      }
    }
    // KID-2660: homework no longer broadcasts to the newsfeed — families read
    // it on their own Homework tab. Already-published posts from before this
    // change stay (no retroactive deletion).
  }
  redirect("/portal/learning/homework");
}

// ---- KID-2660: homework status (Done / Pending) — parents AND staff ----
// Last update wins: whichever surface writes last owns the status, and every
// write appends to the history trail (lib/store.setHomeworkStatus). All
// authorization is resource-anchored in the store (family_member row for
// parents, KID-103 classroom scoping for staff); a refused write redirects
// to the tenant-refusal page like every other cross-tenant attempt.
export async function setHomeworkStatusAction(formData: FormData) {
  const me = await authAccount();
  await ensureSchema();
  const { setHomeworkStatusForAccount, HOMEWORK_STATUS_VALUES } = await import("@/lib/store");
  const homeworkId = String(formData.get("homeworkId") ?? "");
  const childId = String(formData.get("childId") ?? "");
  const status = String(formData.get("status") ?? "");
  const returnTo = String(formData.get("returnTo") ?? "");
  if (!homeworkId || !childId || !(HOMEWORK_STATUS_VALUES as string[]).includes(status)) {
    redirect(returnTo || "/portal/learning/homework");
  }
  try {
    const { instituteId } = await setHomeworkStatusForAccount({
      homeworkId,
      childId,
      status: status as "no_reply" | "done" | "pending",
      accountId: me.accountId,
      role: me.role,
    });
    // KID-477: a status decision is a record mutation — attributed per actor.
    await recordAuditEvent({
      instituteId,
      actorAccountId: me.accountId,
      action: "update",
      entityType: "homework_status",
      entityId: homeworkId,
      summary: `Set homework status to “${status}”`,
      metadata: { childId, status, role: me.role },
    });
  } catch (err) {
    console.error("KID-2660 homework status write refused:", err);
    redirect(KID372_TENANT_REFUSAL);
  }
  revalidatePath("/child/homework");
  revalidatePath("/portal/learning/homework");
  redirect(returnTo || "/portal/learning/homework");
}

// ---- KID-47 Round 6: supplies (#9) ----
export async function createSupplyAction(formData: FormData) {
  const me = await authAccount();
  await ensureSchema();
  const { createSupply, createNewsfeedPost, listChildren } = await import("@/lib/store");
  const instituteId = await requireInstitute();
  const title = String(formData.get("title") ?? "").trim();
  if (instituteId && title) {
    // KID-2479: an optional child turns a centre-wide request into a request
    // for one child. The id is authorized against the signed-in account's
    // scope before it reaches the write (never trust a raw form id).
    const childId = String(formData.get("childId") ?? "").trim() || undefined;
    if (childId) await assertChildInScope(childId, me);
    const quantity = Number(formData.get("quantity") ?? 1) || 1;
    const unit = String(formData.get("unit") ?? "pcs");
    const notes = String(formData.get("notes") ?? "");
    const supply = await createSupply({
      instituteId,
      childId,
      title,
      quantity,
      unit,
      notes,
      accountId: me.accountId,
    });
    // KID-477: supply requests are on the trail (title only).
    if (supply) {
      await recordAuditEvent({
        instituteId,
        actorAccountId: me.accountId,
        action: "create",
        entityType: "supply_request",
        entityId: String(supply.id),
        summary: `Requested supplies (${title})`,
        metadata: childId ? { quantity, unit, childId } : { quantity, unit },
      });
    }
    // Notify parents of updates via newsfeed. KID-47 fix: the parent app
    // filters the newsfeed strictly by child tags. KID-2482: the composer now
    // has a classroom-aware recipients picker, so the tags follow the picked
    // audience; no pick keeps the old centre-wide broadcast.
    // KID-2479: a child-specific request tags only that child, so other
    // parents do not see a request that is not for them.
    try {
      let tagChildIds: string[] = [];
      if (childId) {
        tagChildIds = [childId];
      } else {
        const hasAudienceFields =
          formData.get("recipientChannel") !== null || formData.getAll("childIds").length > 0;
        if (hasAudienceFields) {
          const audience = await resolveRecipientAudience(formData, me, instituteId);
          if (audience.channel === "center" || audience.channel === "") {
            tagChildIds = (await listChildren(instituteId)).map((c) => String(c.id));
          } else {
            tagChildIds = Array.from(new Set(audience.childIds));
          }
        } else {
          tagChildIds = (await listChildren(instituteId)).map((c) => String(c.id));
        }
      }
      if (tagChildIds.length > 0) {
        await createNewsfeedPost({
          instituteId,
          accountId: me.accountId,
          body: `Supplies needed: ${title} × ${quantity} ${unit}${notes ? ` — ${notes}` : ""}`,
          tagChildIds,
        });
      }
    } catch {}
  }
  redirect("/portal/supplies");
}

export async function updateSupplyStatusAction(formData: FormData) {
  const me = await authAccount();
  const inline = String(formData.get("inline") ?? "") === "1";
  await ensureSchema();
  const { updateSupplyStatus, createNewsfeedPost, listChildren } = await import("@/lib/store");
  const { queryGet } = await import("@/lib/db");
  const instituteId = await requireInstitute();
  const id = String(formData.get("id") ?? "");
  const status = String(formData.get("status") ?? "needed");
  if (id) {
    // KID-372: the raw supply id is not authorization — any signed-in
    // account could previously flip another center's supply status (and fire
    // a newsfeed post about it). The reminder must belong to the request
    // tenant before the write and the side effect.
    await assertInstituteOwned(me, "supply_request", id, "institute_id");
    const before = await queryGet("SELECT institute_id, title FROM supply_request WHERE id = ?", id);
    await updateSupplyStatus(id, status);
    // KID-477: status flips are attributed.
    if (before) {
      await recordAuditEvent({
        instituteId: String(before.institute_id ?? ""),
        actorAccountId: me.accountId,
        action: "update",
        entityType: "supply_request",
        entityId: id,
        summary: `Marked supplies (${String(before.title ?? "")}) as ${status}`,
      });
    }
    // KID-47 fix (#9 "parents get notified of updates"): post status changes
    // to the parent-visible (tagged) newsfeed thread.
    try {
      const supply = instituteId ? await queryGet("SELECT * FROM supply_request WHERE id = ?", id) : undefined;
      if (supply && instituteId) {
        const tagChildIds = (await listChildren(instituteId)).map((c) => String(c.id));
        if (tagChildIds.length > 0) {
          await createNewsfeedPost({
            instituteId,
            accountId: me.accountId,
            body: `Supplies update: ${String(supply.title)} is now ${status}`,
            tagChildIds,
          });
        }
      }
    } catch {}
  }
  if (inline) return { ok: true as const, status };
  redirect("/portal/supplies");
}

// ---- KID-47 Round 6: staff schedules (#13) ----
// KID-2483: optional specific date (overrides the weekly pattern), per-shift
// rooms, and concrete daily/weekly duplication over a date range.
export async function createStaffScheduleAction(formData: FormData) {
  const me = await authAccount();
  await ensureSchema();
  const {
    createStaffSchedule,
    createStaffScheduleSeries,
    scopedRoomIds,
  } = await import("@/lib/store");
  const { isIsoDate, repeatDates } = await import("@/lib/staff-schedule");
  const instituteId = await firstInstituteId();
  const fail = (code: string) => redirect(`/portal/staff/schedule?error=${code}`);

  const staffId = String(formData.get("staffId") ?? "");
  // KID-2502: schedule management is admin-only now; non-admin staff keep
  // their own schedule on their profile's Calendar tab and never write here.
  // KID-2571: a custom role that granted the Staff-schedule page writes the
  // schedule like a built-in admin.
  if (!isAdminRole(me.role) && !(await customPageGranted(me.accountId, "staff-schedule"))) {
    const myStaffId = await staffIdForAccount(me.accountId);
    redirect(myStaffId ? `/portal/staff/${myStaffId}` : "/portal/staff");
  }
  if (!staffId) redirect("/portal/staff/schedule");
  // KID-2579/F-3: only the rooms were tenant-checked; a forwarded staffId let
  // a foreign manager create a shift against another center's staff member.
  await assertInstituteOwned(me, "staff", staffId, "institute_id");

  const scheduleDate = String(formData.get("scheduleDate") ?? "").trim();
  if (scheduleDate && !isIsoDate(scheduleDate)) fail("date");

  const timePattern = /^([01]\d|2[0-3]):[0-5]\d$/;
  const startTime = String(formData.get("startTime") ?? "08:00");
  const endTime = String(formData.get("endTime") ?? "16:00");
  if (!timePattern.test(startTime) || !timePattern.test(endTime)) fail("time");

  const repeat = String(formData.get("repeat") ?? "none");
  if (!["none", "daily", "weekly"].includes(repeat)) fail("repeat");

  let dates: string[] = [];
  if (repeat !== "none") {
    const repeatUntil = String(formData.get("repeatUntil") ?? "").trim();
    if (!scheduleDate || !isIsoDate(repeatUntil)) fail("range");
    dates = repeatDates(scheduleDate, repeatUntil, repeat === "weekly" ? "weekly" : "daily");
    if (dates.length === 0) fail("range");
  }

  // The form only ever offers this tenant's rooms; a forged id must still be
  // refused. Non-admins are further limited to their assigned classrooms.
  const roomIds = Array.from(
    new Set(formData.getAll("roomIds").map((value) => String(value)).filter(Boolean))
  );
  for (const roomId of roomIds) {
    await assertInstituteOwned(me, "room", roomId, "institute_id");
  }
  if (roomIds.length > 0 && !isAdminRole(me.role) && instituteId) {
    const allowed = await scopedRoomIds(instituteId, me.accountId);
    if (allowed !== null && roomIds.some((roomId) => !allowed.includes(roomId))) fail("rooms");
  }

  const base = {
    staffId,
    startTime,
    endTime,
    notes: String(formData.get("notes") ?? ""),
    roomIds,
  };
  if (repeat === "none") {
    await createStaffSchedule({
      ...base,
      scheduleDate: scheduleDate || null,
      dayOfWeek: Number(formData.get("dayOfWeek") ?? 1),
    });
  } else {
    await createStaffScheduleSeries({ ...base, dates });
  }
  redirect("/portal/staff/schedule");
}

export async function deleteStaffScheduleAction(formData: FormData) {
  const me = await authAccount();
  const { deleteStaffSchedule } = await import("@/lib/store");
  const id = String(formData.get("id") ?? "");
  // KID-2502: schedule management is admin-only now.
  // KID-2571: the same custom-role Staff-schedule grant writes here too.
  if (!isAdminRole(me.role) && !(await customPageGranted(me.accountId, "staff-schedule"))) {
    const myStaffId = await staffIdForAccount(me.accountId);
    redirect(myStaffId ? `/portal/staff/${myStaffId}` : "/portal/staff");
  }
  if (id) {
    // KID-2579/F-3: the raw schedule id was the only authorization. Resolve
    // schedule -> staff -> institute so a foreign id deletes nothing.
    await assertInstituteOwned(
      me,
      "staff_schedule s JOIN staff st ON st.id = s.staff_id",
      id,
      "st.institute_id",
      "",
      "s.id"
    );
    await deleteStaffSchedule(id);
  }
  redirect("/portal/staff/schedule");
}

// ---- KID-47 Round 6 / KID-107: notification prefs live on Account Settings ----
export async function saveNotificationPrefsAction(formData: FormData) {
  const me = await authAccount();
  const inline = String(formData.get("inline") ?? "") === "1";
  await ensureSchema();
  const { setNotificationPref, NOTIFICATION_ACTIVITIES } = await import("@/lib/store");
  for (const activity of NOTIFICATION_ACTIVITIES as readonly string[]) {
    for (const channel of ["email", "inapp"]) {
      const key = `${activity}_${channel}`;
      await setNotificationPref(me.accountId, activity, channel, formData.get(key) === "on");
    }
  }
  if (inline) return { ok: true as const };
  redirect("/portal/account?saved=1");
}

// ---- KID-474: parent notification center + preferences ----
export async function markNotificationReadAction(formData: FormData) {
  const me = await authAccount();
  const inline = String(formData.get("inline") ?? "") === "1";
  await ensureSchema();
  const { markAllNotificationsRead, markNotificationRead, unreadNotificationCount } = await import("@/lib/store");
  const id = String(formData.get("id") ?? "");
  if (id === "all") {
    await markAllNotificationsRead(me.accountId);
  } else if (id) {
    await markNotificationRead(me.accountId, id);
  }
  if (inline) {
    return { ok: true as const, unread: await unreadNotificationCount(me.accountId) };
  }
  // KID-685: the read action is shared by both shells now — the parent center
  // (/child/notifications) and the staff/admin center (/portal/notifications).
  // Both server surfaces must refresh, or a portal bell keeps a cleared count.
  revalidatePath("/child/notifications");
  revalidatePath("/portal/notifications");
}

export async function saveParentNotificationPrefsAction(formData: FormData) {
  const me = await authAccount();
  const inline = String(formData.get("inline") ?? "") === "1";
  await ensureSchema();
  const { setNotificationPref, PARENT_NOTIFICATION_ACTIVITIES } = await import("@/lib/store");
  for (const activity of PARENT_NOTIFICATION_ACTIVITIES as readonly string[]) {
    // KID-480: the user-visible push checkbox (channel 'push') joins the
    // per-activity opt-out matrix; emitNotifications gates pushes on it.
    for (const channel of ["email", "inapp", "push"]) {
      const key = `${activity}_${channel}`;
      await setNotificationPref(me.accountId, activity, channel, formData.get(key) === "on");
    }
  }
  if (inline) return { ok: true as const };
  revalidatePath("/child/notifications");
  redirect("/child/settings?saved=1");
}

// ---- KID-47 Round 6: shareable form link (#26) ----
export async function generateFormShareLinkAction(formData: FormData) {
  // KID-372: authed was the only gate — formId came in raw and minted a
  // public share token for ANOTHER center's form. The form must belong to the
  // request tenant before a token is minted for it.
  const me = await requireAuthSession();
  const inline = String(formData.get("inline") ?? "") === "1";
  const { ensureFormShareToken } = await import("@/lib/store");
  const formId = String(formData.get("formId") ?? "");
  let token: string | null = null;
  if (formId) {
    await assertInstituteOwned(me, "form_template", formId, "institute_id");
    token = await ensureFormShareToken(formId);
  }
  if (inline) return token ? { ok: true as const, token } : { ok: false as const, error: "invalid" as const };
  redirect("/portal/forms");
}

// Public (no-login) parent submission via share token
export async function submitPublicFormAction(formData: FormData) {
  await ensureSchema();
  const {
    saveFormResponse,
    getFormByShareToken,
    findFormResponseForRespondent,
    DuplicateFormResponseError,
  } = await import("@/lib/store");
  const token = String(formData.get("token") ?? "");
  const form = token ? await getFormByShareToken(token) : undefined;
  if (!form) redirect("/");
  const formId = String(form.id);
  // KID-2587: always bind a public submission to an HttpOnly respondent-id
  // cookie for this browser, and also record the signed-in account when
  // present. Repeated submits from the same browser are blocked by the cookie
  // key even after logout; the same account in another browser is blocked by
  // the account id check.
  const cookieStore = await cookies();
  const session = readSessionFromCookieValue(cookieStore.get(SESSION_COOKIE)?.value);
  const accountId = session?.accountId;
  let respondentId = readFormRespondentId(cookieStore.get(FORM_RESPONDENT_COOKIE)?.value);
  if (!respondentId) {
    respondentId = crypto.randomUUID();
    cookieStore.set(
      FORM_RESPONDENT_COOKIE,
      respondentId,
      sessionCookieOptions(365 * 24 * 60 * 60)
    );
  }
  const respondentKey = formRespondentAnonKey(respondentId);
  const existing = await findFormResponseForRespondent(formId, {
    accountId,
    respondentKey,
  });
  if (existing) redirect(`/forms/f/${token}?already=1`);
  const answers: Record<string, string> = {};
  for (let i = 0; i < 20; i++) {
    answers[`field_${i}`] = String(formData.get(`field_${i}`) ?? "").trim();
  }
  try {
    await saveFormResponse({
      formId,
      accountId,
      respondentKey,
      answersJson: JSON.stringify(answers),
    });
  } catch (err) {
    if (err instanceof DuplicateFormResponseError) {
      redirect(`/forms/f/${token}?already=1`);
    }
    throw err;
  }
  redirect(`/forms/f/${token}?sent=1`);
}

// ---- KID-53 part 2 ----

// Staff presence / availability status (staff profile card).
export async function logStaffStatusAction(formData: FormData) {
  const me = await authAccount();
  await ensureSchema();
  const { logStaffStatus } = await import("@/lib/store");
  const staffId = String(formData.get("staffId") ?? "");
  const kind = String(formData.get("kind") ?? "").trim();
  const note = String(formData.get("note") ?? "").trim() || undefined;
  if (staffId && kind) {
    // KID-2579/F-2: authentication alone was the gate, so any session (even a
    // parent) could forge status rows on any staff id in any center. Resolve
    // the target inside the request tenant first.
    const instituteId = await firstInstituteId();
    const targetStaff = await queryGet("SELECT institute_id FROM staff WHERE id = ?", staffId);
    if (!instituteId || !targetStaff || String(targetStaff.institute_id ?? "") !== instituteId) {
      console.error("KID-2579 refused cross-tenant staff status:", me.email);
      redirect("/portal/staff?error=scope");
    }
    // A built-in admin or a custom role granted the Staff page manages the
    // team; everyone else may only record their own status.
    const staffPageManager =
      isAdminRole(me.role) || (await customPageGranted(me.accountId, "staff"));
    if (!staffPageManager) {
      const ownStaffId = await staffIdForAccount(me.accountId);
      if (!ownStaffId || ownStaffId !== staffId) {
        console.error("KID-2579 refused staff status for another member:", me.email);
        redirect("/portal/staff?error=scope");
      }
    }
    // KID-58: staff cannot check in before the center opens (same gate as
    // children). Check-outs and other statuses are always allowed.
    if (kind === "checkin") {
      if (instituteId) {
        const policy = await checkInAllowed(String(instituteId));
        if (!policy.allowed) {
          const language = (await getAccount(me.accountId))?.language;
          return { error: await gatePolicyMessage(language, (dict) => checkInRefusalMessage(dict, policy)) };
        }
        // KID-2568: only a daycare-wide closure blocks staff check-in; a
        // classroom closing never does (staff are not room children).
        const closing = await closingDayGateForDaycare(String(instituteId));
        if (closing.closed) {
          const language = (await getAccount(me.accountId))?.language;
          return { error: await gatePolicyMessage(language, (dict) => closingRefusalMessage(dict, closing)) };
        }
      }
    }
    // KID-2503: staff self check-in/out must happen on the premises. An admin
    // acting on ANOTHER staff member's card overrides the fence; an admin's
    // own check-in/out stays fenced. Other statuses (sick/vacation/…) need no
    // location. The captured coordinates and the override flag are stored on
    // the status row for audit.
    let geofenceDecision: { lat?: number; lng?: number; accuracyM?: number | null } = {};
    let overridden = false;
    if (kind === "checkin" || kind === "out") {
      const myStaffId = await staffIdForAccount(me.accountId);
      const actingOnOther = !myStaffId || myStaffId !== staffId;
      // KID-2571: a custom role that granted the Staff page may check a
      // colleague in/out, exactly like a built-in admin.
      const override = staffPageManager && actingOnOther;
      const fenceInstituteId = String(targetStaff.institute_id ?? instituteId);
      const settings = fenceInstituteId
        ? geofenceFromInstitute(await getInstitute(String(fenceInstituteId)))
        : null;
      const decision = evaluateGeofence(
        settings,
        {
          lat: formData.get("lat"),
          lng: formData.get("lng"),
          accuracy: formData.get("accuracy"),
        },
        { override }
      );
      if (!decision.ok) {
        console.error(`KID-2503 refused staff ${kind} (${decision.code})`, me.email);
        const language = (await getAccount(me.accountId))?.language;
        return {
          error: await gatePolicyMessage(language, (dict) => geofenceRefusalMessage(dict, decision)),
        };
      }
      geofenceDecision = {
        lat: decision.lat,
        lng: decision.lng,
        accuracyM: decision.accuracyM ?? null,
      };
      overridden = settings !== null && decision.override;
    }
    await logStaffStatus({
      staffId,
      kind,
      note,
      accountId: me.accountId,
      ...geofenceDecision,
      override: overridden,
    });
  }
  redirect(`/portal/staff/${staffId}`);
}

// Staff profile edits (full name, role, contact, rooms, last date).
export async function updateStaffInfoAction(formData: FormData) {
  const me = await requireAdmin("staff");
  await ensureSchema();
  const { updateStaffInfo } = await import("@/lib/store");
  const staffId = String(formData.get("staffId") ?? "");
  if (staffId) {
    // KID-2579/F-1: requireAdmin proved the caller may edit staff, never that
    // THIS staff row belongs to the caller's center. A foreign owner or a
    // foreign custom Staff-page manager could rewrite full_name/lastDate and
    // poison the victim's audit trail. Refuse before the read or the write;
    // the assertion also makes the audit institute below the caller's tenant.
    await assertInstituteOwned(me, "staff", staffId, "institute_id");
    const staffBefore = await queryGet(
      "SELECT institute_id, full_name FROM staff WHERE id = ?",
      staffId
    );
    // KID-2576: the Details Role field is a CUSTOM-ROLE assignment, not the
    // legacy staff/owner job title. `role` is deliberately not read here:
    // accepting it let an admin POST role=owner and promote the linked login
    // (updateStaffInfo syncs account.role). Owner is applied only by the
    // super-admin daycare-creation path.
    await updateStaffInfo(staffId, {
      fullName: String(formData.get("fullName") ?? "").trim() || undefined,
      email: String(formData.get("email") ?? "").trim().toLowerCase() || undefined,
      phone: String(formData.get("phone") ?? "").trim() || undefined,
      bio: String(formData.get("bio") ?? "").trim() || undefined,
      roomIds: formData.getAll("roomIds").map(String),
      lastDate: String(formData.get("lastDate") ?? "") || null,
    });
    // KID-2576: assignment rides the same Details save. Assigning access is
    // privilege management, so only a built-in admin (the UI only renders the
    // control for them) may do it — a custom role that merely granted the
    // Staff page must not be able to widen another role or its own. The store
    // also refuses an owner account and a role from another center.
    if (formData.get("roleId") !== null && staffBefore && !isAdminRole(me.role)) {
      console.error(
        `KID-2576 refused a custom-role assignment POST from a non-admin (${me.accountId})`
      );
    } else if (formData.get("roleId") !== null && staffBefore) {
      const rawRole = String(formData.get("roleId") ?? "").trim();
      const outcome = await setStaffAccountRole(
        String(staffBefore.institute_id ?? ""),
        staffId,
        rawRole || null
      );
      if (outcome === "owner") redirect(`/portal/staff/${staffId}?error=role-owner`);
      if (outcome === "unknown-role" || outcome === "no-account") {
        redirect(`/portal/staff/${staffId}?error=role`);
      }
    }
    // KID-477: staff profile edits join the audit trail (name only — never
    // phone/email/bio in the summary or metadata).
    if (staffBefore) {
      await recordAuditEvent({
        instituteId: String(staffBefore.institute_id ?? ""),
        actorAccountId: me.accountId,
        action: "update",
        entityType: "staff",
        entityId: staffId,
        summary: `Updated ${String(formData.get("fullName") ?? staffBefore.full_name ?? "the staff profile")}`.trim(),
        metadata: {
          fields: ["fullName", "role", "rooms", "lastDate"].filter((f) => formData.get(f) !== null || f === "rooms"),
        },
      });
    }
  }
  redirect(`/portal/staff/${staffId}`);
}

// KID-2589: inline responses expand without navigation, so the client asks
// for one form's submissions on demand. Scoped to the request tenant exactly
// like the Forms/Surveys pages (a forged cross-center id is refused).
export async function loadFormResponsesAction(formId: string) {
  const me = await authAccount({ allowReadOnly: true });
  const instituteId = await firstInstituteId();
  if (!instituteId) return { error: "not_found" as const };
  const { listForms, formResponses, formResponseStatusCounts } = await import("@/lib/store");
  const forms = await listForms(instituteId);
  const form = forms.find((f: any) => String(f.id) === String(formId));
  if (!form) return { error: "not_found" as const };
  const [rows, counts] = await Promise.all([
    formResponses(String(form.id)),
    formResponseStatusCounts(String(form.id)),
  ]);
  const { locale, timeZone } = await i18nForAccount(me.accountId);
  const { toFormSubmissionView } = await import("@/lib/form-submission-view");
  return {
    responses: rows.map((r: any) => toFormSubmissionView(r, locale, timeZone)),
    counts,
  };
}

// Form-response submission funnel status.
export async function setFormResponseStatusAction(formData: FormData) {
  // KID-372: authed but responseId was never verified against the session's
  // institute — a cross-center status flip on any raw id. form_response has
  // no institute column; tenancy comes from the response's own form.
  const me = await requireAuthSession();
  const inline = String(formData.get("inline") ?? "") === "1";
  await ensureSchema();
  const { setFormResponseStatus } = await import("@/lib/store");
  const responseId = String(formData.get("responseId") ?? "");
  const status = String(formData.get("status") ?? "new");
  const formId = String(formData.get("formId") ?? "");
  if (responseId) {
    await assertInstituteOwned(
      me,
      "form_response r JOIN form_template f ON f.id = r.form_id",
      responseId,
      "f.institute_id",
      "",
      "r.id"
    );
    await setFormResponseStatus(responseId, status);
  }
  if (inline) return { ok: true as const, status };
  redirect(formId ? `/portal/forms?view=${formId}` : "/portal/forms");
}

// Smart-list creation (persists the list name; the builder filters live).
export async function createSmartListAction(formData: FormData) {
  // KID-372: same anonymous first-institute write path as createTagAction —
  // hold a session, write into the request tenant only (fail closed).
  const me = await requireAuthSession();
  const instituteId = await requireInstitute();
  const name = String(formData.get("name") ?? "").trim();
  const { createTag } = await import("@/lib/store");
  if (instituteId && name) {
    await createTag(String(instituteId), name, "#DC2626");
  } else if (!isPlatformOperatorRole(me.role)) {
    console.error("KID-372 refused a smart-list write with no request tenant (cross-tenant session):", me.email);
    redirect(KID372_TENANT_REFUSAL);
  }
  redirect("/portal/tags");
}

// KID-113: admin resends the activation email to an unactivated parent or
// staff account. Shown only for accounts whose email is still unconfirmed;
// activated accounts never render the affordance, and this action double-
// checks so a forged post cannot spam confirmed users. Rate-limited per
// target address and per admin, with every attempt audit-logged.
export async function resendActivationAction(formData: FormData) {
  const me = await authAccount();
  // KID-2571: a custom role that granted the Staff page may resend
  // activations, exactly like a built-in admin.
  if (!isAdminRole(me.role) && !(await customPageGranted(me.accountId, "staff"))) {
    return { error: await gateMessage("act.onlyAdminsResendActivation", null) };
  }
  await ensureSchema();
  const {
    normalizeEmail,
    isValidEmail,
    isUnactivatedAccount,
    decideRateLimit,
    countRecentResendsForEmail,
    countRecentResendsForAdmin,
    logResendAttempt,
  } = await import("@/lib/activation");

  const email = normalizeEmail(formData.get("email"));
  if (!isValidEmail(email)) {
    return { error: await gateMessage("act.invalidEmail", null) };
  }
  const account = await findAccountByEmail(email);
  if (!account) {
    await logResendAttempt({
      targetEmail: email,
      adminAccountId: me.accountId,
      channel: "none",
      status: "no_account",
      detail: "No login account for this email yet.",
    });
    return { error: await gateMessage("act.noLoginAccountYet", null) };
  }
  if (!isUnactivatedAccount(account)) {
    await logResendAttempt({
      targetEmail: email,
      adminAccountId: me.accountId,
      channel: "none",
      status: "already_active",
      detail: "Account already activated.",
    });
    return { error: await gateMessage("act.alreadyActivated", null) };
  }

  const [recentForEmail, recentForAdmin] = await Promise.all([
    countRecentResendsForEmail(email),
    countRecentResendsForAdmin(me.accountId),
  ]);
  const decision = decideRateLimit(recentForEmail, recentForAdmin);
  if (decision.limited) {
    await logResendAttempt({
      targetEmail: email,
      adminAccountId: me.accountId,
      channel: "supabase",
      status: "rate_limited",
      detail: decision.reason,
    });
    return { error: decision.reason };
  }

  if (!supabaseConfigured()) {
    await logResendAttempt({
      targetEmail: email,
      adminAccountId: me.accountId,
      channel: "none",
      status: "failed",
      detail: "Email provider not configured.",
    });
    return { error: await gateMessage("act.emailDeliveryNotConfigured", null) };
  }

  try {
    const { error } = await getSupabase().auth.resend({ type: "signup", email });
    if (!error) {
      await logResendAttempt({
        targetEmail: email,
        adminAccountId: me.accountId,
        channel: "supabase",
        status: "sent",
      });
      return { ok: true };
    }
    console.error(`KID-113 resend: GoTrue resend failed for ${email}:`, error.message);
    // Fallback: a recovery email also reaches the GoTrue identity when the
    // signup-resend path rejects (e.g. user already exists server-side).
    const recovery = await getSupabase().auth.resetPasswordForEmail(email, {
      redirectTo: `${await resetRedirectOrigin(await requestOrigin())}/reset-password`,
    });
    if (!recovery.error) {
      await logResendAttempt({
        targetEmail: email,
        adminAccountId: me.accountId,
        channel: "supabase-recovery",
        status: "sent",
        detail: `signup resend failed (${error.message}); recovery email sent instead.`,
      });
      return { ok: true };
    }
    console.error(`KID-113 resend: recovery fallback failed for ${email}:`, recovery.error.message);
    // Last resort: the parent may have an app-side account but no GoTrue user
    // yet (never signed up), so both GoTrue paths reject. A pending invite can
    // still reach them through the admin-invite channel, which creates the
    // GoTrue identity. Only attempted when a pending invite exists.
    try {
      const pending = await getPendingInvitesByEmail(email);
      if (pending.length > 0) {
        const inviteResult = await sendParentInviteEmail(pending[0], {
          origin: await publicOrigin(await requestOrigin()),
          isResend: true,
        });
        await logResendAttempt({
          targetEmail: email,
          adminAccountId: me.accountId,
          channel: "supabase-admin-invite",
          status: inviteResult.status === "sent" ? "sent" : "failed",
          detail: `GoTrue resend+recovery failed (${recovery.error.message}); admin-invite fallback: ${inviteResult.detail}`,
        });
        if (inviteResult.status === "sent") return { ok: true };
      }
    } catch (err) {
      console.error(`KID-113 resend: admin-invite fallback failed for ${email}:`, err);
    }
    await logResendAttempt({
      targetEmail: email,
      adminAccountId: me.accountId,
      channel: "supabase",
      status: "failed",
      detail: recovery.error.message,
    });
    return { error: await gateMessage("act.activationSendFailed", null) };
  } catch (err) {
    console.error(`KID-113 resend: unexpected failure for ${email}:`, err);
    await logResendAttempt({
      targetEmail: email,
      adminAccountId: me.accountId,
      channel: "supabase",
      status: "failed",
      detail: err instanceof Error ? err.message : String(err),
    });
    return { error: await gateMessage("act.activationSendFailed", null) };
  }
}
// KID-258 A1 (KID-264): submit an "Enhancements request" from the owner-only
// Tools page (/portal/enhancements). Title + description ONLY — estimate,
// due date and priority are set by the Kiddy team in Vikunja (locked answer on
// KID-258). The app never calls the sync target from here; the record starts
// 'queued' and customer_request carries the daycare's NAME for the sync
// agent (e.g. "Sunshine"). De-dup: an identical OPEN (non-terminal) title for
// the same daycare is refused with a friendly message — no client-visible
// stack, no silent swallow (the unexpected path rethrows).
export async function createEnhancementRequestAction(formData: FormData) {
  const session = await requireSession();
  // Owner-only in the ACTION too, not only the page: a forged form post from
  // a non-owner session must not mint rows. Same test as the tab/page
  // (components/PortalSidebar.tsx, isOwnerRole) — the exact owner role, not
  // isAdminRole.
  if (!isOwnerRole(session.role)) redirect("/portal/dashboard");
  const instituteId = await resolveTenantInstituteId();
  if (!instituteId) redirect("/portal/dashboard");
  const title = String(formData.get("title") ?? "").trim();
  const description = String(formData.get("description") ?? "").trim();
  if (!title || !description) redirect("/portal/enhancements?error=invalid");
  const inst = await getInstitute(instituteId);
  if (!inst) redirect("/portal/dashboard");
  try {
    await createEnhancementRequest({
      instituteId,
      title,
      description,
      requestedByAccountId: session.accountId,
      // customer_request = the daycare's human name (locked answer KID-258).
      customerRequest: String(inst.name ?? ""),
    });
  } catch (err) {
    if (err instanceof Error && err.message === "duplicate-open-title") {
      redirect("/portal/enhancements?error=duplicate");
    }
    throw err;
  }
  redirect("/portal/enhancements?submitted=1");
}

// ---- KID-2644: in-app fee and attendance reminders ----

/** Parent response to a reminder card in the notification inbox. Ownership
 *  is enforced by reading the notification through the caller's account — a
 *  notification id that is not theirs resolves to nothing and the action
 *  silently no-ops. A response NEVER changes the invoice status and NEVER
 *  writes an attendance row; staff see it on /portal/reminders. */
export async function respondReminderAction(formData: FormData) {
  const me = await authAccount({ allowReadOnly: true });
  await ensureSchema();
  const { notificationForAccount, markNotificationRead } = await import("@/lib/store");
  const { saveReminderResponse, FEE_RESPONSES, ATTENDANCE_RESPONSES } = await import("@/lib/reminders");
  const notificationId = String(formData.get("notificationId") ?? "");
  const response = String(formData.get("response") ?? "");
  if (!notificationId) return;
  const row = await notificationForAccount(me.accountId, notificationId);
  if (!row) return;
  const kind = String(row.kind ?? "");
  const instituteId = row.institute_id ? String(row.institute_id) : "";
  const payload = (() => {
    try {
      return JSON.parse(String(row.payload ?? "{}")) as Record<string, unknown>;
    } catch {
      return {} as Record<string, unknown>;
    }
  })();
  if (kind === "fee_reminder" && (FEE_RESPONSES as readonly string[]).includes(response)) {
    await saveReminderResponse({
      instituteId,
      notificationId,
      accountId: me.accountId,
      childId: payload.childId ? String(payload.childId) : null,
      billingId: payload.billingId ? String(payload.billingId) : null,
      kind: "fee",
      response,
      willPayDate: String(formData.get("willPayDate") ?? ""),
    });
  } else if (
    kind === "attendance_exception" &&
    (ATTENDANCE_RESPONSES as readonly string[]).includes(response)
  ) {
    await saveReminderResponse({
      instituteId,
      notificationId,
      accountId: me.accountId,
      childId: payload.childId ? String(payload.childId) : null,
      billingId: null,
      kind: "attendance",
      response,
    });
  } else {
    return;
  }
  // An answered reminder reads as handled in the parent's inbox too.
  await markNotificationRead(me.accountId, notificationId);
  revalidatePath("/child/notifications");
}

/** Owner/admin configuration of reminder timing and the attendance cutoff.
 *  Unauthorized roles bounce to the dashboard (KID-105 convention). */
export async function saveReminderSettingAction(formData: FormData) {
  const me = await requireAdmin();
  await ensureSchema();
  const instituteId = await resolveTenantInstituteId();
  if (!instituteId) redirect("/portal/dashboard");
  const { saveReminderSetting } = await import("@/lib/reminders");
  await saveReminderSetting(instituteId, {
    feeBeforeDays: Number(formData.get("feeBeforeDays") ?? 3),
    feeOnDue: String(formData.get("feeOnDue") ?? "0") === "1",
    feeAfterDays: Number(formData.get("feeAfterDays") ?? 5),
    attendanceCutoff: String(formData.get("attendanceCutoff") ?? ""),
  });
  revalidatePath("/portal/reminders");
  redirect("/portal/reminders?saved=settings");
}

/** Parent digest + quiet-hours preferences. Any signed-in account may set
 *  these for itself; urgent reminders ignore both by design. */
export async function saveReminderPrefsAction(formData: FormData) {
  const me = await authAccount({ allowReadOnly: true });
  await ensureSchema();
  const { setReminderPref } = await import("@/lib/reminders");
  await setReminderPref(me.accountId, {
    digestEnabled: String(formData.get("digestEnabled") ?? "0") === "1",
    quietStart: String(formData.get("quietStart") ?? "") || null,
    quietEnd: String(formData.get("quietEnd") ?? "") || null,
  });
  revalidatePath("/child/settings");
  revalidatePath("/child/notifications");
  redirect("/child/settings?saved=reminders");
}
// ---- KID-2571: dynamic roles — role builder + staff assignment --------------
//
// Every action here is a built-in admin/owner surface ONLY (requireAdmin with
// no page key). A custom role can never grant the role builder itself, so no
// role can edit its own permissions — privilege escalation stays impossible.
// The pages are gated the same way (app/portal/staff/roles).

export async function createRoleAction(formData: FormData) {
  await requireAdmin(settingsSavePageKey("createRoleAction"));
  await ensureSchema();
  const instituteId = await firstInstituteId();
  if (!instituteId) redirect("/portal/staff/roles?error=no-center");
  const name = String(formData.get("name") ?? "").trim();
  if (!name) redirect("/portal/staff/roles?new=1&error=name");
  const permissions = formData.getAll("permissions").map(String);
  const role = await createRole(String(instituteId), name, permissions);
  await recordAuditEvent({
    instituteId: String(instituteId),
    actorAccountId: (await authAccount()).accountId,
    action: "create",
    entityType: "role",
    entityId: role.id,
    summary: `Created role "${name}" (${role.permissions.length} pages)`,
    metadata: { permissions: role.permissions },
  });
  redirect(`/portal/staff/roles?saved=${role.id}`);
}

export async function updateRoleAction(formData: FormData) {
  await requireAdmin(settingsSavePageKey("updateRoleAction"));
  await ensureSchema();
  const instituteId = await firstInstituteId();
  const roleId = String(formData.get("roleId") ?? "").trim();
  if (!instituteId || !roleId) redirect("/portal/staff/roles?error=invalid");
  const name = String(formData.get("name") ?? "").trim();
  if (!name) redirect(`/portal/staff/roles?edit=${roleId}&error=name`);
  const permissions = formData.getAll("permissions").map(String);
  try {
    await updateRole(String(instituteId), roleId, name, permissions);
  } catch (err) {
    if (err instanceof Error && err.message === "role-system-locked") {
      redirect("/portal/staff/roles?error=system-locked");
    }
    if (err instanceof Error && err.message === "role-not-found") {
      redirect("/portal/staff/roles?error=not-found");
    }
    throw err;
  }
  await recordAuditEvent({
    instituteId: String(instituteId),
    actorAccountId: (await authAccount()).accountId,
    action: "update",
    entityType: "role",
    entityId: roleId,
    summary: `Updated role "${name}" (${permissions.length} pages)`,
    metadata: { permissions: sanitizePermissionKeys(permissions) },
  });
  redirect(`/portal/staff/roles?saved=${roleId}`);
}

export async function deleteRoleAction(formData: FormData) {
  await requireAdmin(settingsSavePageKey("deleteRoleAction"));
  await ensureSchema();
  const instituteId = await firstInstituteId();
  const roleId = String(formData.get("roleId") ?? "").trim();
  if (!instituteId || !roleId) redirect("/portal/staff/roles?error=invalid");
  try {
    await deleteRole(String(instituteId), roleId);
  } catch (err) {
    if (err instanceof Error && err.message === "role-system-locked") {
      redirect("/portal/staff/roles?error=system-locked");
    }
    if (err instanceof Error && err.message === "role-not-found") {
      redirect("/portal/staff/roles?error=not-found");
    }
    throw err;
  }
  await recordAuditEvent({
    instituteId: String(instituteId),
    actorAccountId: (await authAccount()).accountId,
    action: "delete",
    entityType: "role",
    entityId: roleId,
    summary: "Deleted a custom role",
  });
  redirect("/portal/staff/roles?deleted=1");
}

// Assign (roleId) or clear (empty value) a custom role on the account linked
// to a staff record. Owner accounts are refused by the store — the owner is
// implicitly all-access and can never be edited down.
export async function assignStaffRoleAction(formData: FormData) {
  await requireAdmin(settingsSavePageKey("assignStaffRoleAction"));
  await ensureSchema();
  const instituteId = await firstInstituteId();
  const staffId = String(formData.get("staffId") ?? "").trim();
  const back = staffId ? `/portal/staff/${staffId}` : "/portal/staff";
  if (!instituteId || !staffId) redirect(`${back}?error=role`);
  const rawRole = String(formData.get("roleId") ?? "").trim();
  const outcome = await setStaffAccountRole(String(instituteId), staffId, rawRole || null);
  if (outcome === "owner") redirect(`${back}?error=role-owner`);
  if (outcome === "unknown-role") redirect(`${back}?error=role-unknown`);
  if (outcome === "no-account") redirect(`${back}?error=role-no-account`);
  await recordAuditEvent({
    instituteId: String(instituteId),
    actorAccountId: (await authAccount()).accountId,
    action: "update",
    entityType: "role_assignment",
    entityId: staffId,
    summary: rawRole ? "Assigned a custom role to the staff member's account" : "Cleared the custom role from the staff member's account",
    metadata: { roleId: rawRole || null, outcome },
  });
  redirect(`${back}?saved=role`);
}

// ---------------------------------------------------------------------------
// KID-2642: owner-only expense ledger + monthly net-profit view.
//
// The OWNER PROFIT VIEW (/portal/profit) is the exact-owner surface: every
// action here re-checks isOwnerRole on the SESSION (never a granted custom
// role — the plan forbids exposing this through role configuration), and a
// forged POST by any other role is refused with the KID-372 tenant refusal,
// logged. The staff intake is the single deliberate exception:
// submitExpenseAction lets a signed-in staff/branch-manager account create a
// PENDING expense for the owner to approve, but it can never read or change
// the ledger.
// ---------------------------------------------------------------------------

const PROFIT_BACK = "/portal/profit";

/** "123.45" → cents; garbage and negatives are refused by the store. */
function expenseAmountCents(raw: FormDataEntryValue | null): number {
  const v = String(raw ?? "").trim().replace(",", ".");
  if (!v) return 0;
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) : NaN;
}

/** Owner gate shared by every ledger action: exact owner role or refusal. */
async function requireOwnerSession(): Promise<SessionCookie> {
  const me = await requireAuthSession();
  if (!isOwnerRole(me.role)) {
    console.error("KID-2642 refused an owner-expense action by a non-owner role:", me.email);
    redirect(KID372_TENANT_REFUSAL);
  }
  return me;
}

/** Staff intake gate: owner/admin/staff may submit; parents never. */
async function requireExpenseSubmitter(): Promise<SessionCookie> {
  const me = await requireAuthSession();
  if (!["owner", "admin", "staff"].includes(me.role)) {
    console.error("KID-2642 refused an expense submission by role:", me.role, me.email);
    redirect(KID372_TENANT_REFUSAL);
  }
  return me;
}

/** Validates + stores the receipt photo into the private bucket under the
 *  expense's own folder, and returns the stored ref (or redirects with a
 *  query error the page renders). */
async function storeExpenseReceipt(
  instituteId: string,
  expenseId: string,
  file: File | null,
  back: string,
  errorParam: string
): Promise<string | null> {
  if (!file || file.size === 0) return null;
  const proof = validatePaymentProof(file);
  if (!proof.ok) {
    redirect(`${back}?${errorParam}=${proof.code === "size" ? "receiptSize" : "receiptType"}`);
  }
  if (!storageAdminConfigured()) {
    console.error("KID-2642 receipt upload: no storage configured; nothing stored");
    redirect(`${back}?${errorParam}=receiptUpload`);
  }
  const key = `receipts/${instituteId}/${expenseId}/receipt-${Date.now()}-${crypto.randomUUID()}.${proof.ext}`;
  const uploaded = await uploadPrivateObject(key, file, file.type);
  if (uploaded.error) {
    console.error("KID-2642 receipt storage upload failed:", uploaded.error.message);
    redirect(`${back}?${errorParam}=receiptUpload`);
  }
  return uploaded.ref;
}

/** KID-372 for the ledger: the raw expense id must belong to the REQUEST
 *  tenant. A foreign id is a logged cross-tenant refusal, never a silent
 *  not-found banner — the owner-only module must not even hint at rows. */
async function assertExpenseOwned(
  me: SessionCookie,
  instituteId: string,
  expenseId: string
): Promise<void> {
  const { getExpense } = await import("@/lib/expenses");
  const row = instituteId ? await getExpense(instituteId, expenseId) : undefined;
  if (!row) {
    console.error("KID-2642 refused cross-tenant expense access by raw id:", me.email);
    redirect(KID372_TENANT_REFUSAL);
  }
}

function readExpenseFormFields(formData: FormData) {
  return {
    expenseDate: String(formData.get("expenseDate") ?? "").trim(),
    branchId: String(formData.get("branchId") ?? "").trim() || null,
    categoryId: String(formData.get("categoryId") ?? "").trim() || null,
    kind: (String(formData.get("kind") ?? "expense") === "income" ? "income" : "expense") as "expense" | "income",
    vendor: String(formData.get("vendor") ?? "").trim().slice(0, 200) || null,
    amountCents: expenseAmountCents(formData.get("amount")),
    vatCents: expenseAmountCents(formData.get("vat")),
    paymentMethod: (["cash", "bank", "wallet"].includes(String(formData.get("paymentMethod")))
      ? String(formData.get("paymentMethod"))
      : "cash") as "cash" | "bank" | "wallet",
    paid: String(formData.get("paid") ?? "") === "1",
    note: String(formData.get("note") ?? "").trim().slice(0, 1000) || null,
  };
}

function expenseErrorRedirect(back: string, errorParam: string, err: unknown): never {
  const code = err instanceof Error ? err.message : "expense";
  const known = [
    "month-locked", "locked", "not-pending", "already-void", "already-closed", "not-closed",
    "reopen-reason", "category-name", "category-exists", "category-kind", "recurrence-day",
    "recurrence-month", "expense-date", "expense-amount", "expense-kind", "expense-method",
    "expense-category", "expense-branch", "expense-source-id", "expense-source", "summary-month",
    "trend-month", "not-found",
  ];
  redirect(`${back}?${errorParam}=${known.includes(code) ? code : "expense"}`);
}

export async function createExpenseAction(formData: FormData) {
  const me = await requireOwnerSession();
  const instituteId = await firstInstituteId();
  const back = String(formData.get("back") ?? "") || `${PROFIT_BACK}?tab=ledger`;
  if (!instituteId) redirect(KID372_TENANT_REFUSAL);
  const fields = readExpenseFormFields(formData);
  let expense: import("@/lib/expenses").ExpenseRow | undefined;
  try {
    const { createExpense } = await import("@/lib/expenses");
    expense = await createExpense({
      instituteId: String(instituteId),
      ...fields,
      status: "approved",
      createdBy: me.accountId,
    });
  } catch (err) {
    expenseErrorRedirect(back, "error", err);
  }
  const receiptRef = await storeExpenseReceipt(String(instituteId), expense!.id, formData.get("receipt") as File | null, back, "error");
  if (receiptRef) {
    const { setExpenseReceipt } = await import("@/lib/expenses");
    await setExpenseReceipt(String(instituteId), expense!.id, receiptRef);
  }
  await recordToolUsage({ instituteId: String(instituteId), accountId: me.accountId, toolKey: "profit", source: "portal", metadata: { action: "create" } });
  redirect(`${back}&saved=expense`);
}

export async function updateExpenseAction(formData: FormData) {
  const me = await requireOwnerSession();
  const instituteId = await firstInstituteId();
  const expenseId = String(formData.get("expenseId") ?? "").trim();
  const back = String(formData.get("back") ?? "") || `${PROFIT_BACK}?tab=ledger`;
  if (!instituteId || !expenseId) redirect(KID372_TENANT_REFUSAL);
  await assertExpenseOwned(me, String(instituteId), expenseId);
  const fields = readExpenseFormFields(formData);
  try {
    const { updateExpense } = await import("@/lib/expenses");
    await updateExpense(String(instituteId), expenseId, fields, { accountId: me.accountId });
  } catch (err) {
    expenseErrorRedirect(back, "error", err);
  }
  redirect(`${back}&saved=expense`);
}

export async function approveExpenseAction(formData: FormData) {
  const me = await requireOwnerSession();
  const instituteId = await firstInstituteId();
  const expenseId = String(formData.get("expenseId") ?? "").trim();
  const back = String(formData.get("back") ?? PROFIT_BACK);
  if (!instituteId || !expenseId) redirect(KID372_TENANT_REFUSAL);
  await assertExpenseOwned(me, String(instituteId), expenseId);
  try {
    const { approveExpense } = await import("@/lib/expenses");
    await approveExpense(String(instituteId), expenseId, { accountId: me.accountId });
  } catch (err) {
    expenseErrorRedirect(back, "error", err);
  }
  redirect(`${back}${back.includes("?") ? "&" : "?"}saved=approved`);
}

export async function voidExpenseAction(formData: FormData) {
  const me = await requireOwnerSession();
  const instituteId = await firstInstituteId();
  const expenseId = String(formData.get("expenseId") ?? "").trim();
  const reason = String(formData.get("reason") ?? "").trim().slice(0, 200);
  const back = String(formData.get("back") ?? PROFIT_BACK);
  if (!instituteId || !expenseId) redirect(KID372_TENANT_REFUSAL);
  await assertExpenseOwned(me, String(instituteId), expenseId);
  try {
    const { voidExpense } = await import("@/lib/expenses");
    await voidExpense(String(instituteId), expenseId, { accountId: me.accountId }, reason || undefined);
  } catch (err) {
    expenseErrorRedirect(back, "error", err);
  }
  redirect(`${back}${back.includes("?") ? "&" : "?"}saved=voided`);
}

export async function createExpenseCategoryAction(formData: FormData) {
  const me = await requireOwnerSession();
  const instituteId = await firstInstituteId();
  const back = String(formData.get("back") ?? `${PROFIT_BACK}?tab=ledger`);
  if (!instituteId) redirect(KID372_TENANT_REFUSAL);
  const name = String(formData.get("name") ?? "");
  const kind = String(formData.get("kind") ?? "expense") === "income" ? "income" : "expense";
  try {
    const { createExpenseCategory } = await import("@/lib/expenses");
    await createExpenseCategory(String(instituteId), name, kind, { accountId: me.accountId });
  } catch (err) {
    expenseErrorRedirect(back, "error", err);
  }
  redirect(`${back}${back.includes("?") ? "&" : "?"}saved=category`);
}

export async function renameExpenseCategoryAction(formData: FormData) {
  const me = await requireOwnerSession();
  const instituteId = await firstInstituteId();
  const back = String(formData.get("back") ?? `${PROFIT_BACK}?tab=ledger`);
  const categoryId = String(formData.get("categoryId") ?? "").trim();
  if (!instituteId || !categoryId) redirect(KID372_TENANT_REFUSAL);
  try {
    const { renameExpenseCategory } = await import("@/lib/expenses");
    await renameExpenseCategory(String(instituteId), categoryId, String(formData.get("name") ?? ""), { accountId: me.accountId });
  } catch (err) {
    expenseErrorRedirect(back, "error", err);
  }
  redirect(`${back}${back.includes("?") ? "&" : "?"}saved=category`);
}

export async function archiveExpenseCategoryAction(formData: FormData) {
  const me = await requireOwnerSession();
  const instituteId = await firstInstituteId();
  const back = String(formData.get("back") ?? `${PROFIT_BACK}?tab=ledger`);
  const categoryId = String(formData.get("categoryId") ?? "").trim();
  if (!instituteId || !categoryId) redirect(KID372_TENANT_REFUSAL);
  const archived = String(formData.get("archived") ?? "1") === "1";
  try {
    const { archiveExpenseCategory } = await import("@/lib/expenses");
    await archiveExpenseCategory(String(instituteId), categoryId, archived, { accountId: me.accountId });
  } catch (err) {
    expenseErrorRedirect(back, "error", err);
  }
  redirect(`${back}${back.includes("?") ? "&" : "?"}saved=category`);
}

export async function createRecurrenceAction(formData: FormData) {
  const me = await requireOwnerSession();
  const instituteId = await firstInstituteId();
  const back = `${PROFIT_BACK}?tab=recurring`;
  if (!instituteId) redirect(KID372_TENANT_REFUSAL);
  try {
    const { createRecurrence } = await import("@/lib/expenses");
    await createRecurrence(
      {
        instituteId: String(instituteId),
        branchId: String(formData.get("branchId") ?? "").trim() || null,
        categoryId: String(formData.get("categoryId") ?? "").trim() || null,
        vendor: String(formData.get("vendor") ?? "").trim().slice(0, 200) || null,
        amountCents: expenseAmountCents(formData.get("amount")),
        paymentMethod: (["cash", "bank", "wallet"].includes(String(formData.get("paymentMethod")))
          ? String(formData.get("paymentMethod"))
          : "cash") as "cash" | "bank" | "wallet",
        dayOfMonth: Number(String(formData.get("dayOfMonth") ?? "1")),
        note: String(formData.get("note") ?? "").trim().slice(0, 500) || null,
      },
      { accountId: me.accountId }
    );
  } catch (err) {
    expenseErrorRedirect(back, "error", err);
  }
  redirect(`${back}&saved=recurrence`);
}

export async function updateRecurrenceAction(formData: FormData) {
  const me = await requireOwnerSession();
  const instituteId = await firstInstituteId();
  const recurrenceId = String(formData.get("recurrenceId") ?? "").trim();
  const back = `${PROFIT_BACK}?tab=recurring`;
  if (!instituteId || !recurrenceId) redirect(KID372_TENANT_REFUSAL);
  const active = String(formData.get("active") ?? "");
  try {
    const { updateRecurrence } = await import("@/lib/expenses");
    await updateRecurrence(
      String(instituteId),
      recurrenceId,
      {
        branchId: String(formData.get("branchId") ?? "").trim() || null,
        categoryId: String(formData.get("categoryId") ?? "").trim() || null,
        vendor: String(formData.get("vendor") ?? "").trim().slice(0, 200) || null,
        amountCents: expenseAmountCents(formData.get("amount")),
        paymentMethod: (["cash", "bank", "wallet"].includes(String(formData.get("paymentMethod")))
          ? String(formData.get("paymentMethod"))
          : "cash") as "cash" | "bank" | "wallet",
        dayOfMonth: Number(String(formData.get("dayOfMonth") ?? "1")),
        note: String(formData.get("note") ?? "").trim().slice(0, 500) || null,
        ...(active === "0" ? { active: false } : active === "1" ? { active: true } : {}),
      },
      { accountId: me.accountId }
    );
  } catch (err) {
    expenseErrorRedirect(back, "error", err);
  }
  redirect(`${back}&saved=recurrence`);
}

/** The owner's one-action monthly confirmation. Nothing posts automatically. */
export async function confirmRecurrencesAction(formData: FormData) {
  const me = await requireOwnerSession();
  const instituteId = await firstInstituteId();
  const month = String(formData.get("month") ?? "").trim();
  const back = String(formData.get("back") ?? "") || `${PROFIT_BACK}?tab=recurring`;
  if (!instituteId) redirect(KID372_TENANT_REFUSAL);
  try {
    const { confirmRecurrencesForMonth } = await import("@/lib/expenses");
    await confirmRecurrencesForMonth(String(instituteId), month, { accountId: me.accountId });
  } catch (err) {
    expenseErrorRedirect(back, "error", err);
  }
  redirect(`${back}&saved=confirmed`);
}

export async function closeMonthAction(formData: FormData) {
  const me = await requireOwnerSession();
  const instituteId = await firstInstituteId();
  const month = String(formData.get("month") ?? "").trim();
  const back = String(formData.get("back") ?? "") || `${PROFIT_BACK}?tab=close`;
  if (!instituteId) redirect(KID372_TENANT_REFUSAL);
  try {
    const { closeMonth } = await import("@/lib/expenses");
    await closeMonth(String(instituteId), month, { accountId: me.accountId });
  } catch (err) {
    expenseErrorRedirect(back, "error", err);
  }
  redirect(`${back}&saved=closed`);
}

export async function reopenMonthAction(formData: FormData) {
  const me = await requireOwnerSession();
  const instituteId = await firstInstituteId();
  const month = String(formData.get("month") ?? "").trim();
  const back = String(formData.get("back") ?? "") || `${PROFIT_BACK}?tab=close`;
  if (!instituteId) redirect(KID372_TENANT_REFUSAL);
  try {
    const { reopenMonth } = await import("@/lib/expenses");
    await reopenMonth(String(instituteId), month, String(formData.get("reason") ?? ""), { accountId: me.accountId });
  } catch (err) {
    expenseErrorRedirect(back, "error", err);
  }
  redirect(`${back}&saved=reopened`);
}

// ---- KID-2642: the staff/branch-manager expense submission intake ----
// A staff-side account (owner/admin/staff) submits an expense with a receipt;
// it lands PENDING (the owner approves it in the profit view). Submitters
// never see the ledger — the finance page shows only their own submissions.
export async function submitExpenseAction(formData: FormData) {
  const me = await requireExpenseSubmitter();
  const instituteId = await firstInstituteId();
  const back = "/portal/finance?tab=expenses";
  if (!instituteId) redirect(KID372_TENANT_REFUSAL);
  const fields = readExpenseFormFields(formData);
  let expense: import("@/lib/expenses").ExpenseRow | undefined;
  try {
    const { createExpense } = await import("@/lib/expenses");
    expense = await createExpense({
      instituteId: String(instituteId),
      ...fields,
      // A submission is a bill for the owner to review: pending and unpaid
      // unless the submitter says the money already left the till.
      status: "pending",
      submittedBy: me.accountId,
      createdBy: me.accountId,
    });
  } catch (err) {
    expenseErrorRedirect(back, "expenseError", err);
  }
  const receiptRef = await storeExpenseReceipt(String(instituteId), expense!.id, formData.get("receipt") as File | null, back, "expenseError");
  if (receiptRef) {
    const { setExpenseReceipt } = await import("@/lib/expenses");
    await setExpenseReceipt(String(instituteId), expense!.id, receiptRef);
  }
  redirect(`${back}&expense=submitted`);
}
