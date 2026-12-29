// KID-2617: code-level CPU trims for the Workers Free 1102 bursts.
//
// These pin the two safety rails of the caching layer:
//   1. per-request memoization dedupes repeated hot reads inside one Worker
//      invocation, but a write (queryRun/transaction) evicts the memo so a
//      read-after-write in the same request stays fresh;
//   2. the per-isolate hot cache only caches successful loads, expires after
//      its TTL, and is invalidated by the explicit write paths.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  invalidateRequestMemo,
  memo,
  memoValue,
  requestMemoActive,
  runWithRequestMemo,
} from "@/lib/request-memo";
import {
  HOT_CACHE_TTL_MS,
  hotCachePeek,
  hotCacheSet,
  hotMemo,
  invalidateHotCache,
} from "@/lib/hot-cache";
import { getInstitute, updateInstitute } from "@/lib/store";
import { queryGet } from "@/lib/db";
import { seedFixture } from "../helpers";

describe("KID-2617 per-request memo", () => {
  it("dedupes concurrent and serial loads inside one request", async () => {
    const load = vi.fn(async () => {
      await Promise.resolve();
      return 42;
    });
    const values = await runWithRequestMemo(() =>
      Promise.all([memo("key", load), memo("key", load)])
    );
    expect(values).toEqual([42, 42]);
    expect(load).toHaveBeenCalledTimes(1);
    expect(requestMemoActive()).toBe(false);
  });

  it("is a direct call outside a Worker request", async () => {
    expect(requestMemoActive()).toBe(false);
    const load = vi.fn(async () => "fresh");
    expect(await memo("key", load)).toBe("fresh");
    expect(await memo("key", load)).toBe("fresh");
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("evicts a rejected load so a later read can retry", async () => {
    let attempt = 0;
    const load = vi.fn(async () => {
      attempt += 1;
      if (attempt === 1) throw new Error("boom");
      return "ok";
    });
    await runWithRequestMemo(async () => {
      await expect(memo("key", load)).rejects.toThrow("boom");
      expect(await memo("key", load)).toBe("ok");
    });
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("memoizes synchronous values and invalidates by prefix", () => {
    let calls = 0;
    runWithRequestMemo(() => {
      const load = () => {
        calls += 1;
        return calls;
      };
      expect(memoValue("a:1", load)).toBe(1);
      expect(memoValue("a:1", load)).toBe(1);
      expect(memoValue("b:1", load)).toBe(2);
      invalidateRequestMemo("a:");
      expect(memoValue("a:1", load)).toBe(3);
      invalidateRequestMemo();
      expect(memoValue("b:1", load)).toBe(4);
    });
    expect(calls).toBe(4);
  });
});

describe("KID-2617 per-isolate hot cache", () => {
  const original = process.env.KIDDY_HOT_CACHE;
  afterEach(() => {
    invalidateHotCache();
    if (original === undefined) delete process.env.KIDDY_HOT_CACHE;
    else process.env.KIDDY_HOT_CACHE = original;
  });

  it("caches a load within the TTL and evicts by prefix", async () => {
    process.env.KIDDY_HOT_CACHE = "1";
    const load = vi.fn(async () => "value");
    expect(await hotMemo("prefix:a", load)).toBe("value");
    expect(await hotMemo("prefix:a", load)).toBe("value");
    expect(load).toHaveBeenCalledTimes(1);
    invalidateHotCache("prefix:");
    expect(await hotMemo("prefix:a", load)).toBe("value");
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("expires entries at the TTL", () => {
    process.env.KIDDY_HOT_CACHE = "1";
    const now = 1_000;
    hotCacheSet("k", { v: 1 }, HOT_CACHE_TTL_MS, now);
    expect(hotCachePeek<{ v: number }>("k", now + 1)).toEqual({ hit: true, value: { v: 1 } });
    expect(hotCachePeek("k", now + HOT_CACHE_TTL_MS + 1)).toEqual({ hit: false });
  });

  it("is disabled unless explicitly enabled in tests", async () => {
    delete process.env.KIDDY_HOT_CACHE;
    const load = vi.fn(async () => "value");
    await hotMemo("k", load);
    await hotMemo("k", load);
    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe("KID-2617 request memo safety with writes", () => {
  it("a store write evicts memoized reads in the same request", async () => {
    await seedFixture();
    const row = await queryGet("SELECT id, name FROM institute ORDER BY created_at LIMIT 1");
    const id = String(row!.id);
    const newName = "KID-2617 Fresh Name";
    await runWithRequestMemo(async () => {
      const before = await getInstitute(id);
      expect(before?.name).not.toBe(newName);
      await updateInstitute(id, { name: newName });
      const after = await getInstitute(id);
      expect(after?.name).toBe(newName);
    });
    await updateInstitute(id, { name: String(row!.name) });
  });
});
