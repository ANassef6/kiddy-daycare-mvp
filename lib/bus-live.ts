"use client";

// KID-2590 fix: in-place bus transition updates on the attendance roster.
// The bus controls no longer refresh the route; the row's bus cell and the
// related attendance cells follow this event instead.
export type BusLiveEvent = {
  childId: string;
  type: "on" | "off";
  phase: string | null;
  dayCount: number;
  recordedAt: string;
};

type Listener = (event: BusLiveEvent) => void;

const listeners = new Set<Listener>();

export function emitBusLive(event: BusLiveEvent): void {
  for (const listener of Array.from(listeners)) listener(event);
}

export function subscribeBusLive(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
