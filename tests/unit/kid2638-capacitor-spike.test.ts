import { describe, expect, it } from "vitest";
import { resolveCapacitorDeepLink } from "@/lib/capacitor-deep-link";

describe("KID-2638: Capacitor deep-link resolution", () => {
  const origin = "https://sunshine.kiddyapp.net";

  it("accepts same-origin App Links and preserves path, query and hash", () => {
    expect(resolveCapacitorDeepLink(`${origin}/child/newsfeed#post-abc`, origin)).toBe(
      `${origin}/child/newsfeed#post-abc`,
    );
    expect(resolveCapacitorDeepLink(`${origin}/child/messages?thread=t1`, origin)).toBe(
      `${origin}/child/messages?thread=t1`,
    );
    expect(resolveCapacitorDeepLink(`${origin}/`, origin)).toBe(`${origin}/`);
  });

  it("rejects foreign origins, malformed URLs and empty input", () => {
    expect(resolveCapacitorDeepLink("https://evil.example/phish", origin)).toBeNull();
    expect(resolveCapacitorDeepLink("http://sunshine.kiddyapp.net/child", origin)).toBeNull();
    expect(resolveCapacitorDeepLink("javascript:alert(1)", origin)).toBeNull();
    expect(resolveCapacitorDeepLink("not a url", origin)).toBeNull();
    expect(resolveCapacitorDeepLink("", origin)).toBeNull();
    expect(resolveCapacitorDeepLink(null, origin)).toBeNull();
    expect(resolveCapacitorDeepLink(undefined, origin)).toBeNull();
  });
});
