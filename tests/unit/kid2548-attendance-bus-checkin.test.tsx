// KID-2548 acceptance: while a child is "On bus (to daycare)", the staff
// roster must not offer a manual Check in. The bus arrival ("Arrived at
// daycare") writes the check-in itself (KID-2448, source 'bus'), so the
// redundant manual control is disabled, dimmed, and explained by a tooltip.
// Every other state keeps today's manual Check in (KID-2532 Option A).

process.env.TZ = "UTC";

import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

// Client-component unit render: no app-router context and no server actions.
vi.mock("@/lib/actions", () => ({
  checkInOutAction: async () => undefined,
}));

import { AttendanceCheckIn } from "@/components/AttendanceCheckIn";
import { queryGet } from "@/lib/db";
import { createAccount } from "@/lib/auth";
import {
  BUS_SOURCE,
  attendanceOn,
  saveWorkingHours,
  setBusStatus,
} from "@/lib/store";
import { seedFixture } from "../helpers";

const LABELS = { checkIn: "Check in", checkOut: "Check out", saving: "Saving…" };

function button(html: string): string {
  return html.match(/<button[\s\S]*?<\/button>/)?.[0] ?? "";
}

function isDisabled(btn: string): boolean {
  return /<button[^>]*\sdisabled/.test(btn);
}

function isDimmed(btn: string): boolean {
  return /opacity:\s*0\.4/.test(btn);
}

function render(overrides: {
  lastEvent?: "in" | "out" | null;
  busPhase?: string | null;
}) {
  return button(
    renderToStaticMarkup(
      <AttendanceCheckIn
        childId="child-1"
        lastEvent={overrides.lastEvent ?? undefined}
        busPhase={overrides.busPhase ?? null}
        busCheckInHint="Arriving by bus checks the child in automatically"
        labels={LABELS}
      />
    )
  );
}

describe("KID-2548: manual Check in is blocked while on the bus to daycare", () => {
  it("disables, dims, and explains Check in during the morning on-bus ride", () => {
    const btn = render({ lastEvent: null, busPhase: "morning_on" });
    expect(btn).toContain(LABELS.checkIn);
    expect(isDisabled(btn)).toBe(true);
    expect(isDimmed(btn)).toBe(true);
    expect(btn).toContain('title="Arriving by bus checks the child in automatically"');
    expect(btn).toContain("btn-ghost");
  });

  it("keeps Check in enabled when the child has no bus phase", () => {
    const btn = render({ lastEvent: null, busPhase: null });
    expect(isDisabled(btn)).toBe(false);
    expect(isDimmed(btn)).toBe(false);
    expect(btn).toContain("btn-primary");
  });

  it("does not block the manual control once the bus arrival checked the child in", () => {
    // lastEvent 'in' renders Check out; only the Check in control is in scope.
    const btn = render({ lastEvent: "in", busPhase: "morning_on" });
    expect(btn).toContain(LABELS.checkOut);
    expect(isDisabled(btn)).toBe(false);
    expect(isDimmed(btn)).toBe(false);
  });

  it("leaves the afternoon on-bus / off-bus states as today (no afternoon symmetry)", () => {
    for (const phase of ["morning_off", "afternoon_on", "afternoon_off"]) {
      const btn = render({ lastEvent: null, busPhase: phase });
      expect(isDisabled(btn), phase).toBe(false);
      expect(isDimmed(btn), phase).toBe(false);
      expect(btn).toContain("btn-primary");
    }
  });
});

describe("KID-2548: bus arrival shows a check-in time on the roster", () => {
  let iid = "";
  let childId = "";
  let staffAccId = "";

  function at(hour: number, minute = 0): Date {
    return new Date(2026, 0, 5, hour, minute, 0, 0);
  }

  beforeEach(async () => {
    await seedFixture();
    iid = String((await queryGet("SELECT id FROM institute LIMIT 1"))!.id);
    childId = String((await queryGet("SELECT id FROM child LIMIT 1"))!.id);
    const staff = await createAccount({
      email: `staff-kid2548-${Math.random().toString(36).slice(2)}@test.local`,
      password: "staff-pass",
      fullName: "Bus Marshal",
      role: "staff",
    });
    staffAccId = String(staff.id);
    const week: Record<string, { open: string; close: string }> = {};
    for (const key of ["0", "1", "2", "3", "4", "5", "6"]) {
      week[key] = { open: "07:00", close: "18:00" };
    }
    await saveWorkingHours(iid, week);
  });

  it("an on-bus child has no check-in, then Arrived at daycare yields the roster time", async () => {
    await setBusStatus({ childId, accountId: staffAccId, type: "on", recordedAt: at(7, 15).toISOString() });
    let row = (await attendanceOn(iid, "2026-01-05")).find((r) => String(r.id) === childId)!;
    expect(row.last_event).toBeNull();
    expect(row.checked_in_at).toBeNull();

    const offAt = at(7, 45).toISOString();
    await setBusStatus({ childId, accountId: staffAccId, type: "off", recordedAt: offAt });

    row = (await attendanceOn(iid, "2026-01-05")).find((r) => String(r.id) === childId)!;
    expect(String(row.last_event)).toBe("in");
    expect(String(row.checked_in_at)).toBe(offAt);
    expect(String(row.checked_in_source)).toBe(BUS_SOURCE);
  });
});
