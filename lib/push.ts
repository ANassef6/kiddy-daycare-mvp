// KID-480: web push (VAPID) for the PWA/TWA parent surface.
//
// Server-only module: it stores subscriptions, gates delivery on the
// account's `notification_pref` (channel 'push', mirroring the KID-474
// `inapp` channel) and sends VAPID pushes with the `web-push` library.
//
// Hard rules honored here:
//   * best-effort delivery — a push failure is logged, never thrown; the
//     underlying business write (message, report, announcement) must never
//     break because push is unavailable or misconfigured.
//   * a subscription endpoint is UNIQUE: parent permission is per browser,
//     so re-subscribing re-points the same row (migration 0043).
//   * stale subscription rows (404/410 from the push service) are deleted
//     lazily by the sender — no background cleanup job.
//   * VAPID keys never enter the repo; they arrive via env vars
//     (VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY, public key may also be set as
//     NEXT_PUBLIC_VAPID_PUBLIC_KEY) supplied through Paperclip secrets.
//   * unsupported devices degrade cleanly: no subscriptions means zero work,
//     and every caller survives the sender being unavailable.
//   * KID-2647: every real send attempt is recorded in the push_delivery
//     ledger (migration 0076) with its outcome, best-effort — recording a
//     failure never changes the delivery behavior.
//   * KID-2640: dual-stack native push. Native Capacitor devices register
//     FCM/APNs tokens in `push_device` (migration 0077); the fan-out sends
//     web-push to `push_subscription` rows and FCM/APNs to `push_device` rows
//     for the same account. Missing provider credentials are recorded as
//     failed attempts (`fcm_not_configured` / `apns_not_configured`) and never
//     block the other stack.

import { queryAll, queryGet, queryRun, uid, type Row } from "./db";
import {
  isParentSurfaceRole,
  parentNotificationHref,
  staffNotificationHref,
} from "./notification-routes";
import { pushDevicesFor, removePushDeviceByToken } from "./push-devices";
import {
  apnsConfig,
  fcmConfig,
  isStaleNativeTokenError,
  sendApnsMessage,
  sendFcmMessage,
  type ApnsConfig,
  type FcmConfig,
} from "./push-native";

export type VapidConfig = {
  subject: string;
  publicKey: string;
  privateKey: string;
};

export type PushSubscriptionInput = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
};

export type PushPayload = {
  title: string;
  body: string;
  icon?: string;
  url?: string;
  tag?: string;
};

/** Injectable sender so unit tests can observe sends without a network. */
export type PushSender = (args: {
  subscription: Row;
  payload: string;
  config: VapidConfig;
}) => Promise<void>;

/** The KID-474 view-copy pipeline: raw payload → account locale → title/body. */
export async function pushCopyFor(
  accountId: string,
  kind: string,
  payload: Record<string, unknown>
): Promise<{ title: string; body: string }> {
  let title = String(payload.title ?? "") || "Kiddy";
  let body = String(payload.body ?? "");
  try {
    const [
      { i18nForAccount },
      { notificationViewCopy, primaryInstituteIdForAccount, getCenterSchedule },
      { feedCopyFor },
      { DEFAULT_CENTER_TIMEZONE },
    ] = await Promise.all([
      import("./i18n-session"),
      import("./store"),
      import("./i18n"),
      import("./timezone"),
    ]);
    const { locale } = await i18nForAccount(accountId);
    // KID-2496: push copy can run outside a request (background fan-out), so
    // resolve the account's OWN center rather than the request tenant.
    const instituteId = await primaryInstituteIdForAccount(accountId);
    const timeZone = instituteId
      ? (await getCenterSchedule(instituteId)).timeZone
      : DEFAULT_CENTER_TIMEZONE;
    const view = notificationViewCopy(kind, payload, feedCopyFor(locale, timeZone));
    if (view.title) title = view.title;
    if (view.body) body = view.body;
    else if (view.meta) body = view.meta;
  } catch (err) {
    console.error(`KID-480 push copy fallback (account=${accountId}):`, err);
  }
  return { title, body };
}

/** Deep link the service worker opens / focuses on notification click. */
export function pushDeepUrl(
  kind: string,
  payload: Record<string, unknown> = {},
  role?: string
): string {
  // KID-746: new contract drafts open the platform operator's contract card
  // for that daycare (the operator is the only push recipient of this kind).
  if (kind === "contract_draft") {
    const deepLink = String(payload.deepLink ?? "");
    return deepLink || "/platform";
  }
  // KID-2609: the same notification kind can reach a parent or a staff
  // account (closing notices, for example). Pick the matching surface by
  // role when the caller knows it, so a push tap from the device notification
  // drawer always lands on a page that account can actually open.
  const surfaceRole = String(role ?? "").trim().toLowerCase();
  if (surfaceRole) {
    return isParentSurfaceRole(surfaceRole)
      ? parentNotificationHref(kind, payload)
      : staffNotificationHref(kind, payload);
  }
  // KID-1385: pickup-time teacher notifications open the consuming
  // teacher's portal surface: the child's portal profile (staffHrefFor's
  // twin) or the attendance board when the id is missing.
  if (kind === "pickup_time") {
    const childId = String(payload.childId ?? "");
    return childId ? `/portal/children/${childId}` : "/portal/attendance";
  }
  if (kind === "auto_checkout") return "/portal/attendance";
  // KID-2502: staff check-in / check-out pushes open the staff profile in the
  // portal (the recipients are owner/admin accounts, never the parent surface).
  if (kind === "staff_checkin" || kind === "staff_checkout") {
    const staffId = String(payload.staffId ?? "");
    return staffId ? `/portal/staff/${staffId}` : "/portal/staff";
  }
  return parentNotificationHref(kind, payload);
}

/** Public VAPID key (browser-facing) — falls back to the server-side name. */
export function vapidPublicKey(env: Record<string, string | undefined> = process.env): string {
  return (env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? env.VAPID_PUBLIC_KEY ?? "").trim();
}

/** Server VAPID pair used to sign push requests; null when not configured. */
export function vapidConfig(env: Record<string, string | undefined> = process.env): VapidConfig | null {
  const publicKey = vapidPublicKey(env);
  const privateKey = (env.VAPID_PRIVATE_KEY ?? "").trim();
  if (!publicKey || !privateKey) return null;
  const subject = (env.VAPID_SUBJECT ?? "").trim() || "mailto:kiddy-push@kiddy.local";
  return { subject, publicKey, privateKey };
}

export function isValidPushEndpoint(endpoint: string): boolean {
  try {
    return new URL(endpoint).protocol === "https:";
  } catch {
    return false;
  }
}

export function isPushSubscriptionInput(value: unknown): value is PushSubscriptionInput {
  const sub = value as PushSubscriptionInput | null;
  return (
    !!sub &&
    typeof sub.endpoint === "string" &&
    isValidPushEndpoint(sub.endpoint) &&
    typeof sub.keys?.p256dh === "string" &&
    typeof sub.keys.auth === "string"
  );
}

/** Insert-or-repoint by the unique browser endpoint. */
export async function savePushSubscription(
  accountId: string,
  sub: PushSubscriptionInput,
  userAgent?: string
): Promise<void> {
  await queryRun(
    `INSERT INTO push_subscription (id, account_id, endpoint, p256dh, auth, user_agent)
     VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
    uid(),
    accountId,
    sub.endpoint,
    sub.keys.p256dh,
    sub.keys.auth,
    userAgent ?? null
  );
  await queryRun(
    `UPDATE push_subscription
       SET account_id = ?, p256dh = ?, auth = ?, user_agent = ?
     WHERE endpoint = ?`,
    accountId,
    sub.keys.p256dh,
    sub.keys.auth,
    userAgent ?? null,
    sub.endpoint
  );
}

export async function removePushSubscription(accountId: string, endpoint: string): Promise<void> {
  await queryRun(
    `DELETE FROM push_subscription WHERE account_id = ? AND endpoint = ?`,
    accountId,
    endpoint
  );
}

export async function pushSubscriptionsFor(accountId: string): Promise<Row[]> {
  return queryAll(
    `SELECT * FROM push_subscription WHERE account_id = ? ORDER BY created_at ASC`,
    accountId
  );
}

// The production sender; swapped via `sender` in sendPushToAccounts for tests.
// KID-816: web-push v4 is pure ESM with NAMED exports only (no `default`), so
// the old `(await import("web-push")).default` was `undefined` in the Next
// server bundle and every send threw `TypeError: Cannot read properties of
// undefined`. The namespace destructure works in both the server bundle
// (native import of the ESM namespace) and tests (mocks expose the same shape).
const defaultSender: PushSender = async ({ subscription, payload, config }) => {
  const { sendNotification } = await import("web-push");
  await sendNotification(
    {
      endpoint: String(subscription.endpoint),
      keys: { p256dh: String(subscription.p256dh), auth: String(subscription.auth) },
    },
    payload,
    { vapidDetails: { subject: config.subject, publicKey: config.publicKey, privateKey: config.privateKey }, TTL: 60 * 60 * 24 * 2 }
  );
};

const isStaleSubscriptionError = (err: unknown): boolean => {
  const status = (err as { statusCode?: unknown })?.statusCode;
  return status === 404 || status === 410;
};

// KID-2647: the push delivery ledger (migration 0076). Every real send
// attempt lands as one row (per account subscription) with its outcome, so
// the owner analytics can report an honest delivery-failure rate. Recording
// is best-effort: a ledger failure is logged and never affects the push.
const PUSH_DELIVERY_ERROR_MAX = 480;

function shortPushError(err: unknown): string {
  const status = (err as { statusCode?: unknown })?.statusCode;
  const raw = err instanceof Error ? err.message : String(err);
  const text = status ? `${String(status)}: ${raw}` : raw;
  return text.length > PUSH_DELIVERY_ERROR_MAX
    ? `${text.slice(0, PUSH_DELIVERY_ERROR_MAX)}…`
    : text;
}

async function recordPushDelivery(row: {
  instituteId: string | null;
  accountId: string;
  activity: string;
  kind: string;
  ref: string;
  attempt: number;
  outcome: "delivered" | "failed";
  lastError?: string | null;
}): Promise<void> {
  try {
    await queryRun(
      `INSERT INTO push_delivery
         (id, institute_id, account_id, activity, kind, ref, attempt, outcome, last_error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      uid(),
      row.instituteId,
      row.accountId,
      row.activity || null,
      row.kind,
      row.ref,
      row.attempt,
      row.outcome,
      row.lastError ?? null
    );
  } catch (err) {
    console.error(`KID-2647 push delivery record failed (account=${row.accountId}, ref=${row.ref}):`, err);
  }
}

/** Push opt-out: a stored disabled `notification_pref` row suppresses push;
 *  a missing row defaults to enabled for accounts holding a subscription. */
export async function isPushEnabled(accountId: string, activity: string): Promise<boolean> {
  const row = await queryGet(
    `SELECT enabled FROM notification_pref
     WHERE account_id = ? AND activity = ? AND channel = 'push'`,
    accountId,
    activity
  );
  return !row || Number(row.enabled) !== 0;
}

/**
 * Best-effort push fan-out for freshly emitted notification rows.
 * Honors the account locale for the title/body, per-activity push opt-out,
 * and never throws (each failure is logged). Returns the number of delivered
 * pushes (0 when nothing is configured/subscribed — a plain no-op).
 */
/** KID-2640: injectable native sender so unit tests observe FCM/APNs sends. */
export type NativePushSender = (args: {
  platform: "android" | "ios";
  token: string;
  payload: PushPayload;
  config: FcmConfig | ApnsConfig;
}) => Promise<void>;

export type PushProviderConfigs = {
  /** undefined = resolve from env; null = explicitly not configured. */
  vapid?: VapidConfig | null;
  fcm?: FcmConfig | null;
  apns?: ApnsConfig | null;
};

/** True when at least one push provider (web-push, FCM, APNs) is configured. */
export function anyPushProviderConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return !!vapidConfig(env) || !!fcmConfig(env) || !!apnsConfig(env);
}

export async function sendPushToAccounts(
  accountIds: string[],
  data: {
    activity: string;
    kind: string;
    payload: Record<string, unknown>;
    ref: string;
    /** KID-2647: attribution for the push_delivery ledger rows (the emitting
     *  institute). Null for institute-less emissions (e.g. platform pushes);
     *  those rows exist but never enter a per-institute failure rate. */
    instituteId?: string | null;
  },
  opts: { sender?: PushSender; nativeSender?: NativePushSender; configs?: PushProviderConfigs } = {}
): Promise<number> {
  const ids = [...new Set(accountIds.map(String))];
  if (ids.length === 0) return 0;
  const sender = opts.sender ?? defaultSender;
  // KID-2640: provider credentials resolve once per fan-out; explicit nulls
  // from tests mean "not configured" (distinct from undefined = read env).
  const vapid = opts.configs?.vapid === undefined ? vapidConfig() : opts.configs.vapid;
  const fcm = opts.configs?.fcm === undefined ? fcmConfig() : opts.configs.fcm;
  const apns = opts.configs?.apns === undefined ? apnsConfig() : opts.configs.apns;
  let delivered = 0;
  // KID-2609: resolve the recipient roles once so the deep link matches the
  // surface the push will open (parent /child vs staff /portal).
  let roleById = new Map<string, string>();
  try {
    const placeholders = ids.map(() => "?").join(", ");
    const roleRows = await queryAll(
      `SELECT id, role FROM account WHERE id IN (${placeholders})`,
      ...ids
    );
    roleById = new Map(roleRows.map((r) => [String(r.id), String(r.role ?? "")]));
  } catch (err) {
    console.error(`KID-2609 push role lookup failed (ref=${data.ref}):`, err);
  }
  for (const accountId of ids) {
    try {
      if (data.activity && !(await isPushEnabled(accountId, data.activity))) continue;
      const subscriptions = await pushSubscriptionsFor(accountId);
      const devices = await pushDevicesFor(accountId);
      if (subscriptions.length === 0 && devices.length === 0) continue;
      let attempt = 0;
      // Copy + deep link are computed at most once per account across both
      // stacks (web-push and native share the same localized push payload).
      let payloadPromise: Promise<PushPayload> | null = null;
      const ensurePayload = (): Promise<PushPayload> => {
        if (!payloadPromise) {
          payloadPromise = (async () => {
            const { title, body } = await pushCopyFor(accountId, data.kind, data.payload);
            return {
              title,
              body,
              icon: "/brand-icon.svg",
              url: pushDeepUrl(data.kind, data.payload, roleById.get(accountId)),
              tag: data.ref,
            };
          })();
        }
        return payloadPromise;
      };

      if (subscriptions.length > 0) {
        if (!vapid) {
          console.error(
            `KID-480 push configured=false: VAPID keys missing, ${subscriptions.length} subscription(s) for account=${accountId} skipped (ref=${data.ref})`
          );
          // KID-2647: the parent was subscribed and reachable in principle, so
          // this is an honest failed delivery attempt — record it.
          attempt = 1;
          await recordPushDelivery({
            instituteId: data.instituteId ?? null,
            accountId,
            activity: data.activity,
            kind: data.kind,
            ref: data.ref,
            attempt,
            outcome: "failed",
            lastError: "vapid_not_configured",
          });
        } else {
          const payload = await ensurePayload();
          for (const subscription of subscriptions) {
            attempt += 1;
            try {
              await sender({ subscription, payload: JSON.stringify(payload), config: vapid });
              delivered += 1;
              await recordPushDelivery({
                instituteId: data.instituteId ?? null,
                accountId,
                activity: data.activity,
                kind: data.kind,
                ref: data.ref,
                attempt,
                outcome: "delivered",
              });
            } catch (err) {
              if (isStaleSubscriptionError(err)) {
                // The browser is gone/unsubscribed: drop the row so future sends
                // don't retry dead endpoints forever.
                await removePushSubscription(accountId, String(subscription.endpoint));
              } else {
                console.error(`KID-480 push send failed (endpoint ends ...${String(subscription.endpoint).slice(-16)}, ref=${data.ref}):`, err);
              }
              // KID-2647: a failed send is still an attempt — including the
              // stale-subscription 404/410, which is a delivery failure from the
              // center's side until the parent re-subscribes.
              await recordPushDelivery({
                instituteId: data.instituteId ?? null,
                accountId,
                activity: data.activity,
                kind: data.kind,
                ref: data.ref,
                attempt,
                outcome: "failed",
                lastError: shortPushError(err),
              });
            }
          }
        }
      }

      // KID-2640: native app tokens. Each registered device is one attempt;
      // FCM (Android) and APNs (iOS) are selected by the row's platform.
      for (const device of devices) {
        const platform: "android" | "ios" = String(device.platform) === "ios" ? "ios" : "android";
        const token = String(device.token ?? "");
        if (!token) continue;
        const config = platform === "android" ? fcm : apns;
        if (!config) {
          const reason = platform === "android" ? "fcm_not_configured" : "apns_not_configured";
          console.error(
            `KID-2640 native push configured=false: ${reason}, account=${accountId} skipped (ref=${data.ref})`
          );
          attempt += 1;
          await recordPushDelivery({
            instituteId: data.instituteId ?? null,
            accountId,
            activity: data.activity,
            kind: data.kind,
            ref: data.ref,
            attempt,
            outcome: "failed",
            lastError: reason,
          });
          continue;
        }
        attempt += 1;
        try {
          const payload = await ensurePayload();
          if (opts.nativeSender) {
            await opts.nativeSender({ platform, token, payload, config });
          } else if (platform === "android") {
            await sendFcmMessage(config as FcmConfig, token, payload);
          } else {
            await sendApnsMessage(config as ApnsConfig, token, payload);
          }
          delivered += 1;
          await recordPushDelivery({
            instituteId: data.instituteId ?? null,
            accountId,
            activity: data.activity,
            kind: data.kind,
            ref: data.ref,
            attempt,
            outcome: "delivered",
          });
        } catch (err) {
          if (isStaleNativeTokenError(platform, err)) {
            // Provider says the token is dead (uninstalled / re-registered):
            // drop the registry row so future sends don't retry it forever.
            await removePushDeviceByToken(platform, token);
          } else {
            console.error(
              `KID-2640 native push send failed (platform=${platform}, account=${accountId}, ref=${data.ref}):`,
              err
            );
          }
          await recordPushDelivery({
            instituteId: data.instituteId ?? null,
            accountId,
            activity: data.activity,
            kind: data.kind,
            ref: data.ref,
            attempt,
            outcome: "failed",
            lastError: shortPushError(err),
          });
        }
      }
    } catch (err) {
      console.error(`KID-480 push fan-out failed (account=${accountId}, ref=${data.ref}):`, err);
    }
  }
  return delivered;
}
