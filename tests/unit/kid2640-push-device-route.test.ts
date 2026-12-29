// KID-2640: POST/DELETE /api/push/device — session-gated native token registry
// endpoint used by the Capacitor shell after @capacitor/push-notifications
// emits the registration token.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionToken } from "@/lib/auth";
import { queryGet } from "@/lib/db";
import { _resetRateLimitForTests } from "@/lib/rate-limit";
import { seedFixture } from "../helpers";

const sessionState: { token: string | null } = { token: null };

vi.mock("next/headers", () => ({
  cookies: () => ({
    get: (name: string) =>
      sessionState.token && name === "kiddy_sess" ? { name, value: sessionState.token } : undefined,
    set: () => undefined,
  }),
  headers: () => new Headers(),
}));

function request(method: string, body: unknown): Request {
  return new Request("http://localhost/api/push/device", {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function signInAccount(): Promise<string> {
  const row = (await queryGet("SELECT id, email, role FROM account WHERE role = 'parent' LIMIT 1"))!;
  sessionState.token = createSessionToken({
    accountId: String(row.id),
    role: String(row.role),
    email: String(row.email),
  } as never);
  return String(row.id);
}

beforeEach(async () => {
  _resetRateLimitForTests();
  sessionState.token = null;
  await seedFixture();
});

describe("KID-2640 /api/push/device", () => {
  it("rejects unauthenticated writes with the standard 401 error shape", async () => {
    const { POST, DELETE } = await import("@/app/api/push/device/route");
    for (const res of [
      await POST(request("POST", { platform: "android", token: "fcm-token-unauth-1" })),
      await DELETE(request("DELETE", { token: "fcm-token-unauth-1" })),
    ]) {
      expect(res.status).toBe(401);
      const body = (await res.json()) as { error?: { code?: string } };
      expect(body.error?.code).toBe("unauthorized");
    }
  });

  it("registers an Android token for the signed-in account and removes it on DELETE", async () => {
    const accountId = await signInAccount();
    const { POST, DELETE } = await import("@/app/api/push/device/route");
    const token = "fcm-token-route-00000001";
    const res = await POST(
      request("POST", {
        platform: "android",
        token,
        deviceId: "install-route-1",
        appVersion: "9.0.0",
      })
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    const row = await queryGet(
      "SELECT * FROM push_device WHERE token = ? AND platform = 'android'",
      token
    );
    expect(String(row?.account_id)).toBe(accountId);
    expect(String(row?.device_id)).toBe("install-route-1");
    expect(String(row?.app_version)).toBe("9.0.0");

    const del = await DELETE(request("DELETE", { token, platform: "android" }));
    expect(del.status).toBe(200);
    expect(
      await queryGet("SELECT * FROM push_device WHERE token = ?", token)
    ).toBeUndefined();
  });

  it("rejects invalid platform or token with 422", async () => {
    await signInAccount();
    const { POST } = await import("@/app/api/push/device/route");
    for (const body of [
      { platform: "web", token: "fcm-token-valid-0001" },
      { platform: "android", token: "short" },
      { platform: "android", token: "has spaces in token" },
    ]) {
      const res = await POST(request("POST", body));
      expect(res.status).toBe(422);
      const json = (await res.json()) as { error?: { code?: string } };
      expect(json.error?.code).toBe("invalid_device");
    }
  });
});
