"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { markNotificationReadAction } from "@/lib/actions";
import { tr, type Dict } from "@/lib/i18n";
import { emitNotificationsRead } from "@/lib/notifications-live";

export type NotificationRowView = {
  id: string;
  unread: boolean;
  title: string;
  body: string;
  meta: string;
  href: string | null;
  targetHint?: string;
  fullTime: string;
  timeAgo: string;
};

type InlineReadResult = { ok: true; unread: number };

// KID-2590 fix: the notification center marks one or all rows read in place
// and updates the shared bell count through a client event, with no reload.
export default function NotificationsCenter({
  rows: initialRows,
  dict,
  internalLinks = false,
}: {
  rows: NotificationRowView[];
  dict: Dict;
  internalLinks?: boolean;
}) {
  const [rows, setRows] = useState(initialRows);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const mark = (id: string) => {
    if (pending) return;
    setError(null);
    start(async () => {
      const fd = new FormData();
      fd.set("id", id);
      fd.set("inline", "1");
      try {
        const res = (await markNotificationReadAction(fd)) as InlineReadResult | undefined;
        if (!res || res.ok !== true) {
          setError(tr(dict, "common.saveFailed"));
          return;
        }
        setRows((prev) =>
          prev.map((row) => (id === "all" || row.id === id ? { ...row, unread: false } : row))
        );
        emitNotificationsRead(res.unread);
      } catch (err) {
        console.error("Inline notification read failed:", err);
        setError(tr(dict, "common.saveFailed"));
      }
    });
  };

  const hasUnread = rows.some((row) => row.unread);
  return (
    <>
      {rows.length > 0 && hasUnread && (
        <form
          className="mb-4"
          action={(fd) => {
            fd.set("id", "all");
            mark("all");
          }}
        >
          <button className="btn btn-primary small" type="submit" disabled={pending}>
            {tr(dict, "parent.notificationsMarkAll")}
          </button>
        </form>
      )}
      {error && (
        <p role="alert" className="small" style={{ color: "#dc2626", fontWeight: 600 }}>
          {error}
        </p>
      )}
      <div className="card">
        {rows.length === 0 ? (
          <p className="muted">{tr(dict, "parent.notificationsEmpty")}</p>
        ) : (
          <div>
            {rows.map((row) => (
              <div
                key={row.id}
                className="list-item"
                style={{
                  alignItems: "flex-start",
                  gap: 12,
                  borderLeft: row.unread ? "3px solid var(--brand-primary)" : undefined,
                  paddingLeft: row.unread ? 10 : 13,
                }}
              >
                {/* KID-2609: the whole row body is the tap target, not only
                    the title text — on a phone the body is what users tap. */}
                {row.href ? (
                  (() => {
                    const inner = (
                      <>
                        <div className="row" style={{ justifyContent: "space-between", gap: 8 }}>
                          <span
                            className="small"
                            style={{
                              fontWeight: row.unread ? 700 : 500,
                              color: "var(--brand-primary)",
                            }}
                          >
                            {row.title}
                          </span>
                          <span className="small muted" title={row.fullTime}>
                            {row.timeAgo}
                          </span>
                        </div>
                        {row.body && (
                          <p className="small muted" style={{ margin: "4px 0 0", whiteSpace: "pre-line" }}>
                            {row.body}
                          </p>
                        )}
                        {row.meta && <div className="small muted mt-1">{row.meta}</div>}
                      </>
                    );
                    const linkStyle = {
                      flex: 1,
                      minWidth: 0,
                      display: "block",
                      textDecoration: "none",
                      color: "inherit",
                      cursor: "pointer",
                    } as const;
                    return internalLinks ? (
                      <Link href={row.href} style={linkStyle} title={row.targetHint}>
                        {inner}
                      </Link>
                    ) : (
                      <a href={row.href} style={linkStyle} title={row.targetHint}>
                        {inner}
                      </a>
                    );
                  })()
                ) : (
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="row" style={{ justifyContent: "space-between", gap: 8 }}>
                      <span className="small" style={{ fontWeight: row.unread ? 700 : 500 }}>
                        {row.title}
                      </span>
                      <span className="small muted" title={row.fullTime}>
                        {row.timeAgo}
                      </span>
                    </div>
                    {row.body && (
                      <p className="small muted" style={{ margin: "4px 0 0", whiteSpace: "pre-line" }}>
                        {row.body}
                      </p>
                    )}
                    {row.meta && <div className="small muted mt-1">{row.meta}</div>}
                  </div>
                )}
                {row.unread && (
                  <form style={{ margin: 0 }} action={() => mark(row.id)}>
                    <button
                      className="btn btn-ghost small"
                      type="submit"
                      disabled={pending}
                      aria-label={tr(dict, "parent.notificationsUnreadAria")}
                    >
                      {tr(dict, "parent.notificationsMarkOne")}
                    </button>
                  </form>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
