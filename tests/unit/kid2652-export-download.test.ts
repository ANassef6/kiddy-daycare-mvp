// KID-2652: exports in the Capacitor app. Unit tests for the shared native
// download helper: shell detection is inert off `window.Capacitor`, and the
// Content-Disposition filename parser handles the shapes /api/export emits
// (plain filename, quoted filename, filename* with URL encoding).

import { describe, expect, it, vi } from "vitest";
import { exportFilenameFromDisposition, isNativeShell } from "@/lib/native-download-client";

describe("isNativeShell", () => {
  it("is false when Capacitor is not injected (plain browser / SSR)", () => {
    vi.stubGlobal("window", {} as unknown as Window & typeof globalThis);
    expect(isNativeShell()).toBe(false);
    vi.unstubAllGlobals();
  });

  it("is false when Capacitor reports the web platform", () => {
    vi.stubGlobal("window", {
      Capacitor: { isNativePlatform: () => false },
    } as unknown as Window & typeof globalThis);
    expect(isNativeShell()).toBe(false);
    vi.unstubAllGlobals();
  });

  it("is true inside the native shell", () => {
    vi.stubGlobal("window", {
      Capacitor: { isNativePlatform: () => true },
    } as unknown as Window & typeof globalThis);
    expect(isNativeShell()).toBe(true);
    vi.unstubAllGlobals();
  });
});

describe("exportFilenameFromDisposition", () => {
  it("reads a quoted filename", () => {
    expect(exportFilenameFromDisposition('attachment; filename="billing-export.csv"', "f.csv")).toBe(
      "billing-export.csv"
    );
  });

  it("reads an unquoted filename", () => {
    expect(exportFilenameFromDisposition("attachment; filename=attendance-2026-12-31.csv", "f.csv")).toBe(
      "attendance-2026-12-31.csv"
    );
  });

  it("reads RFC 5987 filename* with URL encoding", () => {
    expect(
      exportFilenameFromDisposition("attachment; filename*=UTF-8''expenses-2026%2D12.xlsx", "f.xlsx")
    ).toBe("expenses-2026-12.xlsx");
  });

  it("falls back when the header is missing or malformed", () => {
    expect(exportFilenameFromDisposition(null, "f.csv")).toBe("f.csv");
    expect(exportFilenameFromDisposition("attachment", "f.csv")).toBe("f.csv");
    expect(exportFilenameFromDisposition("", "f.csv")).toBe("f.csv");
  });
});
