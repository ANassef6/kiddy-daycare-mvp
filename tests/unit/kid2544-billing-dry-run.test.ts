// KID-2544: the billing sweep dry-run mode. A dry run must compute exactly
// what the real sweep would write — using the real cycle peak and pricing —
// while persisting no daycare_invoice row, sending no owner email, and leaving
// overdue enforcement untouched.
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as store from "@/lib/store";
import {
  listInvoices,
  runBillingSweep,
  updateDaycareBilling,
} from "@/lib/billing";
import { queryGet, queryRun } from "@/lib/db";
import { seedFixture } from "../helpers";

vi.mock("next/headers", () => ({
  cookies: () => ({ get: () => undefined, set: () => undefined }),
  headers: () => new Headers(),
}));

const notifyInvoiceOwner = vi.fn(async () => undefined);
vi.mock("@/lib/invoice-notify", () => ({ notifyInvoiceOwner }));

const utcDate = (y: number, m: number, d: number): Date => new Date(Date.UTC(y, m - 1, d));

let sunshineIid: string;

beforeEach(async () => {
  await seedFixture();
  notifyInvoiceOwner.mockClear();
  sunshineIid = String((await queryGet("SELECT id FROM institute LIMIT 1"))!.id);
});

async function newMonthlyDaycare(firstCycleStart: string): Promise<string> {
  const res = await store.createDaycare({
    name: "Dry Run Grove",
    ownerEmail: `dry-${Math.random().toString(36).slice(2, 8)}@dryrun.test`,
    ownerPassword: "dry-owner-1",
    ownerFullName: "Dry Run Owner",
    billing: { plan: "monthly" },
  });
  await updateDaycareBilling(res.instituteId, { firstCycleStart });
  return res.instituteId;
}

async function seedChildren(
  instituteId: string,
  n: number,
  createdAt: string,
  withdrawn = 0,
  lastDate = ""
): Promise<void> {
  for (let i = 0; i < n; i++) {
    const isWithdrawn = i < withdrawn;
    await queryRun(
      `INSERT INTO child (id, institute_id, first_name, last_name, status, active, created_at, last_date)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      `dry-child-${instituteId}-${i}`,
      instituteId,
      `DryKid${i}`,
      "Nassef",
      isWithdrawn ? "withdrawn" : "active",
      isWithdrawn ? 0 : 1,
      createdAt,
      isWithdrawn ? lastDate : null
    );
  }
}

describe("billing sweep dry run (KID-2544)", () => {
  it("reports the would-be invoice with the real peak and amount but writes nothing", async () => {
    const iid = await newMonthlyDaycare("2026-03-01");
    await seedChildren(iid, 20, "2026-02-01 09:00:00", 5, "2026-03-15");

    const report = await runBillingSweep(utcDate(2026, 4, 1), { dryRun: true });

    expect(report.dryRun).toBe(true);
    expect(report.generated).toBe(0);
    expect(report.overdue).toBe(0);
    expect(report.invoices).toHaveLength(1);
    const preview = report.invoices[0]!;
    expect(preview.cycleMonth).toBe("2026-03");
    expect(preview.plan).toBe("monthly");
    expect(preview.peakActiveChildren).toBe(20);
    expect(preview.bandKey).toBe("core");
    expect(preview.standardMonthlyEgp).toBe(950);
    expect(preview.totalAmount).toBe(950);
    expect(preview.currency).toBe("EGP");
    expect(preview.dueDate).toBe("2026-04-05");
    expect(preview.branchId).toBeTruthy();

    // Nothing persisted and no owner email attempted.
    expect(await listInvoices(iid)).toHaveLength(0);
    expect(notifyInvoiceOwner).not.toHaveBeenCalled();
  });

  it("a real sweep after the dry run writes the same invoice", async () => {
    const iid = await newMonthlyDaycare("2026-03-01");
    await seedChildren(iid, 20, "2026-02-01 09:00:00", 5, "2026-03-15");

    const dry = await runBillingSweep(utcDate(2026, 4, 1), { dryRun: true });
    const real = await runBillingSweep(utcDate(2026, 4, 1));

    expect(real.dryRun).toBe(false);
    expect(real.generated).toBe(1);
    const [invoice] = await listInvoices(iid);
    expect(invoice!.cycleMonth).toBe(dry.invoices[0]!.cycleMonth);
    expect(invoice!.maxActiveChildren).toBe(dry.invoices[0]!.peakActiveChildren);
    expect(invoice!.totalAmount).toBe(dry.invoices[0]!.totalAmount);
    expect(invoice!.dueDate).toBe(dry.invoices[0]!.dueDate);
    expect(notifyInvoiceOwner).toHaveBeenCalled();
  });

  it("does not apply overdue enforcement, but reports what would apply", async () => {
    const iid = await newMonthlyDaycare("2026-03-01");
    await seedChildren(iid, 5, "2026-02-01 09:00:00");
    await runBillingSweep(utcDate(2026, 4, 1));
    expect((await listInvoices(iid))[0]!.status).toBe("pending");

    // Due 2026-04-05 + 7 days' grace: overdue would apply on 2026-04-20.
    const report = await runBillingSweep(utcDate(2026, 4, 20), { dryRun: true });
    expect(report.overdue).toBe(0);
    expect(report.overdueWouldApply).toBe(1);
    expect((await listInvoices(iid))[0]!.status).toBe("pending");

    // The real sweep still flips it.
    const real = await runBillingSweep(utcDate(2026, 4, 20));
    expect(real.overdue).toBe(1);
    expect((await listInvoices(iid))[0]!.status).toBe("overdue");
  });

  it("reports no invoices for the demo plan", async () => {
    const res = await store.createDaycare({
      name: "Demo Dry Run",
      ownerEmail: `demo-dry-${Math.random().toString(36).slice(2, 8)}@dryrun.test`,
      ownerPassword: "demo-owner-1",
      ownerFullName: "Demo Owner",
      billing: { plan: "demo" },
    });
    await seedChildren(res.instituteId, 30, "2025-01-01 09:00:00");

    const report = await runBillingSweep(utcDate(2026, 4, 1), { dryRun: true });
    expect(report.invoices.some((i) => i.instituteId === res.instituteId)).toBe(false);
    expect(await listInvoices(res.instituteId)).toHaveLength(0);
  });

  it("keeps the seeded demo daycare out of the preview", async () => {
    const report = await runBillingSweep(utcDate(2026, 4, 1), { dryRun: true });
    expect(report.invoices.some((i) => i.instituteId === sunshineIid)).toBe(false);
  });
});
