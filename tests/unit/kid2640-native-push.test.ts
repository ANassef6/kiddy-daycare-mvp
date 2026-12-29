// KID-2640: native push backend (FCM HTTP v1 + APNs) and device-token
// registry, plus the dual-stack send path (web-push + FCM/APNs).
//
// Pinned here:
//   1. push_device registry: token is unique per platform, re-registering
//      re-points to the current account, a fresh token on the same install
//      retires the old row, removal is account-scoped.
//   2. sendPushToAccounts fans out to web subscriptions AND native device
//      tokens; each attempt lands a push_delivery row with a shared ordinal.
//   3. Missing provider credentials record failed attempts
//      (fcm_not_configured / apns_not_configured) and never throw.
//   4. Provider "unregistered" responses delete the dead token.
//   5. FCM/APNs request shapes + JWT bearer auth + config parsing are real
//      (Web Crypto signing verified through injected fetch implementations).

process.env.TZ = "UTC";

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("web-push", () => ({
  sendNotification: async () => {},
}));

import { queryAll, queryGet, queryRun } from "@/lib/db";
import { createAccount } from "@/lib/auth";
import {
  normalizePushPlatform,
  normalizePushToken,
  pushDevicesFor,
  registerPushDevice,
  removePushDevice,
} from "@/lib/push-devices";
import {
  apnsConfig,
  fcmConfig,
  isStaleNativeTokenError,
  PushProviderError,
  sendApnsMessage,
  sendFcmMessage,
  type ApnsConfig,
  type FcmConfig,
} from "@/lib/push-native";
import {
  anyPushProviderConfigured,
  savePushSubscription,
  sendPushToAccounts,
  type NativePushSender,
} from "@/lib/push";
import { seedFixture } from "../helpers";

const VAPID = {
  subject: "mailto:kiddy-push@kiddy.local",
  publicKey: "vapid-public-test",
  privateKey: "vapid-private-test",
};
const FCM: FcmConfig = {
  projectId: "kiddy-test",
  clientEmail: "push@kiddy-test.iam.gserviceaccount.com",
  privateKey: "unused-by-injected-sender",
};
const APNS: ApnsConfig = {
  keyP8: "unused-by-injected-sender",
  keyId: "KEY1234567",
  teamId: "TEAM123456",
  bundleId: "sunshine.kiddy.app",
  environment: "production",
};

let iid = "";

async function makeAccount(role: "parent" | "admin" = "parent"): Promise<string> {
  const acc = await createAccount({
    email: `kid2640-${role}-${Math.random().toString(36).slice(2)}@test.local`,
    password: "pass",
    fullName: "KID-2640",
    role,
  });
  return String(acc.id);
}

beforeEach(async () => {
  await seedFixture();
  iid = String((await queryGet("SELECT id FROM institute LIMIT 1"))!.id);
  process.env.VAPID_PUBLIC_KEY = VAPID.publicKey;
  process.env.VAPID_PRIVATE_KEY = VAPID.privateKey;
  process.env.VAPID_SUBJECT = VAPID.subject;
});

describe("KID-2640 device-token registry", () => {
  it("validates platform and token shapes", () => {
    expect(normalizePushPlatform("Android")).toBe("android");
    expect(normalizePushPlatform("iOS")).toBe("ios");
    expect(normalizePushPlatform("web")).toBeNull();
    expect(normalizePushToken("a".repeat(32))).toBe("a".repeat(32));
    expect(normalizePushToken("short")).toBeNull();
    expect(normalizePushToken("has space in token")).toBeNull();
    expect(normalizePushToken("")).toBeNull();
  });

  it("stores a device token, re-points on account switch and retires old tokens per install", async () => {
    const a = await makeAccount();
    const b = await makeAccount();
    const tokenA = "fcm-token-aaaaaaaaaaaaaaaa";
    const tokenB = "fcm-token-bbbbbbbbbbbbbbbb";
    await registerPushDevice(a, {
      platform: "android",
      token: tokenA,
      deviceId: "install-1",
      appVersion: "8.0.0",
    });
    let rows = await pushDevicesFor(a);
    expect(rows).toHaveLength(1);
    expect(String(rows[0].platform)).toBe("android");
    expect(String(rows[0].token)).toBe(tokenA);
    expect(String(rows[0].device_id)).toBe("install-1");

    // A different account signs in on the same install with the same token:
    // the unique (platform, token) row moves to B instead of duplicating.
    await registerPushDevice(b, {
      platform: "android",
      token: tokenA,
      deviceId: "install-1",
      appVersion: "8.0.0",
    });
    expect(await pushDevicesFor(a)).toHaveLength(0);
    expect(await pushDevicesFor(b)).toHaveLength(1);
    expect(await queryAll("SELECT * FROM push_device")).toHaveLength(1);

    // Same install refreshes its token: old token row is retired.
    await registerPushDevice(b, {
      platform: "android",
      token: tokenB,
      deviceId: "install-1",
      appVersion: "9.0.0",
    });
    rows = await pushDevicesFor(b);
    expect(rows).toHaveLength(1);
    expect(String(rows[0].token)).toBe(tokenB);
    expect(String(rows[0].app_version)).toBe("9.0.0");

    // Removal is scoped to the owning account.
    await removePushDevice(a, tokenB);
    expect(await pushDevicesFor(b)).toHaveLength(1);
    await removePushDevice(b, tokenB);
    expect(await pushDevicesFor(b)).toHaveLength(0);
  });
});

describe("KID-2640 dual-stack send path", () => {
  it("fans out to web subscriptions + Android/iOS devices with one copy and ledger rows", async () => {
    const accountId = await makeAccount();
    const childId = "child-kid2640";
    await savePushSubscription(accountId, {
      endpoint: "https://push.test/kid2640-web",
      keys: { p256dh: "k", auth: "a" },
    });
    await registerPushDevice(accountId, {
      platform: "android",
      token: "fcm-token-android-0001",
      deviceId: "install-a",
    });
    await registerPushDevice(accountId, {
      platform: "ios",
      token: "apns-token-ios-0001",
      deviceId: "install-i",
    });
    const webSends: Array<{ endpoint: string; payload: Record<string, unknown> }> = [];
    const nativeSends: Array<{ platform: string; token: string; title: string; url: string; tag: string }> = [];
    const nativeSender: NativePushSender = async ({ platform, token, payload, config }) => {
      expect(config).toBeTruthy();
      nativeSends.push({
        platform,
        token,
        title: payload.title,
        url: String(payload.url ?? ""),
        tag: String(payload.tag ?? ""),
      });
    };
    const delivered = await sendPushToAccounts(
      [accountId],
      {
        instituteId: iid,
        activity: "attendance",
        kind: "check_in",
        payload: { childId, childName: "Ella Test", at: "2026-11-11T10:00:00.000Z" },
        ref: "manual-checkin-child-kid2640-2026-11-11-10:00",
      },
      {
        sender: async ({ subscription, payload }) => {
          webSends.push({
            endpoint: String(subscription.endpoint),
            payload: JSON.parse(payload),
          });
        },
        nativeSender,
        configs: { vapid: VAPID, fcm: FCM, apns: APNS },
      }
    );
    expect(delivered).toBe(3);
    expect(webSends).toHaveLength(1);
    expect(webSends[0].endpoint).toBe("https://push.test/kid2640-web");
    expect(webSends[0].payload.url).toBe(`/child/${childId}#attendance`);
    expect(nativeSends).toHaveLength(2);
    expect(nativeSends.map((s) => s.platform)).toEqual(["android", "ios"]);
    expect(nativeSends.map((s) => s.token)).toEqual([
      "fcm-token-android-0001",
      "apns-token-ios-0001",
    ]);
    for (const send of [...webSends.map((w) => w.payload), ...nativeSends]) {
      expect(send.title).toBe("Ella Test checked in");
      expect(send.url).toBe(`/child/${childId}#attendance`);
      expect(send.tag).toBe("manual-checkin-child-kid2640-2026-11-11-10:00");
    }
    const ledger = await queryAll(
      "SELECT * FROM push_delivery WHERE account_id = ? ORDER BY attempt",
      accountId
    );
    expect(ledger.map((r) => String(r.attempt))).toEqual(["1", "2", "3"]);
    expect(ledger.map((r) => String(r.outcome))).toEqual(["delivered", "delivered", "delivered"]);
  });

  it("records failed attempts when FCM/APNs credentials are missing and never throws", async () => {
    const accountId = await makeAccount();
    await registerPushDevice(accountId, { platform: "android", token: "fcm-token-missing-1" });
    await registerPushDevice(accountId, { platform: "ios", token: "apns-token-missing-1" });
    let called = 0;
    const delivered = await sendPushToAccounts(
      [accountId],
      {
        instituteId: iid,
        activity: "attendance",
        kind: "check_out",
        payload: { childId: "c1", childName: "Kid", at: "2026-11-11T15:00:00.000Z" },
        ref: "manual-checkout-missing",
      },
      {
        nativeSender: async () => {
          called += 1;
        },
        configs: { vapid: null, fcm: null, apns: null },
      }
    );
    expect(delivered).toBe(0);
    expect(called).toBe(0);
    const ledger = await queryAll(
      "SELECT last_error, outcome FROM push_delivery WHERE account_id = ? ORDER BY last_error",
      accountId
    );
    expect(ledger.map((r) => String(r.outcome))).toEqual(["failed", "failed"]);
    expect(ledger.map((r) => String(r.last_error))).toEqual([
      "apns_not_configured",
      "fcm_not_configured",
    ]);
  });

  it("deletes a dead token when the provider reports it unregistered", async () => {
    const accountId = await makeAccount();
    await registerPushDevice(accountId, { platform: "android", token: "fcm-token-dead-1" });
    await registerPushDevice(accountId, { platform: "ios", token: "apns-token-dead-1" });
    const delivered = await sendPushToAccounts(
      [accountId],
      {
        instituteId: iid,
        activity: "attendance",
        kind: "check_in",
        payload: { childId: "c1", childName: "Kid", at: "2026-11-11T10:00:00.000Z" },
        ref: "manual-checkin-dead",
      },
      {
        nativeSender: async ({ platform }) => {
          if (platform === "android") {
            throw new PushProviderError("FCM 404", { status: 404, code: "UNREGISTERED" });
          }
          throw new PushProviderError("APNs 410", { status: 410, code: "Unregistered" });
        },
        configs: { vapid: null, fcm: FCM, apns: APNS },
      }
    );
    expect(delivered).toBe(0);
    expect(await pushDevicesFor(accountId)).toHaveLength(0);
    const ledger = await queryAll(
      "SELECT outcome FROM push_delivery WHERE account_id = ?",
      accountId
    );
    expect(ledger).toHaveLength(2);
    expect(ledger.every((r) => String(r.outcome) === "failed")).toBe(true);
  });

  it("honors the push opt-out for native devices too", async () => {
    const accountId = await makeAccount();
    await registerPushDevice(accountId, { platform: "android", token: "fcm-token-optout-1" });
    await queryRun(
      `INSERT INTO notification_pref (account_id, activity, channel, enabled)
       VALUES (?, 'attendance', 'push', 0)`,
      accountId
    );
    let called = 0;
    const delivered = await sendPushToAccounts(
      [accountId],
      {
        instituteId: iid,
        activity: "attendance",
        kind: "check_in",
        payload: { childId: "c1", childName: "Kid", at: "2026-11-11T10:00:00.000Z" },
        ref: "manual-checkin-optout",
      },
      {
        nativeSender: async () => {
          called += 1;
        },
        configs: { vapid: null, fcm: FCM, apns: APNS },
      }
    );
    expect(delivered).toBe(0);
    expect(called).toBe(0);
    expect(await queryAll("SELECT * FROM push_delivery")).toHaveLength(0);
  });
});

function base64Pem(der: ArrayBuffer): string {
  const body = Buffer.from(der)
    .toString("base64")
    .match(/.{1,64}/g)!
    .join("\n");
  return `-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----\n`;
}

async function rsaPrivatePem(): Promise<string> {
  const pair = (await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"]
  )) as CryptoKeyPair;
  return base64Pem(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
}

async function ecPrivatePem(): Promise<string> {
  const pair = (await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"]
  )) as CryptoKeyPair;
  return base64Pem(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
}

describe("KID-2640 FCM HTTP v1 sender", () => {
  it("mints an RS256 OAuth token, caches it, and sends the expected message body", async () => {
    const privateKey = await rsaPrivatePem();
    const config: FcmConfig = {
      projectId: "kiddy-test-fcm",
      clientEmail: `kid2640-${Date.now()}@kiddy-test.iam.gserviceaccount.com`,
      privateKey,
    };
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fakeFetch = async (url: string, init?: RequestInit): Promise<Response> => {
      calls.push({ url, init });
      if (url === "https://oauth2.googleapis.com/token") {
        return new Response(
          JSON.stringify({ access_token: "fcm-access-token", expires_in: 3600 }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.includes("/messages:send")) {
        return new Response(JSON.stringify({ name: "projects/kiddy-test-fcm/messages/1" }), {
          status: 200,
        });
      }
      throw new Error(`unexpected fetch ${url}`);
    };
    const payload = {
      title: "Ella checked in",
      body: "Check-in recorded at 10:00.",
      url: "/child/c1#attendance",
      tag: "manual-in-1",
      icon: "/brand-icon.svg",
    };
    await sendFcmMessage(config, "fcm-device-token-1", payload, fakeFetch);
    expect(calls).toHaveLength(2);
    expect(calls[0].url).toBe("https://oauth2.googleapis.com/token");
    const tokenBody = String(calls[0].init?.body ?? "");
    expect(tokenBody).toContain("grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer");
    expect(tokenBody).toContain("assertion=");
    expect(calls[1].url).toBe(
      "https://fcm.googleapis.com/v1/projects/kiddy-test-fcm/messages:send"
    );
    const headers = calls[1].init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer fcm-access-token");
    const body = JSON.parse(String(calls[1].init?.body)) as {
      message: {
        token: string;
        notification: { title: string; body: string };
        data: { url: string; tag: string };
        android: { priority: string; notification: { sound: string; tag?: string } };
      };
    };
    expect(body.message.token).toBe("fcm-device-token-1");
    expect(body.message.notification).toEqual({
      title: "Ella checked in",
      body: "Check-in recorded at 10:00.",
    });
    expect(body.message.data).toEqual({ url: "/child/c1#attendance", tag: "manual-in-1" });
    expect(body.message.android.priority).toBe("high");
    expect(body.message.android.notification.sound).toBe("default");
    expect(body.message.android.notification.tag).toBe("manual-in-1");

    // Second send reuses the cached access token (no new OAuth call).
    await sendFcmMessage(config, "fcm-device-token-2", payload, fakeFetch);
    expect(calls.filter((c) => c.url === "https://oauth2.googleapis.com/token")).toHaveLength(1);
    expect(calls.filter((c) => c.url.includes("/messages:send"))).toHaveLength(2);
  });

  it("classifies FCM 404 UNREGISTERED as a stale token", async () => {
    const privateKey = await rsaPrivatePem();
    const config: FcmConfig = {
      projectId: "kiddy-test-fcm-err",
      clientEmail: `kid2640-err-${Date.now()}@kiddy-test.iam.gserviceaccount.com`,
      privateKey,
    };
    const fakeFetch = async (url: string): Promise<Response> => {
      if (url === "https://oauth2.googleapis.com/token") {
        return new Response(JSON.stringify({ access_token: "t", expires_in: 3600 }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          error: {
            code: 404,
            status: "NOT_FOUND",
            details: [{ "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError", errorCode: "UNREGISTERED" }],
          },
        }),
        { status: 404 }
      );
    };
    let captured: unknown;
    try {
      await sendFcmMessage(config, "dead", { title: "x", body: "y" }, fakeFetch);
    } catch (err) {
      captured = err;
    }
    expect(captured).toBeInstanceOf(PushProviderError);
    expect((captured as PushProviderError).status).toBe(404);
    expect((captured as PushProviderError).code).toBe("UNREGISTERED");
    expect(isStaleNativeTokenError("android", captured)).toBe(true);
  });
});

describe("KID-2640 APNs sender", () => {
  it("mints an ES256 JWT and sends the expected APNs payload (production + sandbox hosts)", async () => {
    const keyP8 = await ecPrivatePem();
    const config: ApnsConfig = {
      keyP8,
      keyId: "KEY1234567",
      teamId: "TEAM123456",
      bundleId: "sunshine.kiddy.app",
      environment: "production",
    };
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fakeFetch = async (url: string, init?: RequestInit): Promise<Response> => {
      calls.push({ url, init });
      return new Response("", { status: 200 });
    };
    await sendApnsMessage(
      config,
      "apns-device-token-1",
      {
        title: "Ella checked in",
        body: "Check-in recorded at 10:00.",
        url: "/child/c1#attendance",
        tag: "manual-in-1",
      },
      fakeFetch
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.push.apple.com/3/device/apns-device-token-1");
    const headers = calls[0].init?.headers as Record<string, string>;
    expect(headers.authorization).toMatch(/^bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(headers["apns-topic"]).toBe("sunshine.kiddy.app");
    expect(headers["apns-push-type"]).toBe("alert");
    const body = JSON.parse(String(calls[0].init?.body)) as {
      aps: { alert: { title: string; body: string }; sound: string; "thread-id": string };
      url: string;
    };
    expect(body.aps.alert).toEqual({
      title: "Ella checked in",
      body: "Check-in recorded at 10:00.",
    });
    expect(body.aps.sound).toBe("default");
    expect(body.aps["thread-id"]).toBe("manual-in-1");
    expect(body.url).toBe("/child/c1#attendance");

    await sendApnsMessage(
      { ...config, environment: "sandbox" },
      "apns-device-token-2",
      { title: "x", body: "y" },
      fakeFetch
    );
    expect(calls[1].url).toBe("https://api.sandbox.push.apple.com/3/device/apns-device-token-2");
  });

  it("classifies APNs 410 Unregistered as a stale token", async () => {
    const keyP8 = await ecPrivatePem();
    const config: ApnsConfig = {
      keyP8,
      keyId: "KEY1234567",
      teamId: "TEAM123456",
      bundleId: "sunshine.kiddy.app",
      environment: "production",
    };
    const fakeFetch = async (): Promise<Response> =>
      new Response(JSON.stringify({ reason: "Unregistered", timestamp: Date.now() }), {
        status: 410,
      });
    let captured: unknown;
    try {
      await sendApnsMessage(config, "dead", { title: "x", body: "y" }, fakeFetch);
    } catch (err) {
      captured = err;
    }
    expect(captured).toBeInstanceOf(PushProviderError);
    expect((captured as PushProviderError).status).toBe(410);
    expect((captured as PushProviderError).code).toBe("Unregistered");
    expect(isStaleNativeTokenError("ios", captured)).toBe(true);
  });
});

describe("KID-2640 provider config parsing", () => {
  it("parses FCM service-account JSON (raw and base64) and rejects invalid values", () => {
    const json = JSON.stringify({
      project_id: "kiddy-proj",
      client_email: "svc@kiddy-proj.iam.gserviceaccount.com",
      private_key: "-----BEGIN PRIVATE KEY-----\nABC\n-----END PRIVATE KEY-----\n",
    });
    expect(fcmConfig({ FCM_SERVICE_ACCOUNT_JSON: json })).toEqual({
      projectId: "kiddy-proj",
      clientEmail: "svc@kiddy-proj.iam.gserviceaccount.com",
      privateKey: "-----BEGIN PRIVATE KEY-----\nABC\n-----END PRIVATE KEY-----",
    });
    expect(
      fcmConfig({ FCM_SERVICE_ACCOUNT_JSON: Buffer.from(json).toString("base64") })?.projectId
    ).toBe("kiddy-proj");
    expect(fcmConfig({})).toBeNull();
    expect(fcmConfig({ FCM_SERVICE_ACCOUNT_JSON: "not-json" })).toBeNull();
  });

  it("parses APNs config and defaults the environment to production", () => {
    const env = {
      APNS_KEY_P8: "-----BEGIN PRIVATE KEY-----\nABC\n-----END PRIVATE KEY-----\n",
      APNS_KEY_ID: "KEY1234567",
      APNS_TEAM_ID: "TEAM123456",
      APNS_BUNDLE_ID: "sunshine.kiddy.app",
    };
    expect(apnsConfig(env)?.environment).toBe("production");
    expect(apnsConfig({ ...env, APNS_ENVIRONMENT: "sandbox" })?.environment).toBe("sandbox");
    expect(apnsConfig({ APNS_KEY_P8: env.APNS_KEY_P8 })).toBeNull();
    expect(anyPushProviderConfigured({})).toBe(false);
    expect(anyPushProviderConfigured({ VAPID_PUBLIC_KEY: "p", VAPID_PRIVATE_KEY: "s" })).toBe(true);
  });
});
