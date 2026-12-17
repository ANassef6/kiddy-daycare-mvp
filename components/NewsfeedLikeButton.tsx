"use client";

import { useEffect, useState } from "react";
import { toggleLikeAction } from "@/lib/actions";
import { tr, type Dict } from "@/lib/i18n";
import {
  emitNewsfeedLike,
  sortNewsfeedLikers,
  type NewsfeedLiker,
} from "@/lib/newsfeed-live";

type InlineLikeResult =
  | {
      ok: true;
      postId: string;
      liked: boolean;
      like_count: number;
      likers: NewsfeedLiker[];
    }
  | { ok: false; error: string };

export default function NewsfeedLikeButton({
  postId,
  initialLiked,
  initialLikers,
  currentUser,
  dict,
}: {
  postId: string;
  initialLiked: boolean;
  initialLikers: NewsfeedLiker[];
  currentUser: NewsfeedLiker;
  dict: Dict;
}) {
  const [liked, setLiked] = useState(initialLiked);
  const [likers, setLikers] = useState(initialLikers);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    setLiked(initialLiked);
    setLikers(initialLikers);
  }, [initialLiked, initialLikers]);

  const t = (key: string) => tr(dict, key);

  return (
    <form
      action={async (fd) => {
        if (pending) return;
        setError(null);
        const prevLiked = liked;
        const prevLikers = likers;
        const nextLiked = !prevLiked;
        const nextLikers = sortNewsfeedLikers(
          nextLiked
            ? [...prevLikers.filter((l) => l.id !== currentUser.id), currentUser]
            : prevLikers.filter((l) => l.id !== currentUser.id)
        );
        setPending(true);
        setLiked(nextLiked);
        setLikers(nextLikers);
        emitNewsfeedLike({
          postId,
          liked: nextLiked,
          likeCount: nextLikers.length,
          likers: nextLikers,
        });
        try {
          fd.set("inline", "1");
          const res = (await toggleLikeAction(fd)) as InlineLikeResult | undefined;
          if (res && "ok" in res && res.ok) {
            setLiked(res.liked);
            setLikers(res.likers);
            emitNewsfeedLike({
              postId,
              liked: res.liked,
              likeCount: res.like_count,
              likers: res.likers,
            });
            return;
          }
          setLiked(prevLiked);
          setLikers(prevLikers);
          emitNewsfeedLike({
            postId,
            liked: prevLiked,
            likeCount: prevLikers.length,
            likers: prevLikers,
          });
          setError(t("newsfeed.likeErrorForbidden"));
        } catch (err) {
          console.error("Newsfeed like failed:", err);
          setLiked(prevLiked);
          setLikers(prevLikers);
          emitNewsfeedLike({
            postId,
            liked: prevLiked,
            likeCount: prevLikers.length,
            likers: prevLikers,
          });
          setError(t("newsfeed.likeErrorForbidden"));
        } finally {
          setPending(false);
        }
      }}
    >
      <input type="hidden" name="postId" value={postId} />
      <button
        type="submit"
        className={liked ? "badge badge-green" : "badge badge-gray"}
        style={{ cursor: "pointer", border: "none", fontSize: 14 }}
        title={liked ? t("child.unlike") : t("child.like")}
        aria-label={liked ? t("child.unlike") : t("child.like")}
        aria-pressed={liked}
        disabled={pending}
      >
        {liked ? "♥" : "♡"}
      </button>
      {error && (
        <span
          role="alert"
          className="small"
          style={{ color: "#dc2626", fontWeight: 600, marginInlineStart: 6 }}
        >
          {error}
        </span>
      )}
    </form>
  );
}
