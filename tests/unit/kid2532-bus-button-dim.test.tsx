// KID-2532 acceptance: on the staff attendance roster the two "On bus"
// buttons dim and disable once the child's attendance state makes the ride
// moot — "On bus (to daycare)" when the child is already checked in, and
// "On bus (home)" when already checked out. The off-bus buttons ("Arrived at
// daycare" / "Dropped off at home") are never dimmed (founder Option A).

process.env.TZ = "UTC";

import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

// Client-component unit render: no app-router context and no server actions.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {} }),
}));
vi.mock("@/lib/actions", () => ({
  busStatusAction: async () => ({ ok: true }),
}));

import { BusStatusButtons } from "@/components/BusStatusButtons";

const LABELS = {
  onMorning: "On bus (to daycare)",
  offMorning: "Arrived at daycare",
  onAfternoon: "On bus (home)",
  offAfternoon: "Dropped off at home",
  complete: "Bus cycle complete",
  errors: {},
};

function baseProps(overrides: {
  dayCount?: number;
  lastEvent?: "in" | "out" | null;
}) {
  return {
    childId: "child-1",
    busEvent: {
      type: "on",
      auto: false,
      phase: null,
      dayCount: overrides.dayCount ?? 0,
    },
    lastEvent: overrides.lastEvent,
    labels: LABELS,
  };
}

function buttons(html: string): string[] {
  return html.match(/<button[\s\S]*?<\/button>/g) ?? [];
}

function isDisabled(btn: string): boolean {
  return /<button[^>]*\sdisabled/.test(btn);
}

function isDimmed(btn: string): boolean {
  return /opacity:\s*0\.4/.test(btn);
}

describe("KID-2532: on-bus buttons dim when the child is checked in/out", () => {
  it("morning: checked-in child dims 'On bus (to daycare)'; 'Arrived at daycare' is not dimmed", () => {
    const html = renderToStaticMarkup(<BusStatusButtons {...baseProps({ dayCount: 0, lastEvent: "in" })} />);
    const [onBtn, offBtn] = buttons(html);
    expect(onBtn).toContain(LABELS.onMorning);
    expect(isDisabled(onBtn)).toBe(true);
    expect(isDimmed(onBtn)).toBe(true);
    expect(onBtn).toContain("btn-ghost");
    // Off-bus button untouched (already disabled pre-action, but never dimmed).
    expect(offBtn).toContain(LABELS.offMorning);
    expect(isDisabled(offBtn)).toBe(true);
    expect(isDimmed(offBtn)).toBe(false);
  });

  it("afternoon: checked-out child dims 'On bus (home)'; 'Dropped off at home' is not dimmed", () => {
    const html = renderToStaticMarkup(<BusStatusButtons {...baseProps({ dayCount: 2, lastEvent: "out" })} />);
    const [onBtn, offBtn] = buttons(html);
    expect(onBtn).toContain(LABELS.onAfternoon);
    expect(isDisabled(onBtn)).toBe(true);
    expect(isDimmed(onBtn)).toBe(true);
    expect(onBtn).toContain("btn-ghost");
    expect(offBtn).toContain(LABELS.offAfternoon);
    expect(isDisabled(offBtn)).toBe(true);
    expect(isDimmed(offBtn)).toBe(false);
  });

  it("morning: child not yet checked in keeps 'On bus (to daycare)' enabled and undimmed", () => {
    const html = renderToStaticMarkup(<BusStatusButtons {...baseProps({ dayCount: 0, lastEvent: null })} />);
    const [onBtn] = buttons(html);
    expect(onBtn).toContain(LABELS.onMorning);
    expect(isDisabled(onBtn)).toBe(false);
    expect(isDimmed(onBtn)).toBe(false);
    expect(onBtn).toContain("btn-primary");
  });

  it("afternoon: child not yet checked out keeps 'On bus (home)' enabled and undimmed", () => {
    // A child still checked in (rode in that morning, off-bus auto-checked
    // them in) is exactly the case the afternoon ride home still serves.
    const html = renderToStaticMarkup(<BusStatusButtons {...baseProps({ dayCount: 2, lastEvent: "in" })} />);
    const [onBtn] = buttons(html);
    expect(onBtn).toContain(LABELS.onAfternoon);
    expect(isDisabled(onBtn)).toBe(false);
    expect(isDimmed(onBtn)).toBe(false);
    expect(onBtn).toContain("btn-primary");
  });
});
