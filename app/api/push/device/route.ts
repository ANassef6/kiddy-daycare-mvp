import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { readSessionFromCookieValue } from "@/lib/auth";
import { ensureSchema } from "@/lib/db";
import {
  normalizePushPlatform,
  normalizePushToken,
  registerPushDevice,
  removePushDevice,
} from "@/lib/push-devices";
import { ensureDefaultPushPrefs } from "@/lib/store";
import { throttle, RATE_LIMIT_RULES } from "@/lib/rate-limit";

// KID-2640: store (or drop) the calling Capacitor app's native push token
// (FCM on Android, APNs on iOS) for the signed-in account. The client
// component `NativePushRegistration` posts here after
// `@capacitor/push-notifications` emits the `registration` event — on first
// launch after login and again whenever the token refreshes. Mirrors
// /api/push/subscribe: session-gated, rate-limited, idempotent.
export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" };
type SessionLike = { accountId: string } | null;

async function session(): Promise<SessionLike> {
  return readSessionFromCookieValue((await cookies()).get("kiddy_sess")?.value ?? null) as SessionLike;
}

export async function POST(request: Request) {
  const s = await session();
  if (!s?.accountId) {
    return NextResponse.json(
      { error: { code: "unauthorized", message: "Sign in to register a device for push." } },
      { status: 401, headers: noStore }
    );
  }
  const limit = await throttle("pushSubscribe", RATE_LIMIT_RULES.pushSubscribeAccount, String(s.accountId));
  if (!limit.ok) {
    return NextResponse.json(
      { error: { code: "rate_limited", message: "Too many device updates. Try again later." } },
      { status: 429, headers: { ...noStore, "Retry-After": String(limit.retryAfterSec) } }
    );
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: { code: "invalid_json", message: "Body must be a JSON object." } },
      { status: 400, headers: noStore }
    );
  }
  const input = (body ?? {}) as {
    token?: unknown;
    platform?: unknown;
    deviceId?: unknown;
    appVersion?: unknown;
  };
  const platform = normalizePushPlatform(input.platform);
  const token = normalizePushToken(input.token);
  if (!platform || !token) {
    return NextResponse.json(
      { error: { code: "invalid_device", message: "platform must be android or ios and token must be valid." } },
      { status: 422, headers: noStore }
    );
  }
  try {
    await ensureSchema();
    await registerPushDevice(String(s.accountId), {
      platform,
      token,
      deviceId: typeof input.deviceId === "string" ? input.deviceId : null,
      appVersion: typeof input.appVersion === "string" ? input.appVersion : null,
    });
    await ensureDefaultPushPrefs(String(s.accountId));
    return NextResponse.json({ ok: true }, { headers: noStore });
  } catch (err) {
    console.error("KID-2640 push device register failed:", err);
    return NextResponse.json(
      { error: { code: "device_failed", message: "Could not save the device token." } },
      { status: 502, headers: noStore }
    );
  }
}

export async function DELETE(request: Request) {
  const s = await session();
  if (!s?.accountId) {
    return NextResponse.json(
      { error: { code: "unauthorized", message: "Sign in to remove a device token." } },
      { status: 401, headers: noStore }
    );
  }
  const limit = await throttle("pushSubscribe", RATE_LIMIT_RULES.pushSubscribeAccount, String(s.accountId));
  if (!limit.ok) {
    return NextResponse.json(
      { error: { code: "rate_limited", message: "Too many device updates. Try again later." } },
      { status: 429, headers: { ...noStore, "Retry-After": String(limit.retryAfterSec) } }
    );
  }
  try {
    const body = (await request.json()) as { token?: unknown; platform?: unknown };
    const token = normalizePushToken(body?.token);
    if (!token) {
      return NextResponse.json(
        { error: { code: "invalid_device", message: "token must be valid." } },
        { status: 422, headers: noStore }
      );
    }
    await ensureSchema();
    await removePushDevice(
      String(s.accountId),
      token,
      normalizePushPlatform(body?.platform)
    );
    return NextResponse.json({ ok: true }, { headers: noStore });
  } catch (err) {
    console.error("KID-2640 push device remove failed:", err);
    return NextResponse.json(
      { error: { code: "device_failed", message: "Could not remove the device token." } },
      { status: 502, headers: noStore }
    );
  }
}
