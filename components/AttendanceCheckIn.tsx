"use client";

import { useEffect, useState, useTransition } from "react";
import { checkInOutAction } from "@/lib/actions";
import { en, type Dict } from "@/lib/i18n";
import { GeolocationNotice } from "@/components/GeolocationNotice";
import { useGeolocation } from "@/components/useGeolocation";
import { emitCheckInLive, subscribeCheckInLive } from "@/lib/checkin-live";
import { subscribeBusLive } from "@/lib/bus-live";

type InlineResult =
  | {
      ok: true;
      childId: string;
      type: "in" | "out";
      recordedAt: string;
      wasUpdate: boolean;
      override: boolean;
      overrideBy: string | null;
    }
  | { error?: string };

// Per-row check-in/out control for the attendance page. Runs the same server
// action the parent app uses so the "not open yet" guard surfaces the error
// inline instead of silently failing.
export function AttendanceCheckIn({
  childId,
  lastEvent,
  labels = { checkIn: "Check in", checkOut: "Check out", saving: "Saving…" },
  requireLocation = false,
  busPhase = null,
  busCheckInHint = "Arriving by bus checks the child in automatically",
  dict = en,
}: {
  childId: string;
  lastEvent?: string;
  labels: { checkIn: string; checkOut: string; saving: string };
  /** KID-2503: admins bypass the premises fence on this management surface. */
  requireLocation?: boolean;
  /** KID-2548: the child's bus phase for the day (null when off the bus). */
  busPhase?: string | null;
  /** KID-2548: why the manual check-in is unavailable while on the bus. */
  busCheckInHint?: string;
  dict?: Dict;
}) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  // KID-2589: local state updates the row control in place after a successful
  // inline action without refreshing the whole attendance route.
  const [checked, setChecked] = useState(lastEvent === "in");
  useEffect(() => setChecked(lastEvent === "in"), [lastEvent]);
  // KID-2590 fix: a bus transition in another row (or a manual toggle on the
  // same roster) moves this row in place without reloading the route.
  useEffect(
    () =>
      subscribeCheckInLive((event) => {
        if (event.childId === childId) setChecked(event.type === "in");
      }),
    [childId]
  );
  const [liveBusPhase, setLiveBusPhase] = useState<string | null>(busPhase);
  useEffect(() => setLiveBusPhase(busPhase), [busPhase]);
  useEffect(
    () =>
      subscribeBusLive((event) => {
        if (event.childId === childId) setLiveBusPhase(event.phase);
      }),
    [childId]
  );
  const geo = useGeolocation(requireLocation, dict);
  const checkedIn = checked;
  // KID-2548: while the child is on the bus to daycare, arriving by bus writes
  // the check-in (source 'bus'), so a manual Check in must not be offered. The
  // server auto-check-in stays untouched — this only hides the redundant path.
  const checkInBlocked = liveBusPhase === "morning_on" && !checkedIn;
  return (
    <div>
      <form
        action={(fd) =>
          start(async () => {
            setError(null);
            fd.set("inline", "1");
            if (requireLocation) {
              const point = await geo.capture();
              if (!point) return;
              fd.set("lat", String(point.lat));
              fd.set("lng", String(point.lng));
              if (point.accuracy !== undefined) fd.set("accuracy", String(point.accuracy));
            }
            const res = (await checkInOutAction(fd)) as InlineResult | undefined;
            if (res && "error" in res && res.error) {
              setError(res.error);
              return;
            }
            if (res && "ok" in res && res.ok) {
              setChecked(res.type === "in");
              emitCheckInLive({
                childId,
                type: res.type,
                recordedAt: res.recordedAt,
                wasUpdate: res.wasUpdate,
                override: res.override,
                overrideBy: res.overrideBy,
              });
            }
          })
        }
        className="row"
        style={{ gap: 6 }}
      >
        <input type="hidden" name="childId" value={childId} />
        <input type="hidden" name="type" value={checkedIn ? "out" : "in"} />
        <button
          className={checkInBlocked || checkedIn ? "btn btn-ghost small" : "btn btn-primary small"}
          type="submit"
          disabled={pending || checkInBlocked}
          style={checkInBlocked ? { opacity: 0.4 } : undefined}
          title={checkInBlocked ? busCheckInHint : undefined}
        >
          {pending ? labels.saving : checkedIn ? labels.checkOut : labels.checkIn}
        </button>
      </form>
      <GeolocationNotice
        required={requireLocation}
        state={geo.state}
        hint={geo.hint}
        busy={geo.busy}
        onEnable={() => void geo.capture()}
        dict={dict}
      />
      {error && (
        <p className="small" style={{ color: "#dc2626", marginTop: 6, fontWeight: 600 }}>
          {error}
        </p>
      )}
    </div>
  );
}
