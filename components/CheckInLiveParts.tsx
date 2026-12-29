"use client";

import { useEffect, useState } from "react";
import { fmtTimeFor, tr, type Dict, type Locale } from "@/lib/i18n";
import { subscribeCheckInLive, type CheckInLiveEvent } from "@/lib/checkin-live";
import { subscribeBusLive } from "@/lib/bus-live";

function useChildCheckInEvent(childId: string, listener: (event: CheckInLiveEvent) => void) {
  useEffect(
    () =>
      subscribeCheckInLive((event) => {
        if (event.childId === childId) listener(event);
      }),
    [childId, listener]
  );
}

// KID-2589: status pieces rendered outside the check-in button on the parent
// child page and the staff attendance roster. They keep their server-rendered
// initial state and update in place when an inline check-in/out succeeds.

export function CheckInStatusBadge({
  childId,
  checkedIn,
  labels,
}: {
  childId: string;
  checkedIn: boolean;
  labels: { checkedIn: string; notCheckedIn: string };
}) {
  const [checked, setChecked] = useState(checkedIn);
  useEffect(() => setChecked(checkedIn), [checkedIn]);
  useChildCheckInEvent(childId, (event) => setChecked(event.type === "in"));
  return checked ? (
    <span className="badge badge-green">{labels.checkedIn}</span>
  ) : (
    <span className="badge">{labels.notCheckedIn}</span>
  );
}

export function ChildAttendanceTimes({
  childId,
  initialCheckedInAt,
  initialCheckedOutAt,
  initialAutoOut,
  dict,
  locale,
  timeZone,
}: {
  childId: string;
  initialCheckedInAt: string | null;
  initialCheckedOutAt: string | null;
  initialAutoOut: boolean;
  dict: Dict;
  locale: Locale;
  timeZone: string;
}) {
  const [state, setState] = useState({
    inAt: initialCheckedInAt,
    outAt: initialCheckedOutAt,
    autoOut: initialAutoOut,
  });
  useEffect(
    () =>
      setState({
        inAt: initialCheckedInAt,
        outAt: initialCheckedOutAt,
        autoOut: initialAutoOut,
      }),
    [initialCheckedInAt, initialCheckedOutAt, initialAutoOut]
  );
  useChildCheckInEvent(childId, (event) => {
    setState((prev) =>
      event.type === "in"
        ? { ...prev, inAt: event.recordedAt }
        : { ...prev, outAt: event.recordedAt, autoOut: false }
    );
  });
  if (!state.inAt && !state.outAt) return null;
  return (
    <p className="muted small mt-2">
      {state.inAt && tr(dict, "attendees.checkedInAt", { time: fmtTimeFor(locale, state.inAt, timeZone) })}
      {state.inAt && state.outAt && " · "}
      {state.outAt &&
        tr(dict, state.autoOut ? "attendees.autoCheckedOutAt" : "attendees.checkedOutAt", {
          time: fmtTimeFor(locale, state.outAt, timeZone),
        })}
    </p>
  );
}

export function ChildBusBadge({
  childId,
  visible,
  onBus,
  label,
}: {
  childId: string;
  visible: boolean;
  onBus: boolean;
  label: string;
}) {
  const [show, setShow] = useState(visible);
  useEffect(() => setShow(visible), [visible]);
  useChildCheckInEvent(childId, () => setShow(false));
  if (!show) return null;
  return <span className={`badge ${onBus ? "badge-green" : "badge-gray"}`}>{label}</span>;
}

export function RosterStatusCell({
  childId,
  lastEvent,
  overrideBy,
  dict,
}: {
  childId: string;
  lastEvent: string | null;
  overrideBy: string | null;
  dict: Dict;
}) {
  const [state, setState] = useState<{ event: string | null; overrideBy: string | null }>({
    event: lastEvent,
    overrideBy,
  });
  useEffect(() => setState({ event: lastEvent, overrideBy }), [lastEvent, overrideBy]);
  useChildCheckInEvent(childId, (event) => {
    setState({
      event: event.type,
      overrideBy: event.override ? event.overrideBy ?? "" : null,
    });
  });
  return (
    <>
      {state.event === "in" ? (
        <span className="badge badge-green">{tr(dict, "attendees.checkedIn")}</span>
      ) : state.event === "out" ? (
        <span className="badge badge-gray">{tr(dict, "attendees.checkedOut")}</span>
      ) : (
        <span className="badge">{tr(dict, "attendance.absent")}</span>
      )}
      {state.overrideBy !== null && (
        <span className="badge badge-gray" style={{ marginLeft: 6 }}>
          {state.overrideBy
            ? tr(dict, "geofence.overridden", { name: state.overrideBy })
            : tr(dict, "geofence.overrideBadge")}
        </span>
      )}
    </>
  );
}

export function RosterBusCell({
  childId,
  phase,
  dict,
}: {
  childId: string;
  phase: string | null;
  dict: Dict;
}) {
  const [livePhase, setLivePhase] = useState<string | null>(phase);
  useEffect(() => setLivePhase(phase), [phase]);
  useEffect(
    () =>
      subscribeBusLive((event) => {
        if (event.childId === childId) setLivePhase(event.phase);
      }),
    [childId]
  );
  // KID-2590 fix: an inline manual write supersedes the current bus phase;
  // a bus side-effect check-in/out shares the bus timestamp and keeps it.
  useChildCheckInEvent(childId, (event) => {
    if (event.source !== "bus") setLivePhase(null);
  });
  const label =
    livePhase === "morning_on" ? tr(dict, "attendance.busOnMorning")
    : livePhase === "morning_off" ? tr(dict, "attendance.busOffMorning")
    : livePhase === "afternoon_on" ? tr(dict, "attendance.busOnAfternoon")
    : livePhase === "afternoon_off" ? tr(dict, "attendance.busOffAfternoon")
    : null;
  const active = livePhase === "morning_on" || livePhase === "afternoon_on";
  return label ? (
    <span className={`badge ${active ? "badge-green" : "badge-gray"}`}>{label}</span>
  ) : (
    <span className="badge">—</span>
  );
}

export function RosterCheckedInCell({
  childId,
  at,
  sourceBus,
  locale,
  timeZone,
  dict,
}: {
  childId: string;
  at: string | null;
  sourceBus: boolean;
  locale: Locale;
  timeZone: string;
  dict: Dict;
}) {
  const [state, setState] = useState({ at, sourceBus });
  useEffect(() => setState({ at, sourceBus }), [at, sourceBus]);
  useChildCheckInEvent(childId, (event) => {
    if (event.type === "in") setState({ at: event.recordedAt, sourceBus: event.source === "bus" });
  });
  return (
    <>
      {fmtTimeFor(locale, state.at, timeZone)}
      {state.sourceBus && (
        <>
          {" "}
          <span className="badge badge-gray">{tr(dict, "attendance.busSource")}</span>
        </>
      )}
    </>
  );
}

export function RosterCheckedOutCell({
  childId,
  at,
  sourceBus,
  autoOut,
  locale,
  timeZone,
  dict,
}: {
  childId: string;
  at: string | null;
  sourceBus: boolean;
  autoOut: boolean;
  locale: Locale;
  timeZone: string;
  dict: Dict;
}) {
  const [state, setState] = useState({ at, sourceBus, autoOut });
  useEffect(() => setState({ at, sourceBus, autoOut }), [at, sourceBus, autoOut]);
  useChildCheckInEvent(childId, (event) => {
    if (event.type === "out") setState({ at: event.recordedAt, sourceBus: event.source === "bus", autoOut: false });
  });
  return (
    <>
      {fmtTimeFor(locale, state.at, timeZone)}
      {state.sourceBus && (
        <>
          {" "}
          <span className="badge badge-gray">{tr(dict, "attendance.busSource")}</span>
        </>
      )}
      {state.autoOut && state.at && (
        <span className="badge badge-gray" style={{ marginLeft: 6 }}>
          {tr(dict, "attendance.autoCheckoutBadge")}
        </span>
      )}
    </>
  );
}
