"use client";

import { useEffect, useState, useTransition } from "react";
import { busStatusAction } from "@/lib/actions";
import { subscribeCheckInLive, emitCheckInLive } from "@/lib/checkin-live";
import { subscribeBusLive, emitBusLive } from "@/lib/bus-live";

type InlineBusResult =
  | {
      ok: true;
      childId: string;
      type: "on" | "off";
      phase: string | null;
      next: "on" | "off" | null;
      dayCount: number;
      inserted: boolean;
      sideEffect: "check_in" | "check_out" | null;
      recordedAt: string;
    }
  | { ok: false; code: string; phase: null }
  | { ok: true; phase: string | null };

// KID-494, extended by KID-2448: staff bus cycle control for the attendance
// roster. A daycare day has one morning pair (on -> off) and one afternoon
// pair (on -> off). Only the next expected action is enabled:
//   morning off-bus auto-checks the child IN, afternoon off-bus auto-checks
//   the child OUT. The server re-validates every transition, so a stale tab
//   or a crafted form still cannot break the sequence.
// KID-2590 fix: the control updates the row in place; it never asks the
// router to refresh or navigates on a bus transition.
export function BusStatusButtons({
  childId,
  busEvent,
  lastEvent,
  labels,
}: {
  childId: string;
  busEvent:
    | { type: string; auto: boolean; phase: string | null; dayCount: number }
    | undefined;
  // KID-2532: the child's attendance state ("in" | "out" | null) for the day.
  lastEvent?: string | null;
  labels: {
    onMorning: string;
    offMorning: string;
    onAfternoon: string;
    offAfternoon: string;
    complete: string;
    errors: Record<string, string>;
  };
}) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  // KID-2590 fix: local day count so the next enabled transition and the
  // complete state follow an inline save without re-rendering the route.
  const [count, setCount] = useState(busEvent?.dayCount ?? 0);
  useEffect(() => setCount(busEvent?.dayCount ?? 0), [busEvent?.dayCount]);
  // KID-2589: a manual in-place check-in/out also moves the dim/disable state.
  const [liveLastEvent, setLiveLastEvent] = useState<string | null>(lastEvent ?? null);
  useEffect(() => setLiveLastEvent(lastEvent ?? null), [lastEvent]);
  useEffect(
    () =>
      subscribeCheckInLive((event) => {
        if (event.childId === childId) setLiveLastEvent(event.type);
      }),
    [childId]
  );
  useEffect(
    () =>
      subscribeBusLive((event) => {
        if (event.childId === childId) setCount(event.dayCount);
      }),
    [childId]
  );
  const next = count >= 4 ? null : count % 2 === 0 ? "on" : "off";
  const onLabel = count >= 2 ? labels.onAfternoon : labels.onMorning;
  const offLabel = count >= 2 ? labels.offAfternoon : labels.offMorning;
  // KID-2532: once the child is already checked in, the morning on-bus ride
  // is moot; once checked out, the afternoon ride home is moot. Dim and
  // disable that on-bus button (UI affordance only — the server already
  // rejects the resulting invalid transition). Off-bus buttons are untouched.
  const onDimmed = count < 2 ? liveLastEvent === "in" : liveLastEvent === "out";
  function submit(fd: FormData) {
    start(async () => {
      setError(null);
      try {
        fd.set("inline", "1");
        const res = (await busStatusAction(fd)) as InlineBusResult | undefined;
        if (res && res.ok === false) {
          setError(labels.errors[res.code] ?? labels.errors.unknown ?? "");
          return;
        }
        if (res && "dayCount" in res) {
          setCount(res.dayCount);
          const recordedAt = res.recordedAt || new Date().toISOString();
          emitBusLive({
            childId,
            type: res.type,
            phase: res.phase,
            dayCount: res.dayCount,
            recordedAt,
          });
          if (res.sideEffect) {
            const attendanceType = res.sideEffect === "check_in" ? "in" : "out";
            setLiveLastEvent(attendanceType);
            emitCheckInLive({
              childId,
              type: attendanceType,
              recordedAt,
              source: "bus",
            });
          }
        }
      } catch (err) {
        console.error("Bus status update failed:", err);
        setError(labels.errors.unknown ?? "");
      }
    });
  }
  return (
    <div className="row" style={{ gap: 6 }}>
      <form action={submit}>
        <input type="hidden" name="childId" value={childId} />
        <input type="hidden" name="type" value="on" />
        <button
          className={next === "on" && !onDimmed ? "btn btn-primary small" : "btn btn-ghost small"}
          type="submit"
          disabled={pending || next !== "on" || onDimmed}
          style={onDimmed ? { opacity: 0.4 } : undefined}
        >
          {onLabel}
        </button>
      </form>
      <form action={submit}>
        <input type="hidden" name="childId" value={childId} />
        <input type="hidden" name="type" value="off" />
        <button
          className={next === "off" ? "btn btn-primary small" : "btn btn-ghost small"}
          type="submit"
          disabled={pending || next !== "off"}
        >
          {offLabel}
        </button>
      </form>
      {count >= 4 && (
        <span className="small muted" style={{ fontWeight: 600 }}>
          {labels.complete}
        </span>
      )}
      {error && (
        <span className="small" style={{ color: "#dc2626", fontWeight: 600 }}>
          {error}
        </span>
      )}
    </div>
  );
}
