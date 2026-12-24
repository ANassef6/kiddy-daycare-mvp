import Link from "next/link";
import { requireSession } from "@/lib/require";
import {
  listMedia,
  listEvents,
  listNewsfeed,
  listChildren,
  listRooms,
  staffRooms,
  eventAudienceRoomIds,
  eventEditableBy,
  canTargetWholeCenter,
} from "@/lib/store";
import { createEventAction, updateEventAction } from "@/lib/actions";
import { firstInstituteId, cap } from "@/lib/helpers";
import { i18nForAccount } from "@/lib/i18n-session";
import { fmtDateTimeFor, tr } from "@/lib/i18n";
import RecipientsPicker from "@/components/RecipientsPicker";
import { queryGet } from "@/lib/db";
import { recordToolUsage } from "@/lib/tool-usage";
import ExpandableText from "@/components/ExpandableText";

export const dynamic = "force-dynamic";

export default async function PortalActivitiesPage({
  searchParams,
}: {
  searchParams?: Promise<{ edit?: string; error?: string }>;
} = {}) {
  const session = await requireSession();
  const { dict, locale, timeZone } = await i18nForAccount(session.accountId);
  const t = (key: string, vars?: Record<string, string | number>) => tr(dict, key, vars);
  const instituteId = await firstInstituteId();
  if (!instituteId) return <p className="muted">{t("learning.noInstitute")}</p>;
  await recordToolUsage({ instituteId: String(instituteId ?? "") || null, accountId: session.accountId, toolKey: "learning", source: "portal", metadata: { view: "activities" } });

  // KID-103: activity newsfeed, child picker, and room choices respect classroom scoping.
  // KID-2619: the edit form looks up any visible event, while the list stays upcoming-only.
  const params = (await searchParams) ?? {};
  const [media, allEvents, newsfeed, children, rooms, allowedRoomIds] = await Promise.all([
    listMedia(instituteId),
    listEvents(instituteId, false, { viewerAccountId: session.accountId, viewerRole: session.role }),
    listNewsfeed(instituteId, session.accountId),
    listChildren(instituteId, { accountId: session.accountId }),
    listRooms(instituteId),
    eventAudienceRoomIds(instituteId, session.accountId, session.role),
  ]);
  const today = new Date().toISOString().slice(0, 10);
  const events = (allEvents as any[]).filter((e: any) => String(e.event_date ?? "") >= today);
  const canManageAll = canTargetWholeCenter(session.role);
  const canEdit = (e: any) =>
    eventEditableBy(session.role, allowedRoomIds, e.classroom_id ? String(e.classroom_id) : null, {
      eventCreatedByAccountId: e.created_by_account_id ? String(e.created_by_account_id) : null,
      viewerAccountId: session.accountId,
    });
  const editing = params.edit
    ? ((allEvents as any[]).find((e: any) => String(e.id) === String(params.edit) && canEdit(e)) as any)
    : undefined;
  const editRooms = canManageAll
    ? (rooms as any[])
    : (rooms as any[]).filter((r: any) => (allowedRoomIds ?? []).includes(String(r.id)));

  // KID-104 #11: staff activity recipients are limited to their assigned classrooms.
  let assignedRoomIds: string[] = [];
  if (session.role === "staff") {
    const me = await queryGet("SELECT staff_id FROM account WHERE id = ?", session.accountId);
    if (me?.staff_id) {
      const roomsForStaff = await staffRooms(String(me.staff_id));
      assignedRoomIds = roomsForStaff.map((r) => String(r.id));
    }
  }

  const recentMedia = (media as any[]).slice(0, 10);
  const recentPosts = (newsfeed as any[]).slice(0, 5);

  return (
    <div>
      <h1 className="title">{t("activities.title")}</h1>
      <p className="subtitle">
        {t("activities.subtitle")}
        <Link href="/portal/events" className="small" style={{ fontWeight: 600, marginLeft: 4 }}>
          {t("activities.eventsAndVideo")}
        </Link>
        {t("activities.subtitleTail")}
      </p>

      {params.error === "eventClass" && (
        <div role="alert" className="card mb-4" style={{ borderInlineStart: "4px solid #b91c1c" }}>
          <p className="small" style={{ margin: 0 }}>{t("events.errorClassPick")}</p>
        </div>
      )}

      {editing && (
        <div className="card mb-4" id="edit-activity">
          <h3 className="subtitle">{t("events.editTitle")}</h3>
          <form action={updateEventAction}>
            <input type="hidden" name="eventId" value={editing.id} />
            <input type="hidden" name="returnTo" value="/portal/learning/activities" />
            <div className="row">
              <div className="col field"><label className="label">{t("events.titleLabel")}</label><input className="input" name="title" defaultValue={editing.title} required /></div>
              <div className="col field"><label className="label">{t("events.dateLabel")}</label><input className="input" type="date" name="eventDate" defaultValue={editing.event_date} required /></div>
              <div className="col field"><label className="label">{t("events.startLabel")}</label><input className="input" type="time" name="startTime" defaultValue={String(editing.start_time ?? "").slice(0, 5)} /></div>
              <div className="col field"><label className="label">{t("events.endLabel")}</label><input className="input" type="time" name="endTime" defaultValue={String(editing.end_time ?? "").slice(0, 5)} /></div>
            </div>
            <div className="row">
              <div className="col field"><label className="label">{t("events.locationLabel")}</label><input className="input" name="location" defaultValue={editing.location ?? ""} placeholder={t("events.locationPlaceholder")} /></div>
              <div className="col field">
                <label className="label">{t("events.classLabel")}</label>
                <select className="select" name="classroomId" defaultValue={editing.classroom_id ?? ""} required={!canManageAll}>
                  {canManageAll && <option value="">{t("events.allClasses")}</option>}
                  {editing.classroom_id &&
                    !editRooms.some((r: any) => String(r.id) === String(editing.classroom_id)) && (
                      <option value={editing.classroom_id}>{editing.classroom_name ?? editing.classroom_id}</option>
                    )}
                  {editRooms.map((r: any) => <option key={r.id} value={r.id}>{r.name}</option>)}
                </select>
              </div>
            </div>
            <div className="field"><label className="label">{t("events.descriptionLabel")}</label><textarea className="textarea" name="description" defaultValue={editing.description ?? ""} /></div>
            <div className="row">
              <button className="btn btn-primary" type="submit">{t("events.saveChanges")}</button>
              <Link className="btn btn-ghost" href="/portal/learning/activities">{t("events.cancel")}</Link>
            </div>
          </form>
        </div>
      )}

      {!editing && (
      <form className="card mb-4" action={createEventAction}>
        <h3 className="subtitle">{t("activities.newActivity")}</h3>
        <input type="hidden" name="returnTo" value="/portal/learning/activities" />
        <div className="row">
          <div className="col field"><label className="label">{t("activities.titleLabel")}</label><input className="input" name="title" required placeholder={t("activities.titlePlaceholder")} /></div>
          <div className="col field"><label className="label">{t("activities.dateLabel")}</label><input className="input" name="eventDate" type="date" required /></div>
        </div>
        <div className="row">
          <div className="col field"><label className="label">{t("activities.start")}</label><input className="input" name="startTime" type="time" /></div>
          <div className="col field"><label className="label">{t("activities.end")}</label><input className="input" name="endTime" type="time" /></div>
          <div className="col field"><label className="label">{t("common.location")}</label><input className="input" name="location" placeholder={t("activities.locationPlaceholder")} /></div>
        </div>
        <div className="field"><label className="label">{t("activities.description")}</label><textarea className="textarea" name="description" placeholder={t("activities.whatWillChildrenDo")} /></div>
        <div className="field" style={{ maxWidth: 480 }}>
          <label className="label">{t("activities.recipients")}</label>
          <RecipientsPicker
            dict={dict}
            childOptions={children.map((c: any) => ({ id: String(c.id), first_name: String(c.first_name), last_name: String(c.last_name), room_id: c.room_id ? String(c.room_id) : null, room_name: c.room_name ? String(c.room_name) : null }))}
            rooms={rooms.map((r) => ({ id: String(r.id), name: String(r.name) }))}
            role={session.role}
            assignedRoomIds={assignedRoomIds}
          />
        </div>
        <button className="btn btn-primary" type="submit">{t("activities.createActivity")}</button>
      </form>
      )}

      {recentMedia.length > 0 && (
        <div className="card mb-4">
          <h3 className="subtitle">{t("activities.recentMedia")}</h3>
          <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
            {recentMedia.map((m: any) => (
              <div key={m.id} style={{ width: 120 }}>
                <Link href={m.url} target="_blank" rel="noreferrer">
                  {m.kind === "video" ? (
                    <div style={{ width: 120, height: 80, borderRadius: 8, background: "#e2e8f0", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11, color: "#64748b" }}>▶ {t("activities.video")}</div>
                  ) : (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={m.url} alt={m.caption ?? ""} width={120} height={80} style={{ objectFit: "cover", borderRadius: 8 }} />
                  )}
                </Link>
                {m.caption && <div className="muted small mt-1" style={{ fontSize: 11 }}>{m.caption}</div>}
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="card mb-4">
        <h3 className="subtitle">{t("activities.upcomingEvents")}</h3>
        {events.length === 0 && <p className="muted small">{t("activities.noUpcomingEvents")}</p>}
        {(events as any[]).slice(0, 3).map((e: any) => (
          <div className="list-item" key={e.id}>
            <div className="small">
              <span className="badge">{cap(e.event_date)}</span> {e.title}
              {e.location ? <span className="muted"> · {e.location}</span> : null}
              {e.description ? <ExpandableText className="muted mt-1" text={e.description} seeMore={t("common.seeMore")} seeLess={t("common.seeLess")} /> : null}
              {canEdit(e) && (
                <Link
                  href={`/portal/learning/activities?edit=${e.id}#edit-activity`}
                  className="small"
                  style={{ fontWeight: 600, marginInlineStart: 8 }}
                >
                  {t("events.edit")}
                </Link>
              )}
            </div>
          </div>
        ))}
      </div>

      <div className="card">
        <h3 className="subtitle">{t("activities.recentNewsfeed")}</h3>
        {recentPosts.length === 0 && <p className="muted small">{t("activities.noPostsYet")}</p>}
        {recentPosts.map((p: any) => (
          <div className="list-item" key={p.id}>
            <div className="small">
              <strong>{p.author_name ?? t("activities.admin")}</strong> · {fmtDateTimeFor(locale, p.created_at, timeZone)}
              <ExpandableText className="muted mt-1" text={p.body ?? ""} seeMore={t("common.seeMore")} seeLess={t("common.seeLess")} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}