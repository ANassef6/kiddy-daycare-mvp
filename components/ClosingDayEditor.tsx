"use client";

import { useState, useTransition } from "react";
import { saveClosingDayAction } from "@/lib/actions";
import type { Row } from "@/lib/db";

// KID-2568: the create/edit form for the Closings page. Scope "daycare"
// disables the classroom pick; a single day posts start == end (the server
// fills an empty end date). Editing is driven by the page's ?edit=<id>
// param; saving redirects back with ?saved=1.
export function ClosingDayEditor({
  rooms,
  editing,
  t,
}: {
  rooms: { id: string; name: string }[];
  editing: Row | null;
  t: {
    scope: string;
    scopeDaycare: string;
    scopeClassroom: string;
    room: string;
    roomAny: string;
    startDate: string;
    endDate: string;
    dateHint: string;
    titleLabel: string;
    noteLabel: string;
    create: string;
    update: string;
  };
}) {
  const [pending, start] = useTransition();
  const [scope, setScope] = useState(editing?.scope === "classroom" ? "classroom" : "daycare");
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);

  return (
    <form
      className="card mb-4"
      action={(fd) =>
        start(async () => {
          setMessage(null);
          const res = await saveClosingDayAction(fd);
          if (res && "error" in res && res.error) setMessage({ text: res.error, error: true });
        })
      }
    >
      {editing?.id ? <input type="hidden" name="id" value={String(editing.id)} /> : null}
      <div className="row">
        <div className="col field">
          <label className="label" htmlFor="closing-scope">{t.scope}</label>
          <select
            id="closing-scope"
            className="select"
            name="scope"
            value={scope}
            onChange={(e) => setScope(e.target.value === "classroom" ? "classroom" : "daycare")}
          >
            <option value="daycare">{t.scopeDaycare}</option>
            <option value="classroom">{t.scopeClassroom}</option>
          </select>
        </div>
        <div className="col field">
          <label className="label" htmlFor="closing-room">{t.room}</label>
          <select
            id="closing-room"
            className="select"
            name="roomId"
            defaultValue={String(editing?.room_id ?? "")}
            disabled={scope !== "classroom"}
            required={scope === "classroom"}
          >
            <option value="">{t.roomAny}</option>
            {rooms.map((r) => (
              <option key={r.id} value={r.id}>{r.name}</option>
            ))}
          </select>
        </div>
      </div>
      <div className="row">
        <div className="col field">
          <label className="label" htmlFor="closing-start">{t.startDate}</label>
          <input
            id="closing-start"
            className="input"
            type="date"
            name="startDate"
            defaultValue={String(editing?.start_date ?? "")}
            required
          />
        </div>
        <div className="col field">
          <label className="label" htmlFor="closing-end">{t.endDate}</label>
          <input
            id="closing-end"
            className="input"
            type="date"
            name="endDate"
            defaultValue={String(editing?.end_date ?? editing?.start_date ?? "")}
          />
        </div>
      </div>
      <p className="small muted" style={{ marginTop: 0 }}>{t.dateHint}</p>
      <div className="row">
        <div className="col field">
          <label className="label" htmlFor="closing-title">{t.titleLabel}</label>
          <input id="closing-title" className="input" name="title" defaultValue={String(editing?.title ?? "")} />
        </div>
        <div className="col field">
          <label className="label" htmlFor="closing-note">{t.noteLabel}</label>
          <input id="closing-note" className="input" name="note" defaultValue={String(editing?.note ?? "")} />
        </div>
      </div>
      {message && (
        <p className="small" style={{ color: "#dc2626", fontWeight: 600 }}>
          {message.text}
        </p>
      )}
      <button className="btn btn-primary" type="submit" disabled={pending}>
        {pending ? "…" : editing?.id ? t.update : t.create}
      </button>
    </form>
  );
}
