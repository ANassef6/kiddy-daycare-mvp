// KID-2617: per-request memoization for Workers CPU trimming.
//
// A single App Router render calls the same hot lookups several times (root
// layout metadata, root layout body, authenticated layout, page, i18n helpers,
// tenant resolver). On the Cloudflare Workers Free plan every duplicated query
// and cookie-HMAC verification adds CPU to a request that can already run
// close to the 10 ms ceiling. This store is scoped to one Worker invocation via
// AsyncLocalStorage and shared across the Worker entry and the OpenNext bundle
// through a registered global symbol (same pattern as lib/db-request.ts).
//
// Outside a Worker request (tests, Node scripts, Vercel) there is no active
// store, so every helper degrades to a direct call with no caching.
import { AsyncLocalStorage } from "node:async_hooks";

export type RequestMemoStore = { values: Map<string, unknown> };

const STORE_KEY = Symbol.for("kiddy.requestMemoStore");

type GlobalWithMemo = typeof globalThis & {
  [STORE_KEY]?: AsyncLocalStorage<RequestMemoStore>;
};

const globalStore = globalThis as GlobalWithMemo;

export const requestMemoStore: AsyncLocalStorage<RequestMemoStore> =
  globalStore[STORE_KEY] ?? new AsyncLocalStorage<RequestMemoStore>();

globalStore[STORE_KEY] = requestMemoStore;

/** Runs `run` with a fresh per-request memo map. */
export function runWithRequestMemo<T>(run: () => T): T {
  return requestMemoStore.run({ values: new Map<string, unknown>() }, run);
}

/** True when a Worker invocation wrapped the current call in a memo scope. */
export function requestMemoActive(): boolean {
  return requestMemoStore.getStore() !== undefined;
}

/** Synchronous read-through memo. The loader runs once per request per key. */
export function memoValue<T>(key: string, load: () => T): T {
  const store = requestMemoStore.getStore();
  if (!store) return load();
  if (store.values.has(key)) return store.values.get(key) as T;
  const value = load();
  store.values.set(key, value);
  return value;
}

/** Async read-through memo. Concurrent callers for the same key share one
 *  promise; a rejected load is evicted so a later read can retry. */
export async function memo<T>(key: string, load: () => Promise<T>): Promise<T> {
  const store = requestMemoStore.getStore();
  if (!store) return load();
  if (store.values.has(key)) return (await store.values.get(key)) as T;
  const pending = Promise.resolve().then(load);
  store.values.set(key, pending);
  try {
    return await pending;
  } catch (error) {
    if (store.values.get(key) === pending) store.values.delete(key);
    throw error;
  }
}

/** Drops every memo entry (or entries with the given key prefix). Called after
 *  any database write so a read-after-write in the same request stays fresh. */
export function invalidateRequestMemo(prefix?: string): void {
  const values = requestMemoStore.getStore()?.values;
  if (!values) return;
  if (!prefix) {
    values.clear();
    return;
  }
  for (const key of [...values.keys()]) {
    if (key.startsWith(prefix)) values.delete(key);
  }
}
