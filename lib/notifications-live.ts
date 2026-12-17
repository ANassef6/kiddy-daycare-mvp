"use client";

// KID-2590 fix: the unread badge follows inline "mark read" actions without
// a route refresh.
type Listener = (unread: number) => void;

const listeners = new Set<Listener>();

export function emitNotificationsRead(unread: number): void {
  for (const listener of Array.from(listeners)) listener(unread);
}

export function subscribeNotificationsRead(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
