"use client";

import { useState, useTransition } from "react";
import { deleteCheckInRecordAction } from "@/lib/actions";
import { tr, type Dict } from "@/lib/i18n";

export type AttendanceHistoryRowView = {
  id: string;
  type: "in" | "out";
  timeLabel: string;
  sourceLabel: string;
  sourceBus: boolean;
  edited: boolean;
  byName: string;
  canDelete: boolean;
};

// KID-2590 fix: deleting an attendance record removes its row in place
// instead of redirecting to the same daily tab.
export default function AttendanceHistoryList({
  childId,
  reportDate,
  rows: initialRows,
  dict,
  emptyLabel,
}: {
  childId: string;
  reportDate: string;
  rows: AttendanceHistoryRowView[];
  dict: Dict;
  emptyLabel: string;
}) {
  const [rows, setRows] = useState(initialRows);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const remove = (id: string) => {
    if (pending) return;
    setError(null);
    start(async () => {
      const fd = new FormData();
      fd.set("childId", childId);
      fd.set("attendanceId", id);
      fd.set("day", reportDate);
      fd.set("inline", "1");
      try {
        const res = (await deleteCheckInRecordAction(fd)) as
          | { ok: true; deletedId: string }
          | { ok: false; error: string }
          | undefined;
        if (res && res.ok === true) {
          setRows((prev) => prev.filter((row) => row.id !== id));
          return;
        }
        const code = res && "error" in res ? res.error : "invalid";
        setError(
          code === "forbidden"
            ? tr(dict, "attendance.deleteForbiddenError")
            : code === "dependent"
              ? tr(dict, "attendance.deleteDependentError")
              : tr(dict, "common.saveFailed")
        );
      } catch (err) {
        console.error("Inline attendance delete failed:", err);
        setError(tr(dict, "common.saveFailed"));
      }
    });
  };

  if (rows.length === 0) {
    return (
      <>
        {error && (
          <p role="alert" className="small" style={{ color: "#dc2626", fontWeight: 600 }}>
            {error}
          </p>
        )}
        <p className="muted small mt-3">{emptyLabel}</p>
      </>
    );
  }

  return (
    <div className="mt-3" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {error && (
        <p role="alert" className="small" style={{ color: "#dc2626", fontWeight: 600 }}>
          {error}
        </p>
      )}
      {rows.map((row) => (
        <div className="list-item small daily-log-item" key={row.id}>
          <span className={`badge ${row.type === "in" ? "badge-green" : "badge-gray"}`}>
            {tr(dict, row.type === "in" ? "attendance.historyIn" : "attendance.historyOut")}
          </span>
          <div>
            <strong>{row.timeLabel}</strong>{" "}
            <span className={`badge ${row.sourceBus ? "badge-green" : "badge-gray"}`}>
              {row.sourceLabel}
            </span>
            {row.edited && (
              <span className="badge" style={{ marginLeft: 6 }}>
                {tr(dict, "attendance.historyEdited")}
              </span>
            )}
          </div>
          <span className="muted">{row.byName}</span>
          {row.canDelete && (
            <form
              style={{ marginLeft: 8 }}
              action={() => {
                if (!window.confirm(tr(dict, "attendance.deleteConfirm"))) return;
                remove(row.id);
              }}
            >
              <button
                className="btn btn-ghost small"
                type="submit"
                disabled={pending}
                aria-label={tr(dict, "attendance.deleteRecord")}
                title={tr(dict, "attendance.deleteRecord")}
                style={{ padding: "4px 6px", lineHeight: 0 }}
              >
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M3 6h18" />
                  <path d="M8 6V4h8v2" />
                  <path d="M19 6l-1 14H6L5 6" />
                  <path d="M10 11v6M14 11v6" />
                </svg>
              </button>
            </form>
          )}
        </div>
      ))}
    </div>
  );
}
