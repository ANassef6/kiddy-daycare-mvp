import { requireFamilyPage } from "@/lib/require";
import { resolveTenantInstituteId } from "@/lib/tenant";
import { familiesForAccount,listNewsfeed } from "@/lib/store";
import { i18nForAccount } from "@/lib/i18n-session";
import { fmtDateTimeFor, tr } from "@/lib/i18n";
import { recordToolUsage } from "@/lib/tool-usage";
import { queryGet, type Row } from "@/lib/db";
import { signedUrlsForRefs } from "@/lib/storage";
import { attachmentKind, mediaRefName } from "@/lib/media-limits";
import NewsfeedLikeButton from "@/components/NewsfeedLikeButton";
import NewsfeedEngagement from "@/components/NewsfeedEngagement";
import ExpandableText from "@/components/ExpandableText";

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
  const [allPosts, viewerRow] = await Promise.all([
    iid ? listNewsfeed(iid, session.accountId) : Promise.resolve([]),
    queryGet("SELECT full_name FROM account WHERE id = ?", session.accountId),
  ]);
  const currentUser = {
    id: String(session.accountId),
    full_name: String(viewerRow?.full_name ?? ""),
    role: String(session.role),
  };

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
                <NewsfeedLikeButton
                  postId={String(post.id)}
                  initialLiked={!!post.liked}
                  initialLikers={post.likers ?? []}
                  currentUser={currentUser}
                  dict={dict}
                />
              </div>
              {forChild && (
                <span className="badge badge-green mt-2" style={{ marginTop: 8 }}>
                  <bdi>{t("newsfeed.forChild", { name: childName[forChild.id] || forChild.first_name })}</bdi>
                </span>
              )}
              <ExpandableText className="mt-2" text={post.body} seeMore={t("common.seeMore")} seeLess={t("common.seeLess")} />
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
              {/* KID-2590/KID-2569: inline like/comment updates and the
                  comments-off composer gate; the server still refuses writes. */}
              <NewsfeedEngagement
                postId={String(post.id)}
                initialLikers={post.likers ?? []}
                initialCommentCount={Number(post.comment_count ?? 0)}
                initialComments={post.comments ?? []}
                allowComments={Number(post.allow_comments ?? 1) !== 0}
                placeholder={t("newsfeed.addCommentPlaceholder")}
                submitLabel={t("newsfeed.comment")}
                dict={dict}
              />
            </div>
          );
        })
      )}
    </div>
  );
}