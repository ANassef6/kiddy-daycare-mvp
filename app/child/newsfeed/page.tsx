import { requireFamilyPage } from "@/lib/require";
import { resolveTenantInstituteId } from "@/lib/tenant";
import { familiesForAccount,listNewsfeed } from "@/lib/store";
import { toggleLikeAction, commentAction } from "@/lib/actions";
import { i18nForAccount } from "@/lib/i18n-session";
import { fmtDateTimeFor, tr } from "@/lib/i18n";
import { recordToolUsage } from "@/lib/tool-usage";
import type { Row } from "@/lib/db";
import { signedUrlsForRefs } from "@/lib/storage";
import { attachmentKind, mediaRefName } from "@/lib/media-limits";
import NewsfeedLikers from "@/components/NewsfeedLikers";

export const dynamic = "force-dynamic";

export default async function ParentNewsfeedPage() {
  const session = await requireFamilyPage("/child/newsfeed");
  const { locale, dict, timeZone } = await i18nForAccount(session.accountId);
  const t = (key: string, vars?: Record<string, string | number>) => tr(dict, key, vars);
  const families = await familiesForAccount(session.accountId);
  const usageInstituteId = String((families[0] as Row)?.institute_id ?? "") || null;
  await recordToolUsage({ instituteId: usageInstituteId, accountId: session.accountId, toolKey: "newsfeed", source: "child", metadata: null });
  const childIds = families.map((f) => f.id as string);
  const childName = Object.fromEntries(families.map((f) => [f.id, f.first_name as string]));

  const iid = await resolveTenantInstituteId();
  const allPosts = iid ? await listNewsfeed(iid, session.accountId) : [];

  const posts = childIds.length
    ? allPosts.filter((p: any) => (p.tags || []).some((t: any) => childIds.includes(String(t.id))))
    : [];
  const mediaSrcs = await signedUrlsForRefs(posts.map((p: any) => String(p.media_url ?? "")));

  return (
    <div>
      <h1 className="title">{t("newsfeed.title")}</h1>
      {posts.length === 0 ? (
        <p className="muted">{t("newsfeed.empty")}</p>
      ) : (
        posts.map((post: any) => {
          const forChild = (post.tags || []).find((t: any) => childIds.includes(String(t.id)));
          // KID-2531: a video post is not an image. Classify the stored REF by
          // its extension (same helper as the staff feed) so parents get a
          // real player instead of an empty <img>.
          const mediaKind = post.media_url
            ? attachmentKind(mediaRefName(post.media_url), String(post.media_url))
            : "other";
          const mediaSrc = mediaSrcs.get(String(post.media_url)) ?? "";
          return (
            <div className="card mb-4" key={post.id} id={`post-${post.id}`}>
              <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
                <div className="small muted" dir="auto">
                  {post.author_name} · {fmtDateTimeFor(locale, post.created_at, timeZone)}
                </div>
                <form action={toggleLikeAction}>
                  <input type="hidden" name="postId" value={post.id} />
                  <button
                    type="submit"
                    className={post.liked ? "badge badge-green" : "badge badge-gray"}
                    style={{ cursor: "pointer", border: "none", fontSize: 14 }}
                    title={post.liked ? t("child.unlike") : t("child.like")}
                    aria-label={post.liked ? t("child.unlike") : t("child.like")}
                    aria-pressed={!!post.liked}
                  >
                    {post.liked ? "♥" : "♡"}
                  </button>
                </form>
              </div>
              {forChild && (
                <span className="badge badge-green mt-2" style={{ marginTop: 8 }}>
                  <bdi>{t("newsfeed.forChild", { name: childName[forChild.id] || forChild.first_name })}</bdi>
                </span>
              )}
              <p className="mt-2" dir="auto">{post.body}</p>
              {post.media_url &&
                (mediaKind === "video" ? (
                  <video
                    src={mediaSrc}
                    controls
                    playsInline
                    preload="metadata"
                    style={{ width: "100%", maxHeight: 360, borderRadius: 8, marginTop: 10, background: "#000" }}
                  />
                ) : mediaKind === "image" ? (
                  <img src={mediaSrc} alt="" style={{ width: "100%", maxHeight: 360, objectFit: "cover", borderRadius: 8, marginTop: 10 }} />
                ) : (
                  <a href={mediaSrc} target="_blank" rel="noreferrer" className="small">
                    {mediaRefName(post.media_url)}
                  </a>
                ))}
              <div className="small muted mt-2" style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <NewsfeedLikers likers={post.likers ?? []} count={Number(post.like_count ?? 0)} dict={dict} />
                {Number(post.allow_comments ?? 1) !== 0 && (
                  <span>· {t("newsfeed.commentsCount", { count: Number(post.comment_count ?? 0) })}</span>
                )}
              </div>
              {/* KID-2569: a post with comments off hides existing comments and
                  the composer; the write is also refused server-side. */}
              {Number(post.allow_comments ?? 1) !== 0 ? (
                <>
                  {post.comments?.map((c: any) => (
                    <div className="small mt-1" key={c.id}><strong>{c.full_name}:</strong> {c.body}</div>
                  ))}
                  <form action={commentAction} className="row mt-3">
                    <input type="hidden" name="postId" value={post.id} />
                    <input type="hidden" name="fromParent" value="1" />
                    <input className="input" name="body" placeholder={t("newsfeed.addCommentPlaceholder")} required style={{ flex: 1 }} />
                    <button className="btn btn-ghost" type="submit">{t("newsfeed.comment")}</button>
                  </form>
                </>
              ) : (
                <p className="small muted mt-2">{t("newsfeed.commentsDisabled")}</p>
              )}
            </div>
          );
        })
      )}
    </div>
  );
}