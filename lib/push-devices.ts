// KID-2640 (P2 Capacitor native push): device-token registry.
//
// Native Capacitor apps register their FCM (Android) / APNs (iOS) token
// through POST /api/push/device after `@capacitor/push-notifications` emits
// the `registration` event. Rows live in `push_device` (migration 0077) and
// are read by the dual-stack sender in lib/push.ts.
//
// Rules:
//   * a token is unique per platform: re-registering re-points the row to
//     the current account and refreshes device_id/app_version,
//   * the same install re-registering a fresh token drops the old row for
//     that (platform, device_id) so dead tokens do not pile up,
//   * removal is scoped to the calling account; the sender removes stale
//     tokens (FCM 404 UNREGISTERED / APNs 410) globally by (platform, token).

import { queryAll, queryGet, queryRun, uid, type Row } from "./db";

export type PushDevicePlatform = "android" | "ios";

export type PushDeviceInput = {
  platform: PushDevicePlatform;
  token: string;
  deviceId?: string | null;
  appVersion?: string | null;
};

const TOKEN_MAX = 4096;
const TOKEN_MIN = 8;
const DEVICE_ID_MAX = 128;
const APP_VERSION_MAX = 64;
// FCM registration tokens are URL-safe base64-ish (letters, digits, :, -, _);
// APNs tokens are lowercase hex. Accept the union, never whitespace/control.
const TOKEN_RE = /^[A-Za-z0-9:_\-=]+$/;

export function normalizePushPlatform(value: unknown): PushDevicePlatform | null {
  const platform = String(value ?? "").trim().toLowerCase();
  return platform === "android" || platform === "ios" ? platform : null;
}

export function normalizePushToken(value: unknown): string | null {
  const token = String(value ?? "").trim();
  if (token.length < TOKEN_MIN || token.length > TOKEN_MAX) return null;
  if (!TOKEN_RE.test(token)) return null;
  return token;
}

function cleanOptional(value: unknown, max: number): string | null {
  const text = String(value ?? "").trim();
  if (!text) return null;
  if (text.length > max) return text.slice(0, max);
  return text;
}

export function isValidPushDeviceInput(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const input = value as { platform?: unknown; token?: unknown };
  return normalizePushPlatform(input.platform) !== null && normalizePushToken(input.token) !== null;
}

/** Insert-or-repoint a device token for the signed-in account. */
export async function registerPushDevice(
  accountId: string,
  input: PushDeviceInput
): Promise<void> {
  const platform = normalizePushPlatform(input.platform);
  const token = normalizePushToken(input.token);
  if (!platform || !token) throw new Error("registerPushDevice: invalid platform or token");
  const deviceId = cleanOptional(input.deviceId, DEVICE_ID_MAX);
  const appVersion = cleanOptional(input.appVersion, APP_VERSION_MAX);
  const now = new Date().toISOString();

  // A re-registration on the same install with a fresh token retires the old
  // token row (regardless of which account owned it) so stale rows stay out
  // of the send path.
  if (deviceId) {
    await queryRun(
      `DELETE FROM push_device
        WHERE platform = ? AND device_id = ? AND token <> ?`,
      platform,
      deviceId,
      token
    );
  }

  await queryRun(
    `INSERT INTO push_device
       (id, account_id, platform, token, device_id, app_version, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
    uid(),
    accountId,
    platform,
    token,
    deviceId,
    appVersion,
    now,
    now
  );
  // Same token re-registered (same account refresh, or a different account
  // signing in on the same install): re-point the unique row to this account
  // and refresh the metadata. COALESCE keeps earlier values if the client did
  // not resend them.
  await queryRun(
    `UPDATE push_device
        SET account_id = ?,
            device_id = COALESCE(?, device_id),
            app_version = COALESCE(?, app_version),
            updated_at = ?
      WHERE platform = ? AND token = ?`,
    accountId,
    deviceId,
    appVersion,
    now,
    platform,
    token
  );
}

/** Remove a device token owned by the signed-in account (turn off / logout). */
export async function removePushDevice(
  accountId: string,
  token: string,
  platform?: PushDevicePlatform | null
): Promise<void> {
  const normalized = normalizePushToken(token);
  if (!normalized) return;
  if (platform) {
    await queryRun(
      `DELETE FROM push_device WHERE account_id = ? AND platform = ? AND token = ?`,
      accountId,
      platform,
      normalized
    );
    return;
  }
  await queryRun(
    `DELETE FROM push_device WHERE account_id = ? AND token = ?`,
    accountId,
    normalized
  );
}

/** Remove a token the provider reported as unregistered (sender-side cleanup). */
export async function removePushDeviceByToken(
  platform: PushDevicePlatform,
  token: string
): Promise<void> {
  await queryRun(
    `DELETE FROM push_device WHERE platform = ? AND token = ?`,
    platform,
    String(token)
  );
}

export async function pushDevicesFor(accountId: string): Promise<Row[]> {
  return queryAll(
    `SELECT * FROM push_device WHERE account_id = ? ORDER BY created_at ASC`,
    accountId
  );
}

export async function pushDeviceForAccountToken(
  accountId: string,
  platform: PushDevicePlatform,
  token: string
): Promise<Row | undefined> {
  return queryGet(
    `SELECT * FROM push_device WHERE account_id = ? AND platform = ? AND token = ?`,
    accountId,
    platform,
    token
  );
}
