"use client";

import { useEffect, useState } from "react";
import { commentAction } from "@/lib/actions";
import { tr, type Dict } from "@/lib/i18n";
import NewsfeedLikers from "@/components/NewsfeedLikers";
import {
  subscribeNewsfeedLike,
  type NewsfeedLiker,
} from "@/lib/newsfeed-live";

type CommentView = {
  id: string;
  full_name: string;
  body: string;
  created_at?: string;
};

type InlineCommentResult =
  | { ok: true; postId: string; comment: CommentView }
  | { ok: false; error: string };

// KID-2590: the likers count/list follows inline like events without a
// route refresh; the child profile feed reuses this component directly.
export function NewsfeedLikersLive({
  postId,
  initialLikers,
  dict,
}: {
  postId: string;
  initialLikers: NewsfeedLiker[];
  dict: Dict;
}) {
  const [likers, setLikers] = useState(initialLikers);
  useEffect(() => setLikers(initialLikers), [initialLikers]);
  useEffect(
    () =>
      subscribeNewsfeedLike((event) => {
        if (event.postId === postId) setLikers(event.likers);
      }),
    [postId]
  );
  return <NewsfeedLikers likers={likers} count={likers.length} dict={dict} />;
}

export default function NewsfeedEngagement({
  postId,
  initialLikers,
  initialCommentCount,
  initialComments,
  allowComments,
  placeholder,
  submitLabel,
  dict,
}: {
  postId: string;
  initialLikers: NewsfeedLiker[];
  initialCommentCount: number;
  initialComments: CommentView[];
  allowComments: boolean;
  placeholder: string;
  submitLabel: string;
  dict: Dict;
}) {
  const [comments, setComments] = useState(initialComments);
  const [commentCount, setCommentCount] = useState(initialCommentCount);
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  // KID-2590 fix: comments render beneath every post, with a collapse toggle.
  const [commentsOpen, setCommentsOpen] = useState(true);

  useEffect(() => {
    setComments(initialComments);
    setCommentCount(initialCommentCount);
  }, [initialComments, initialCommentCount]);

  const t = (key: string) => tr(dict, key);

  return (
    <>
      <div
        className="small muted mt-2"
        style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}
      >
        <NewsfeedLikersLive postId={postId} initialLikers={initialLikers} dict={dict} />
        {allowComments && (
          <>
            <span>· {tr(dict, "newsfeed.commentsCount", { count: commentCount })}</span>
            <button
              type="button"
              className="btn btn-ghost small"
              aria-expanded={commentsOpen}
              aria-controls={`comments-${postId}`}
              onClick={() => setCommentsOpen((open) => !open)}
              style={{ padding: "2px 8px" }}
            >
              {commentsOpen ? t("newsfeed.hideComments") : t("newsfeed.showComments")}
            </button>
          </>
        )}
      </div>
      {allowComments ? (
        commentsOpen && (
        <div id={`comments-${postId}`}>
          {comments.map((c) => (
            <div className="small mt-1" key={c.id}>
              <strong>{c.full_name}:</strong> {c.body}
            </div>
          ))}
          <form
            action={async (fd) => {
              if (pending) return;
              setError(null);
              setPending(true);
              try {
                fd.set("inline", "1");
                const res = (await commentAction(fd)) as InlineCommentResult | undefined;
                if (res && "ok" in res && res.ok) {
                  setComments((prev) => [...prev, res.comment]);
                  setCommentCount((count) => count + 1);
                  setBody("");
                  return;
                }
                const code = res && "error" in res ? res.error : "forbidden";
                setError(
                  t(code === "closed" ? "newsfeed.commentsDisabled" : "newsfeed.commentErrorForbidden")
                );
              } catch (err) {
                console.error("Newsfeed comment failed:", err);
                setError(t("newsfeed.commentErrorForbidden"));
              } finally {
                setPending(false);
              }
            }}
            className="row mt-3"
          >
            <input type="hidden" name="postId" value={postId} />
            <input
              className="input"
              name="body"
              placeholder={placeholder}
              required
              value={body}
              onChange={(event) => setBody(event.target.value)}
              style={{ flex: 1 }}
            />
            <button className="btn btn-ghost" type="submit" disabled={pending}>
              {pending ? tr(dict, "common.saving") : submitLabel}
            </button>
          </form>
          {error && (
            <p
              role="alert"
              className="small"
              style={{ color: "#dc2626", fontWeight: 600, marginTop: 8 }}
            >
              {error}
            </p>
          )}
        </div>
        )
      ) : (
        <p className="small muted mt-2">{t("newsfeed.commentsDisabled")}</p>
      )}
    </>
  );
}
