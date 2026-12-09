import Link from "next/link";
import { resolveTenantInstituteId } from "@/lib/tenant";
import { requireSession } from "@/lib/require";
import {attendanceOn, runAutoCheckoutSweep, scopedRoomIds, listRooms, busStatusByChild, busPhaseForCount, busBadgeIsStale, parentCheckInOutAllowed, centerToday, AUTO_CHECKOUT_SOURCE, getInstitute } from "@/lib/store";
import { geofenceFromInstitute } from "@/lib/geofence";
import { demoBusTrackingAllowed } from "@/lib/plan-limits";
import { isAdminRole } from "@/lib/role";
import { AttendanceCheckIn } from "@/components/AttendanceCheckIn";
import { BusStatusButtons } from "@/components/BusStatusButtons";
import { recordToolUsage } from "@/lib/tool-usage";
import { i18nForAccount } from "@/lib/i18n-session";
import { fmtDateFor, fmtTimeFor, tr } from "@/lib/i18n";
import { isIsoDate } from "@/lib/report-dates";

export const dynamic = "force-dynamic";

export default async function PortalAttendancePage(
  props: {
    searchParams: Promise<{ day?: string; sweep?: string; q?: string; room?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const session = await requireSession();
  const { dict, locale, timeZone } = await i18nForAccount(session.accountId);
  const iid = await resolveTenantInstituteId();
  await recordToolUsage({ instituteId: String(iid ?? "") || null, accountId: session.accountId, toolKey: "attendance", source: "portal", metadata: null });
  // KID-2437: the default day is the center's local calendar day.
  const today = iid ? await centerToday(iid) : new Date().toISOString().slice(0, 10);
  // KID-2550: the visible date picker drives the same `?day=` parameter; a
  // malformed value falls back to the center-local today.
  const day = isIsoDate(searchParams.day) ? String(searchParams.day) : today;
  const q = searchParams.q ?? "";
  const roomId = searchParams.room ?? "";

  // KID-2447: children still checked in when working hours end are checked out
  // by the system before attendance renders (staff keep the close +3h grace).
  // KID-494: the same sweep also auto-sets off-bus (close +2h) for children
  // staff left on.
  const sweep = iid ? await runAutoCheckoutSweep(iid) : undefined;

  // Resolve the rooms this account may see.
  const allowedRoomIds = iid ? await scopedRoomIds(iid, session.accountId) : null;
  const allRooms = iid ? await listRooms(iid) : [];
  const visibleRooms =
    allowedRoomIds === null
      ? allRooms
      : allRooms.filter((r) => allowedRoomIds.includes(String(r.id)));

  // Validate the requested room filter is within scope.
  const effectiveRoomId =
    roomId && (allowedRoomIds === null || allowedRoomIds.includes(roomId)) ? roomId : "";

  const rows = iid
    ? await attendanceOn(iid, day, {
        accountId: session.accountId,
        roomId: effectiveRoomId || undefined,
        search: q || undefined,
      })
    : [];

  // KID-494: the current bus status per child, served in one indexed query.
  const busByChild = iid ? await busStatusByChild(iid, day) : {};

  // KID-1329: the center's parent check-in/out toggle hides the
  // per-row parent self-service control here too (staff keep theirs).
  const showParentAction = session.role !== "parent" || !iid || (await parentCheckInOutAllowed(String(iid)));
  // KID-2503: non-admins checking a child in/out here must be on the
  // premises; admins override the fence (the row is marked as overridden).
  const geofenceOn = iid ? geofenceFromInstitute(await getInstitute(String(iid))) !== null : false;
  const requireCheckInLocation = geofenceOn && !isAdminRole(session.role);
  // KID-2552: bus tracking is excluded from Demo (pricing plan v3, section 5
  // rule 10). The controls stay hidden for the plan; the server rejects the
  // action either way.
  const busAllowed = iid ? await demoBusTrackingAllowed(String(iid)) : true;

  return (
    <div>
      <h1 className="title">{tr(dict, "attendance.title")}</h1>
      <p className="subtitle">
        {tr(dict, "attendance.subtitle", { date: fmtDateFor(locale, day, timeZone) })}
      </p>
      {searchParams.sweep === "1" && (
        <p className="small" style={{ color: "#047857", fontWeight: 600 }}>
          {tr(dict, "attendance.sweepComplete", {
            total: (sweep?.children.length ?? 0) + (sweep?.staff.length ?? 0),
            children: sweep?.children.length ?? 0,
            staff: sweep?.staff.length ?? 0,
          })}
        </p>
      )}
      {sweep && (sweep.children.length > 0 || sweep.staff.length > 0 || sweep.busOff.length > 0) && (
        <p className="small muted">
          {tr(dict, "attendance.autoCheckoutRun", {
            time: fmtTimeFor(locale, sweep.at, timeZone),
            names:
              sweep.children.map((c: any) => `${c.first_name} ${c.last_name}`).join(", ") +
              (sweep.children.length > 0 && sweep.staff.length > 0 ? " — " : "") +
              sweep.staff.map((s: any) => `${s.full_name}`).join(", ") +
              (sweep.staff.length > 0 ? " " + tr(dict, "attendance.staffSuffix") : ""),
          })}
          {sweep.busOff.length > 0 && (
            <>
              {" "}
              {tr(dict, "attendance.busAutoOff", {
                names: sweep.busOff.map((c: any) => `${c.first_name} ${c.last_name}`).join(", "),
              })}
            </>
          )}
        </p>
      )}

      <form className="card mb-4" method="get">
        <div className="row" style={{ alignItems: "flex-end", gap: 12 }}>
          <div className="col field" style={{ minWidth: 170 }}>
            <label className="label">{tr(dict, "attendance.dayLabel")}</label>
            <input className="input" type="date" name="day" defaultValue={day} max={today} />
          </div>
          <div className="col field" style={{ minWidth: 180 }}>
            <label className="label">{tr(dict, "attendance.searchLabel")}</label>
            <input className="input" name="q" defaultValue={q} placeholder={tr(dict, "attendance.searchPlaceholder")} />
          </div>
          <div className="col field" style={{ minWidth: 180 }}>
            <label className="label">{tr(dict, "common.room")}</label>
            <select className="select" name="room" defaultValue={effectiveRoomId}>
              <option value="">{tr(dict, "attendance.allRooms")}</option>
              {visibleRooms.map((r: any) => (
                <option key={r.id} value={String(r.id)}>{String(r.name)}</option>
              ))}
            </select>
          </div>
          <div>
            <button className="btn btn-ghost" type="submit">{tr(dict, "attendance.filter")}</button>
          </div>
          <a
            className="btn btn-ghost"
            href={`/api/export?type=attendance&day=${day}`}
          >
            {tr(dict, "attendance.export")}
          </a>
          {(q || effectiveRoomId || day !== today) && (
            <Link href="/portal/attendance" className="btn btn-ghost">{tr(dict, "attendance.clear")}</Link>
          )}
        </div>
      </form>

      {/* KID-2565: 7-column table gets the wide-table card treatment. */}
      <table className="data table-wide">
        <thead>
          <tr>
            <th>{tr(dict, "common.child")}</th>
            <th>{tr(dict, "common.room")}</th>
            <th>{tr(dict, "common.status")}</th>
            <th>{tr(dict, "attendance.colBus")}</th>
            <th>{tr(dict, "attendees.checkedIn")}</th>
            <th>{tr(dict, "attendees.checkedOut")}</th>
            <th>{tr(dict, "common.actions")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r: any) => {
            const bus = busByChild[String(r.id)];
            // KID-2504: a real attendance write after the latest bus event
            // (manual check-out, re-check-in, end-of-day sweep) supersedes the
            // bus ledger, so its phase must not render as the CURRENT state.
            // The ledger itself is untouched (KID-2448 semantics).
            const busStale = bus ? busBadgeIsStale(bus.recorded_at, r.last_event_at) : false;
            // KID-2448: the phase comes from the day's event count, so the
            // roster can tell the morning and afternoon on-bus states apart.
            const phase = bus && !busStale ? busPhaseForCount(Number(bus.day_count ?? 0)) : null;
            const busLabel =
              phase === "morning_on" ? tr(dict, "attendance.busOnMorning")
              : phase === "morning_off" ? tr(dict, "attendance.busOffMorning")
              : phase === "afternoon_on" ? tr(dict, "attendance.busOnAfternoon")
              : phase === "afternoon_off" ? tr(dict, "attendance.busOffAfternoon")
              : null;
            return (
              <tr key={r.id}>
                <td data-label={tr(dict, "common.child")}><strong>{r.first_name} {r.last_name}</strong></td>
                <td data-label={tr(dict, "common.room")}>{r.room_name ?? "—"}</td>
                <td data-label={tr(dict, "common.status")}>
                  {r.last_event === "in" ? <span className="badge badge-green">{tr(dict, "attendees.checkedIn")}</span>
                  : r.last_event === "out" ? <span className="badge badge-gray">{tr(dict, "attendees.checkedOut")}</span>
                  : <span className="badge">{tr(dict, "attendance.absent")}</span>}
                  {Number(r.last_event_override) === 1 && (
                    <span className="badge badge-gray" style={{ marginLeft: 6 }}>
                      {r.last_event_by
                        ? tr(dict, "geofence.overridden", { name: String(r.last_event_by) })
                        : tr(dict, "geofence.overrideBadge")}
                    </span>
                  )}
                </td>
                <td data-label={tr(dict, "attendance.colBus")}>
                  {busLabel ? (
                    <span className={`badge ${phase === "morning_on" || phase === "afternoon_on" ? "badge-green" : "badge-gray"}`}>
                      {busLabel}
                    </span>
                  ) : (
                    <span className="badge">—</span>
                  )}
                </td>
                <td className="small" data-label={tr(dict, "attendees.checkedIn")}>
                  {fmtTimeFor(locale, r.checked_in_at, timeZone)}
                  {r.checked_in_source === "bus" && (
                    <> <span className="badge badge-gray">{tr(dict, "attendance.busSource")}</span></>
                  )}
                </td>
                <td className="small" data-label={tr(dict, "attendees.checkedOut")}>
                  {fmtTimeFor(locale, r.checked_out_at, timeZone)}
                  {r.checked_out_source === "bus" && (
                    <> <span className="badge badge-gray">{tr(dict, "attendance.busSource")}</span></>
                  )}
                  {r.checked_out_source === AUTO_CHECKOUT_SOURCE && r.checked_out_at && (
                    <span className="badge badge-gray" style={{ marginLeft: 6 }}>
                      {tr(dict, "attendance.autoCheckoutBadge")}
                    </span>
                  )}
                </td>
                <td data-label={tr(dict, "common.actions")}>
                  <div className="row" style={{ gap: 8 }}>
                    {showParentAction && (
                      <AttendanceCheckIn
                        childId={r.id as string}
                        lastEvent={r.last_event}
                        requireLocation={requireCheckInLocation}
                        busPhase={phase}
                        busCheckInHint={tr(dict, "attendance.busCheckInAutoHint")}
                        dict={dict}
                        labels={{
                          checkIn: tr(dict, "attendees.checkIn"),
                          checkOut: tr(dict, "attendees.checkOut"),
                          saving: tr(dict, "common.saving"),
                        }}
                      />
                    )}
                    {busAllowed ? (
                    <BusStatusButtons
                      childId={r.id as string}
                      busEvent={
                        bus
                          ? {
                              type: String(bus.type),
                              auto: Number(bus.auto) === 1,
                              phase,
                              dayCount: Number(bus.day_count ?? 0),
                            }
                          : undefined
                      }
                      lastEvent={(r.last_event as "in" | "out" | null) ?? null}
                      labels={{
                        onMorning: tr(dict, "attendance.busOnMorning"),
                        offMorning: tr(dict, "attendance.busOffMorning"),
                        onAfternoon: tr(dict, "attendance.busOnAfternoon"),
                        offAfternoon: tr(dict, "attendance.busOffAfternoon"),
                        complete: tr(dict, "attendance.busCycleComplete"),
                        errors: {
                          off_without_on: tr(dict, "attendance.busErrorOffWithoutOn"),
                          on_before_off: tr(dict, "attendance.busErrorOnBeforeOff"),
                          cycle_complete: tr(dict, "attendance.busErrorCycleComplete"),
                          plan_limit: tr(dict, "attendance.busPlanLimit"),
                          unknown: tr(dict, "attendance.busErrorCycleComplete"),
                        },
                      }}
                    />
                    ) : (
                      <span className="badge badge-gray" title={tr(dict, "attendance.busPlanLimit")}>
                        {tr(dict, "attendance.busPlanLimitBadge")}
                      </span>
                    )}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {rows.length === 0 && <p className="muted small mt-3">{tr(dict, "attendance.empty")}</p>}
    </div>
  );
}
