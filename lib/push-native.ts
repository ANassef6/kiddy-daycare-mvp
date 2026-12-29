// KID-2640 (P2 Capacitor native push): FCM HTTP v1 (Android) and APNs HTTP/2
// (iOS) senders.
//
// Both providers use the Web Crypto API + global fetch so the same code runs
// in the Cloudflare Worker runtime and in Node 22+ (tests). No secrets are
// read from the repo: credentials arrive as env vars (or Paperclip/Cloudflare
// secrets) and a missing pair degrades to a logged skip / failed ledger row,
// never a thrown business error.
//
// Environment:
//   FCM_SERVICE_ACCOUNT_JSON   Firebase service-account JSON (raw, or base64
//                              of the JSON) — project_id, client_email,
//                              private_key. OAuth2 access tokens are minted
//                              via the JWT bearer flow and cached in memory.
//   APNS_KEY_P8                APNs auth key (.p8 PEM; raw or base64)
//   APNS_KEY_ID                APNs key id (10 chars)
//   APNS_TEAM_ID               Apple team id
//   APNS_BUNDLE_ID             iOS bundle id (sunshine app; set in P3)
//   APNS_ENVIRONMENT           "production" (default) or "sandbox"
//
// Token hygiene: provider "unregistered" errors (FCM 404 UNREGISTERED, APNs
// 410 Unregistered / 400 BadDeviceToken) are classified by
// `isStaleNativeTokenError` so the sender can delete the dead row.

import type { PushPayload } from "./push";

export type FcmConfig = {
  projectId: string;
  clientEmail: string;
  privateKey: string;
};

export type ApnsConfig = {
  keyP8: string;
  keyId: string;
  teamId: string;
  bundleId: string;
  environment: "production" | "sandbox";
};

export class PushProviderError extends Error {
  status?: number;
  code?: string;
  constructor(message: string, opts: { status?: number; code?: string } = {}) {
    super(message);
    this.name = "PushProviderError";
    this.status = opts.status;
    this.code = opts.code;
  }
}

function decodeEnvBlob(raw: string, kind: "json" | "pem"): string {
  const text = raw.trim();
  if (!text) return "";
  // Raw JSON stays byte-for-byte: JSON.parse decodes its own \n escapes (an
  // earlier unescape here turned private_key newlines into control chars).
  if (kind === "json") {
    if (text.startsWith("{")) return text;
    try {
      const decoded = atob(text.replace(/\s+/g, ""));
      if (decoded.trim().startsWith("{")) return decoded;
    } catch {
      // Not base64 — return as-is and let JSON.parse report the error.
    }
    return text;
  }
  if (text.includes("-----BEGIN")) return text.replace(/\\n/g, "\n");
  try {
    const decoded = atob(text.replace(/\s+/g, ""));
    if (decoded.includes("-----BEGIN")) return decoded;
  } catch {
    // Not base64 — fall through to the escaped-PEM normal path.
  }
  return text.replace(/\\n/g, "\n");
}

/** Parse the Firebase service-account JSON; null when unset or invalid. */
export function fcmConfig(env: Record<string, string | undefined> = process.env): FcmConfig | null {
  const raw = (env.FCM_SERVICE_ACCOUNT_JSON ?? "").trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(decodeEnvBlob(raw, "json")) as {
      project_id?: unknown;
      client_email?: unknown;
      private_key?: unknown;
    };
    const projectId = String(parsed.project_id ?? env.FCM_PROJECT_ID ?? "").trim();
    const clientEmail = String(parsed.client_email ?? "").trim();
    const privateKey = String(parsed.private_key ?? "").trim();
    if (!projectId || !clientEmail || !privateKey) {
      console.error("KID-2640 FCM_SERVICE_ACCOUNT_JSON is missing project_id/client_email/private_key");
      return null;
    }
    return { projectId, clientEmail, privateKey };
  } catch (err) {
    console.error("KID-2640 FCM_SERVICE_ACCOUNT_JSON is not valid JSON:", err);
    return null;
  }
}

/** Parse APNs token-auth settings; null when any required value is missing. */
export function apnsConfig(env: Record<string, string | undefined> = process.env): ApnsConfig | null {
  const keyP8 = decodeEnvBlob((env.APNS_KEY_P8 ?? "").trim(), "pem");
  const keyId = (env.APNS_KEY_ID ?? "").trim();
  const teamId = (env.APNS_TEAM_ID ?? "").trim();
  const bundleId = (env.APNS_BUNDLE_ID ?? "").trim();
  if (!keyP8 || !keyId || !teamId || !bundleId) return null;
  const environment =
    (env.APNS_ENVIRONMENT ?? "").trim().toLowerCase() === "sandbox" ? "sandbox" : "production";
  return { keyP8, keyId, teamId, bundleId, environment };
}

function base64UrlBytes(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlText(text: string): string {
  return base64UrlBytes(new TextEncoder().encode(text));
}

function pemToDer(pem: string): ArrayBuffer {
  const normalized = decodeEnvBlob(pem, "pem");
  const b64 = normalized.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const binary = atob(b64);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return buffer;
}

async function signJwt(
  alg: "RS256" | "ES256",
  privateKeyPem: string,
  claims: Record<string, unknown>
): Promise<string> {
  const header = base64UrlText(JSON.stringify({ alg, typ: "JWT" }));
  const body = base64UrlText(JSON.stringify(claims));
  const signingInput = `${header}.${body}`;
  const data = new TextEncoder().encode(signingInput);
  const keyData = pemToDer(privateKeyPem);
  let signature: ArrayBuffer;
  if (alg === "RS256") {
    const key = await crypto.subtle.importKey(
      "pkcs8",
      keyData,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["sign"]
    );
    signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, data);
  } else {
    const key = await crypto.subtle.importKey(
      "pkcs8",
      keyData,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign"]
    );
    signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, data);
  }
  return `${signingInput}.${base64UrlBytes(new Uint8Array(signature))}`;
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

let fcmTokenCache: {
  key: string;
  token: string;
  expiresAt: number;
} | null = null;

function fcmCacheKey(config: FcmConfig): string {
  return `${config.projectId}|${config.clientEmail}|${config.privateKey.slice(-24)}`;
}

async function fcmAccessToken(config: FcmConfig, fetchImpl: FetchLike): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const key = fcmCacheKey(config);
  if (fcmTokenCache && fcmTokenCache.key === key && fcmTokenCache.expiresAt - 60 > now) {
    return fcmTokenCache.token;
  }
  const assertion = await signJwt("RS256", config.privateKey, {
    iss: config.clientEmail,
    scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  });
  const res = await fetchImpl("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `grant_type=${encodeURIComponent(
      "urn:ietf:params:oauth:grant-type:jwt-bearer"
    )}&assertion=${encodeURIComponent(assertion)}`,
  });
  const text = await res.text();
  if (!res.ok) {
    throw new PushProviderError(
      `FCM OAuth failed (${res.status}): ${text.slice(0, 240)}`,
      { status: res.status, code: "fcm_oauth_failed" }
    );
  }
  let parsed: { access_token?: unknown; expires_in?: unknown } = {};
  try {
    parsed = JSON.parse(text) as typeof parsed;
  } catch (err) {
    throw new PushProviderError(`FCM OAuth response was not JSON: ${String(err)}`, {
      status: res.status,
      code: "fcm_oauth_bad_response",
    });
  }
  const token = String(parsed.access_token ?? "");
  if (!token) {
    throw new PushProviderError("FCM OAuth response did not include an access token", {
      status: res.status,
      code: "fcm_oauth_bad_response",
    });
  }
  const expiresIn = Number(parsed.expires_in ?? 3600) || 3600;
  fcmTokenCache = { key, token, expiresAt: now + expiresIn };
  return token;
}

function fcmErrorCode(text: string): string | undefined {
  try {
    const parsed = JSON.parse(text) as {
      error?: { status?: unknown; details?: Array<{ errorCode?: unknown }> };
    };
    for (const detail of parsed.error?.details ?? []) {
      if (detail && typeof detail.errorCode === "string") return detail.errorCode;
    }
    if (typeof parsed.error?.status === "string") return parsed.error.status;
  } catch {
    // Non-JSON error body — fall through to the HTTP status.
  }
  return undefined;
}

/**
 * Send one notification through FCM HTTP v1.
 * `fetchImpl` is injectable for unit tests (never used in production).
 */
export async function sendFcmMessage(
  config: FcmConfig,
  token: string,
  payload: PushPayload,
  fetchImpl: FetchLike = fetch
): Promise<void> {
  const accessToken = await fcmAccessToken(config, fetchImpl);
  const url = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(
    config.projectId
  )}/messages:send`;
  const res = await fetchImpl(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      message: {
        token,
        notification: { title: payload.title, body: payload.body },
        // Capacitor's pushNotificationActionPerformed reads `data`; the deep
        // link stays relative so the app resolves it against its own origin.
        data: {
          url: payload.url ?? "/",
          tag: payload.tag ?? "",
        },
        android: {
          priority: "high",
          notification: {
            sound: "default",
            ...(payload.tag ? { tag: payload.tag } : {}),
          },
        },
      },
    }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new PushProviderError(`FCM send failed (${res.status}): ${text.slice(0, 300)}`, {
      status: res.status,
      code: fcmErrorCode(text),
    });
  }
}

let apnsTokenCache: {
  key: string;
  jwt: string;
  mintedAt: number;
} | null = null;

function apnsCacheKey(config: ApnsConfig): string {
  return `${config.keyId}|${config.teamId}|${config.bundleId}|${config.keyP8.slice(-24)}`;
}

async function apnsJwt(config: ApnsConfig): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const key = apnsCacheKey(config);
  // Apple requires a token refresh at least every 60 minutes and no more
  // often than every 20 minutes; 45 minutes is inside both bounds.
  if (apnsTokenCache && apnsTokenCache.key === key && now - apnsTokenCache.mintedAt < 45 * 60) {
    return apnsTokenCache.jwt;
  }
  const jwt = await signJwt("ES256", config.keyP8, {
    iss: config.teamId,
    iat: now,
  });
  apnsTokenCache = { key, jwt, mintedAt: now };
  return jwt;
}

function apnsReason(text: string): string | undefined {
  try {
    const parsed = JSON.parse(text) as { reason?: unknown };
    return typeof parsed.reason === "string" ? parsed.reason : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Send one alert through APNs token-based auth (HTTP/2).
 * `fetchImpl` is injectable for unit tests. Cloudflare Workers fetch negotiates
 * HTTP/2 to Apple; live iOS verification happens in P3 with the Apple account.
 */
export async function sendApnsMessage(
  config: ApnsConfig,
  token: string,
  payload: PushPayload,
  fetchImpl: FetchLike = fetch
): Promise<void> {
  const jwt = await apnsJwt(config);
  const host =
    config.environment === "sandbox"
      ? "https://api.sandbox.push.apple.com"
      : "https://api.push.apple.com";
  const res = await fetchImpl(`${host}/3/device/${encodeURIComponent(token)}`, {
    method: "POST",
    headers: {
      authorization: `bearer ${jwt}`,
      "apns-topic": config.bundleId,
      "apns-push-type": "alert",
      "apns-priority": "10",
      "apns-expiration": String(Math.floor(Date.now() / 1000) + 60 * 60 * 24),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      aps: {
        alert: { title: payload.title, body: payload.body },
        sound: "default",
        ...(payload.tag ? { "thread-id": payload.tag } : {}),
      },
      url: payload.url ?? "/",
    }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new PushProviderError(`APNs send failed (${res.status}): ${text.slice(0, 300)}`, {
      status: res.status,
      code: apnsReason(text),
    });
  }
}

/** Dead token from the provider's point of view — delete the registry row. */
export function isStaleNativeTokenError(platform: "android" | "ios", err: unknown): boolean {
  const status = (err as { status?: unknown })?.status;
  const code = String((err as { code?: unknown })?.code ?? "");
  if (platform === "android") {
    if (status === 404) return true;
    return /UNREGISTERED|NOT_REGISTERED|registration-token-not-registered/i.test(code);
  }
  if (status === 410) return true;
  return /Unregistered|BadDeviceToken|DeviceTokenNotForTopic/.test(code);
}
