"use client";

// KID-2589: in-place check-in/out update channel. The action no longer
// navigates when it is called from a client control, so the affected
// controls on the same page are updated by a small client event instead of
// a whole-route refresh.
export type CheckInLiveEvent = {
  childId: string;
  type: "in" | "out";
  recordedAt: string;
  wasUpdate?: boolean;
  override?: boolean;
  overrideBy?: string | null;
  /** KID-2590 fix: bus auto check-in/out side effect vs a manual control. */
  source?: "bus" | "manual";
};

type Listener = (event: CheckInLiveEvent) => void;

const listeners = new Set<Listener>();

export function emitCheckInLive(event: CheckInLiveEvent): void {
  for (const listener of Array.from(listeners)) listener(event);
}

export function subscribeCheckInLive(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
