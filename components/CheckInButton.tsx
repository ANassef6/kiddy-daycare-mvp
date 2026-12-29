"use client";

import { useEffect, useState, useTransition } from "react";
import { checkInOutAction } from "@/lib/actions";
import type { Dict } from "@/lib/i18n";
import { tr } from "@/lib/i18n";
import { GeolocationNotice } from "@/components/GeolocationNotice";
import { useGeolocation } from "@/components/useGeolocation";
import { emitCheckInLive } from "@/lib/checkin-live";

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

export function CheckInButton({
  childId,
  checkedIn,
  dict,
  requireLocation = false,
}: {
  childId: string;
  checkedIn: boolean;
  dict: Dict;
  /** KID-2503: true when the center has a premises fence configured. */
  requireLocation?: boolean;
}) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  // KID-2589: keep the button state local after an inline action so the
  // page does not reload to flip Check in / Check out.
  const [checked, setChecked] = useState(checkedIn);
  useEffect(() => setChecked(checkedIn), [checkedIn]);
  const geo = useGeolocation(requireLocation, dict);
  return (
    <div>
      <button
        className={checked ? "btn btn-accent btn-block" : "btn btn-primary btn-block"}
        disabled={pending}
        onClick={() =>
          start(async () => {
            setError(null);
            const fd = new FormData();
            fd.set("childId", childId);
            fd.set("type", checked ? "out" : "in");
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
      >
        {pending ? tr(dict, "common.saving") : checked ? tr(dict, "attendees.checkOut") : tr(dict, "attendees.checkIn")}
      </button>
      <GeolocationNotice
        required={requireLocation}
        state={geo.state}
        hint={geo.hint}
        busy={geo.busy}
        onEnable={() => void geo.capture()}
        dict={dict}
      />
      {error && (
        <p className="small" style={{ color: "#dc2626", marginTop: 8, fontWeight: 600 }}>
          {error}
        </p>
      )}
    </div>
  );
}
