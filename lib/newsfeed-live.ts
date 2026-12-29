"use client";

// KID-2590: in-place newsfeed like updates. The like button emits the
// optimistic state immediately and the likers list on the same page follows
// the event, so neither the heart nor the count needs a route refresh.
export type NewsfeedLiker = { id: string; full_name: string; role: string };

export type NewsfeedLikeEvent = {
  postId: string;
  liked: boolean;
  likeCount: number;
  likers: NewsfeedLiker[];
};

type Listener = (event: NewsfeedLikeEvent) => void;

const listeners = new Set<Listener>();

export function sortNewsfeedLikers(likers: NewsfeedLiker[]): NewsfeedLiker[] {
  return [...likers].sort((a, b) => {
    const an = a.full_name.toLowerCase();
    const bn = b.full_name.toLowerCase();
    if (an < bn) return -1;
    if (an > bn) return 1;
    if (a.id < b.id) return -1;
    if (a.id > b.id) return 1;
    return 0;
  });
}

export function emitNewsfeedLike(event: NewsfeedLikeEvent): void {
  for (const listener of Array.from(listeners)) listener(event);
}

export function subscribeNewsfeedLike(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
