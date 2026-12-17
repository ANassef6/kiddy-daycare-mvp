"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { setNewsfeedPhotoTagsAction } from "@/lib/actions";
import { tr, type Dict } from "@/lib/i18n";

type ViewerChild = { id: string; first_name: string; last_name: string };
export type ViewerMediaKind = "image" | "video";

// KID-2487: staff media viewer. Opening a post photo or video shows a lightbox
// with a searchable child checklist. Saving links the children to the same
// stored object via the media table; unchecking a child removes only that
// link. The server re-checks the room scope and the post's audience before it
// writes.
export default function NewsfeedMediaViewer({
  postId,
  mediaSrc,
  kind,
  canTag,
  childOptions,
  taggedChildIds,
  dict,
}: {
  postId: string;
  mediaSrc: string;
  kind: ViewerMediaKind;
  canTag: boolean;
  childOptions: ViewerChild[];
  taggedChildIds: string[];
  dict: Dict;
}) {
  const t = (key: string, vars?: Record<string, string | number>) => tr(dict, key, vars);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set(taggedChildIds));
  const dialogRef = useRef<HTMLDivElement>(null);
  const [tagPending, startTag] = useTransition();
  const [tagStatus, setTagStatus] = useState<string | null>(null);
  const [tagError, setTagError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return childOptions;
    return childOptions.filter((child) =>
      `${child.first_name} ${child.last_name}`.toLowerCase().includes(q)
    );
  }, [childOptions, query]);

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const openLabel = kind === "video" ? t("newsfeed.openVideo") : t("newsfeed.openPhoto");
  const viewerLabel = kind === "video" ? t("newsfeed.videoViewer") : t("newsfeed.photoViewer");
  const mediaStyle = {
    maxWidth: "min(92vw, 900px)",
    maxHeight: "70vh",
    objectFit: "contain" as const,
    borderRadius: 8,
  };

  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={openLabel}
        style={{
          display: "block",
          width: "100%",
          padding: 0,
          border: "none",
          background: "none",
          cursor: "zoom-in",
          marginTop: 10,
        }}
      >
        {kind === "video" ? (
          <video
            src={mediaSrc}
            muted
            playsInline
            preload="metadata"
            style={{ width: "100%", maxHeight: 360, objectFit: "cover", borderRadius: 8 }}
          />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={mediaSrc}
            alt=""
            style={{ width: "100%", maxHeight: 360, objectFit: "cover", borderRadius: 8 }}
          />
        )}
      </button>

      {open ? (
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-label={viewerLabel}
          onClick={(event) => {
            if (event.target === event.currentTarget) setOpen(false);
          }}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 1000,
            background: "rgba(0, 0, 0, 0.82)",
            display: "flex",
            flexDirection: "column",
            gap: 10,
            overflowY: "auto",
            padding: 16,
          }}
        >
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label={t("common.close")}
              style={{
                border: "none",
                borderRadius: 999,
                background: "rgba(255,255,255,0.9)",
                color: "#111",
                width: 36,
                height: 36,
                fontSize: 18,
                cursor: "pointer",
              }}
            >
              ✕
            </button>
          </div>
          <div
            style={{
              display: "flex",
              gap: 16,
              flexWrap: "wrap",
              justifyContent: "center",
              alignItems: "flex-start",
            }}
          >
            {kind === "video" ? (
              <video src={mediaSrc} controls playsInline style={mediaStyle} />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={mediaSrc} alt="" style={mediaStyle} />
            )}
            {canTag ? (
              <form
                action={(fd) => {
                  if (tagPending) return;
                  setTagStatus(null);
                  setTagError(null);
                  fd.set("inline", "1");
                  startTag(async () => {
                    try {
                      const res = (await setNewsfeedPhotoTagsAction(fd)) as
                        | { ok: true; taggedChildIds: string[] }
                        | { ok: false; error: string }
                        | undefined;
                      if (res && res.ok === true) {
                        setSelected(new Set(res.taggedChildIds));
                        setTagStatus(t("newsfeed.tagsSaved"));
                        return;
                      }
                      const code = res && "error" in res ? res.error : "audience";
                      setTagError(
                        code === "forbidden"
                          ? t("newsfeed.tagErrorForbidden")
                          : code === "disabled"
                            ? t("newsfeed.tagErrorDisabled")
                            : code === "no_media"
                              ? t("newsfeed.tagErrorNoMedia")
                              : t("newsfeed.tagErrorAudience")
                      );
                    } catch (err) {
                      console.error("Inline photo tag save failed:", err);
                      setTagError(t("common.saveFailed"));
                    }
                  });
                }}
                style={{
                  background: "var(--color-surface, #fff)",
                  color: "var(--color-text, #111)",
                  borderRadius: 10,
                  padding: 12,
                  width: "min(92vw, 320px)",
                  maxHeight: "70vh",
                  overflowY: "auto",
                }}
              >
                <input type="hidden" name="postId" value={postId} />
                <h3 style={{ margin: "0 0 4px", fontSize: 16 }}>{t("newsfeed.tagChildren")}</h3>
                <p className="small muted" style={{ margin: "0 0 8px" }}>
                  {t("newsfeed.tagHint")}
                </p>
                <input
                  className="input"
                  type="search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={t("newsfeed.tagSearch")}
                  style={{ width: "100%", boxSizing: "border-box", marginBottom: 8 }}
                />
                {filtered.length === 0 ? (
                  <p className="small muted" style={{ margin: "4px 0" }}>
                    {t("newsfeed.tagNoMatch")}
                  </p>
                ) : null}
                <div>
                  {filtered.map((child) => (
                    <label
                      key={child.id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        padding: "4px 0",
                        cursor: "pointer",
                        fontSize: 14,
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={selected.has(child.id)}
                        onChange={() => toggle(child.id)}
                        style={{ accentColor: "var(--brand-primary, #3b82f6)" }}
                      />
                      <span>
                        {child.first_name} {child.last_name}
                      </span>
                    </label>
                  ))}
                </div>
                {Array.from(selected).map((childId) => (
                  <input key={childId} type="hidden" name="childIds" value={childId} />
                ))}
                <button
                  className="btn btn-primary"
                  type="submit"
                  disabled={tagPending}
                  style={{ width: "100%", marginTop: 10 }}
                >
                  {tagPending ? tr(dict, "common.saving") : t("newsfeed.saveTags")}
                </button>
                <p className="small muted" style={{ margin: "6px 0 0" }}>
                  {t("newsfeed.tagSelected", { count: selected.size })}
                </p>
                {tagStatus && (
                  <p role="status" className="small" style={{ color: "#047857", fontWeight: 600, margin: "6px 0 0" }}>
                    {tagStatus}
                  </p>
                )}
                {tagError && (
                  <p role="alert" className="small" style={{ color: "#dc2626", fontWeight: 600, margin: "6px 0 0" }}>
                    {tagError}
                  </p>
                )}
              </form>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
