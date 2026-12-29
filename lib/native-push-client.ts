"use client";

// KID-2640: Capacitor native push helpers shared by the first-launch
// registration component and the settings card. All calls are no-ops on the
// plain web: `window.Capacitor` is only injected inside the native shell.

export type NativePushPlatform = "android" | "ios";

type CapacitorGlobal = {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
};

export function nativePushPlatform(): NativePushPlatform | null {
  if (typeof window === "undefined") return null;
  const cap = (window as unknown as { Capacitor?: CapacitorGlobal }).Capacitor;
  if (!cap?.isNativePlatform?.()) return null;
  const platform = String(cap.getPlatform?.() ?? "").toLowerCase();
  return platform === "android" || platform === "ios" ? platform : null;
}

const DEVICE_ID_KEY = "kiddy:pushDeviceId";

function pushDeviceId(): string {
  try {
    let id = window.localStorage.getItem(DEVICE_ID_KEY);
    if (!id) {
      const random =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
      id = random;
      window.localStorage.setItem(DEVICE_ID_KEY, id);
    }
    return id;
  } catch {
    return "";
  }
}

/** POST the native device token to the server for the signed-in account. */
export async function syncNativePushToken(
  token: string,
  platform: NativePushPlatform,
  appVersion?: string
): Promise<boolean> {
  try {
    const res = await fetch("/api/push/device", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token,
        platform,
        deviceId: pushDeviceId(),
        appVersion: appVersion ?? "",
      }),
    });
    return res.ok;
  } catch (err) {
    console.error("KID-2640 native push token sync failed:", err);
    return false;
  }
}

export type NativePushPermission = "granted" | "denied" | "prompt" | "unsupported";

/** Current OS notification permission for the app (for the settings card). */
export async function nativePushPermission(): Promise<NativePushPermission> {
  try {
    const { PushNotifications } = await import("@capacitor/push-notifications");
    const status = await PushNotifications.checkPermissions();
    if (status.receive === "granted") return "granted";
    if (status.receive === "denied") return "denied";
    return "prompt";
  } catch (err) {
    console.warn("KID-2640 native push permission check failed:", err);
    return "unsupported";
  }
}

/** Ask for permission (first time) and register the device with the OS. */
export async function enableNativePush(): Promise<NativePushPermission> {
  try {
    const { PushNotifications } = await import("@capacitor/push-notifications");
    const requested = await PushNotifications.requestPermissions();
    if (requested.receive === "granted") {
      await PushNotifications.register();
      return "granted";
    }
    return requested.receive === "denied" ? "denied" : "prompt";
  } catch (err) {
    console.warn("KID-2640 native push enable failed:", err);
    return "unsupported";
  }
}
