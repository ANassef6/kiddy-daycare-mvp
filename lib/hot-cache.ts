// KID-2617: tiny per-isolate TTL cache for read-heavy, low-churn lookups
// (tenant subdomain mapping, institute branding/schedule row, first-institute
// fallback). It sits in front of Postgres only for rows that change through
// explicit write paths which invalidate the cache, and is disabled in tests so
// each suite keeps its isolated fixture.
//
// Entries are keyed by full ids/slugs, so one tenant can never read another's
// cached row. TTL is intentionally short (30 s) as a backstop for writes from
// another isolate.
const cache = new Map<string, { value: unknown; expiresAt: number }>();
const inFlight = new Map<string, Promise<unknown>>();

export const HOT_CACHE_TTL_MS = 30_000;

function enabled(): boolean {
  if (process.env.KIDDY_HOT_CACHE === "0") return false;
  if (process.env.KIDDY_HOT_CACHE === "1") return true;
  // Unit tests share one process and reset their tables between suites.
  return process.env.NODE_ENV !== "test";
}

export type HotHit<T> = { hit: true; value: T } | { hit: false };

export function hotCachePeek<T>(key: string, now = Date.now()): HotHit<T> {
  if (!enabled()) return { hit: false };
  const entry = cache.get(key);
  if (!entry) return { hit: false };
  if (entry.expiresAt <= now) {
    cache.delete(key);
    return { hit: false };
  }
  return { hit: true, value: entry.value as T };
}

export function hotCacheSet<T>(key: string, value: T, ttlMs = HOT_CACHE_TTL_MS, now = Date.now()): void {
  if (!enabled()) return;
  cache.set(key, { value, expiresAt: now + ttlMs });
  if (cache.size > 500) {
    // Bound isolate memory: drop the oldest inserted entry.
    const first = cache.keys().next().value;
    if (first !== undefined) cache.delete(first);
  }
}

/** Read-through TTL cache with single-flight per key inside the isolate. */
export async function hotMemo<T>(
  key: string,
  load: () => Promise<T>,
  ttlMs = HOT_CACHE_TTL_MS
): Promise<T> {
  if (!enabled()) return load();
  const hit = hotCachePeek<T>(key);
  if (hit.hit) return hit.value;
  const pending = inFlight.get(key) as Promise<T> | undefined;
  if (pending) return pending;
  const task = load()
    .then((value) => {
      hotCacheSet(key, value, ttlMs);
      return value;
    })
    .finally(() => {
      if (inFlight.get(key) === task) inFlight.delete(key);
    });
  inFlight.set(key, task);
  return task;
}

/** Evicts every cached entry whose key starts with `prefix` (or all entries
 *  with no prefix). Called from the write paths that own those rows. */
export function invalidateHotCache(prefix?: string): void {
  if (!prefix) {
    cache.clear();
    inFlight.clear();
    return;
  }
  for (const key of [...cache.keys()]) {
    if (key.startsWith(prefix)) cache.delete(key);
  }
  for (const key of [...inFlight.keys()]) {
    if (key.startsWith(prefix)) inFlight.delete(key);
  }
}
