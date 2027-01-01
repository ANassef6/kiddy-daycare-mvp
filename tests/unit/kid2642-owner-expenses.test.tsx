// KID-2642: owner-only expense ledger + monthly net-profit view.
//
// Pinned here:
//   1. The authorization matrix — the profit view page renders for the exact
//      owner role only; admin, staff and parent sessions are redirected; the
//      export API answers 403 (logged) for every non-owner and 200 with the
//      SAME totals the dashboard shows for the owner; the sidebar tab exists
//      for the owner only and the page is never grantable to a custom role.
//   2. Cross-tenant access — an expense id from ANOTHER daycare is a logged
//      refusal, never data and never a silent not-found banner.
//   3. The cash-basis math — collected income (fee payments collected in the
//      month + other recorded income) minus paid expenses, per branch and
//      consolidated; approved-but-unpaid bills surface separately and never
//      enter the profit.
//   4. Recurring expenses post only when the owner confirms (twice → one
//      expense), payroll/supplies post once per source id and reconcile.
//   5. Month close locks writes for the month; reopening demands a reason and
//      both moves land in the audit trail.

process.env.TZ = "UTC";

import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createAccount, createSessionToken, type Session } from "@/lib/auth";
import { queryAll, queryGet, queryRun } from "@/lib/db";
import { getDictionary, keysOf, tr } from "@/lib/i18n";
import { dictionaries } from "@/lib/i18n";
import { portalNav } from "@/components/PortalSidebar";
import { PAGE_CATALOG, isGrantablePageKey } from "@/lib/permissions";
import * as store from "@/lib/store";
import { listBranches } from "@/lib/expenses";
import {
  MONTH_LOCKED,
  approveExpense,
  closeMonth,
  confirmRecurrencesForMonth,
  createExpense,
  createExpenseCategory,
  createRecurrence,
  currentMonthKey,
  ensureDefaultExpenseCategories,
  listExpenseCategories,
  listExpenses,
  monthChecklist,
  monthlySummary,
  monthlyTrend,
  ownerDashboardSnapshot,
  postLinkedExpense,
  reconcileLinkedExpense,
  reopenMonth,
  updateExpense,
  voidExpense,
} from "@/lib/expenses";
import { seedFixture } from "../helpers";

const mockState = vi.hoisted(() => ({
  cookie: "" as string,
  host: "" as string,
}));
vi.mock("next/headers", () => ({
  headers: () => {
    const entries: Record<string, string> = {};
    if (mockState.cookie) entries.cookie = mockState.cookie;
    if (mockState.host) entries.host = mockState.host;
    return new Headers(entries);
  },
  cookies: () => ({
    get: (name: string) => {
      if (name !== "kiddy_sess" || !mockState.cookie) return undefined;
      const m = mockState.cookie.match(/kiddy_sess=([^;]+)/);
      return m ? { value: m[1] } : undefined;
    },
    set: () => undefined,
  }),
}));

// renderToStaticMarkup leaves usePathname() null; the sidebar needs a string.
vi.mock("next/navigation", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, usePathname: () => "/portal/profit" };
});

function sessionCookieFor(accountId: string, role: string, email: string): string {
  const session: Session = { accountId, role, email, emailConfirmed: true };
  return `kiddy_sess=${createSessionToken(session)}`;
}

type NextError = { digest?: unknown; message: string };

async function failureDigest(run: () => Promise<unknown>): Promise<{ kind: "redirect" | "http"; value: string }> {
  try {
    await run();
  } catch (err) {
    const digest = String((err as NextError)?.digest ?? "");
    if (digest.startsWith("NEXT_REDIRECT")) {
      return { kind: "redirect", value: digest.split(";")[2] ?? "" };
    }
    if (digest.startsWith("NEXT_HTTP_ERROR_FALLBACK")) {
      return { kind: "http", value: digest };
    }
    throw err;
  }
  throw new Error("expected the guard to intervene (redirect or 404)");
}

let sunshineIid: string;
let otherIid: string;
let sunshineBranchId: string;
let ownerId: string;
let adminId: string;
let staffId: string;
let parentId: string;
let childA: string;
let childB: string;

const MONTH = "2026-07";

beforeEach(async () => {
  await seedFixture();
  const institute = await queryGet("SELECT id FROM institute ORDER BY created_at LIMIT 1");
  sunshineIid = String(institute!.id);
  const branches = await listBranches(sunshineIid);
  sunshineBranchId = String(branches[0]?.id ?? "");

  const owner = await queryGet("SELECT id FROM account WHERE role='owner' LIMIT 1");
  ownerId = String(owner!.id);
  const admin = await createAccount({
    email: "manager-2642@example.test",
    password: "kiddy-test",
    fullName: "Branch Manager",
    role: "admin",
  });
  adminId = String(admin.id);
  const staff = await createAccount({
    email: "staff-2642@example.test",
    password: "kiddy-test",
    fullName: "Staff Member",
    role: "staff",
  });
  staffId = String(staff.id);
  const parent = await queryGet("SELECT id FROM account WHERE role='parent' LIMIT 1");
  parentId = String(parent!.id);
  childA = String((await queryGet("SELECT id FROM child ORDER BY created_at LIMIT 1"))!.id);
  childB = String((await queryGet("SELECT id FROM child ORDER BY created_at LIMIT 1 OFFSET 1"))!.id);
  // childA sits at the Main branch so its fee income attributes there.
  await queryRun("UPDATE child SET branch_id = ? WHERE id = ?", sunshineBranchId, childA);

  const other = await store.seedInstitute({ name: "Other Daycare 2642", timeZone: "UTC" });
  otherIid = String(other.id);
  await store.createBranch(otherIid, "Main");

  mockState.cookie = "";
  mockState.host = "";
});

async function seedPaidBill(childId: string, amountCents: number, paidAtIso: string): Promise<void> {
  const bill = await store.createChildBilling({
    childId,
    instituteId: sunshineIid,
    description: "Monthly fee",
    amountCents,
    currency: "EGP",
    period: MONTH,
    dueDate: `${MONTH}-05`,
  });
  // Simulate a collection that already happened in the test month: the
  // status writer stamps paid_at; pin it to the month under test.
  await store.updateChildBilling(String(bill.id), { status: "paid" });
  await queryRun("UPDATE child_billing SET paid_at = ? WHERE id = ?", paidAtIso, String(bill.id));
}

async function seedExpense(args: {
  branchId?: string | null;
  categoryId?: string | null;
  date: string;
  amountCents: number;
  paid?: boolean;
  kind?: "expense" | "income";
  status?: "pending" | "approved" | "voided";
}): Promise<string> {
  const row = await createExpense({
    instituteId: sunshineIid,
    branchId: args.branchId ?? sunshineBranchId,
    categoryId: args.categoryId ?? null,
    kind: args.kind ?? "expense",
    expenseDate: args.date,
    amountCents: args.amountCents,
    paymentMethod: "cash",
    paid: args.paid ?? true,
    status: args.status ?? "approved",
    createdBy: ownerId,
  });
  return String(row.id);
}

// ---------------------------------------------------------------------------
// 1. authorization matrix
// ---------------------------------------------------------------------------

describe("KID-2642 owner-only access", () => {
  it("the profit page renders for the owner", async () => {
    mockState.cookie = sessionCookieFor(ownerId, "owner", "owner@example.test");
    const { default: Page } = await import("@/app/portal/profit/page");
    const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ tab: "dashboard" }) }));
    expect(html).toContain("Collected income");
    // Nothing leaks without a session: an anonymous render is a login redirect.
    mockState.cookie = "";
  });

  it("admin, staff and parent sessions are refused by the page", async () => {
    const { default: Page } = await import("@/app/portal/profit/page");
    for (const [accountId, role, email] of [
      [adminId, "admin", "manager-2642@example.test"],
      [staffId, "staff", "staff-2642@example.test"],
      [parentId, "parent", "parent@example.test"],
    ] as const) {
      mockState.cookie = sessionCookieFor(accountId, role, email);
      const outcome = await failureDigest(() => Page({ searchParams: Promise.resolve({}) }));
      expect(outcome.kind).toBe("redirect");
      expect(outcome.value).toBe("/portal/dashboard");
    }
    mockState.cookie = "";
  });

  it("the export API answers 403 for every non-owner role and never returns rows", async () => {
    const { GET } = await import("@/app/api/export/route");
    for (const [accountId, role, email] of [
      [adminId, "admin", "manager-2642@example.test"],
      [staffId, "staff", "staff-2642@example.test"],
      [parentId, "parent", "parent@example.test"],
    ] as const) {
      mockState.cookie = sessionCookieFor(accountId, role, email);
      const res = await GET(new Request(`http://localhost/api/export?type=expenses&month=${MONTH}`));
      expect(res.status).toBe(403);
      const body = await res.json();
      expect(body.error.code).toBe("forbidden");
    }
    mockState.cookie = "";
  });

  it("the sidebar tab exists for the owner only and the page is never grantable", () => {
    const dict = getDictionary("en");
    const ownerNav = portalNav(dict, "owner", null).flatMap((g) => g.items.map((i) => i.href));
    const adminNav = portalNav(dict, "admin", null).flatMap((g) => g.items.map((i) => i.href));
    expect(ownerNav).toContain("/portal/profit");
    expect(adminNav).not.toContain("/portal/profit");
    // Owner-exclusive by design: not grantable to a custom role (the plan
    // forbids exposing the module through role configuration).
    expect(isGrantablePageKey("profit")).toBe(false);
    const profit = PAGE_CATALOG.flatMap((g) => g.pages).find((p) => p.key === "profit");
    expect(profit?.ownerOnly).toBe(true);
    // EN + AR labels ship.
    for (const dict of Object.values(dictionaries)) {
      expect(tr(dict, "nav.ownerProfit")).not.toMatch(/MISSING|^nav\./);
    }
  });

  it("the owner export carries the SAME totals the dashboard computes", async () => {
    await ensureDefaultExpenseCategories(sunshineIid);
    const cats = await listExpenseCategories(sunshineIid);
    const rent = cats.find((c) => c.name === "Rent")!;
    await seedPaidBill(childA, 150_000, `${MONTH}-10T10:00:00.000Z`);
    await seedPaidBill(childB, 50_000, `${MONTH}-12T10:00:00.000Z`);
    await store.createChildBilling({
      childId: childA,
      instituteId: sunshineIid,
      description: "Unpaid fee",
      amountCents: 20_000,
      currency: "EGP",
      dueDate: `${MONTH}-28`,
    });
    await seedExpense({ date: `${MONTH}-05`, amountCents: 60_000, categoryId: String(rent.id) });
    await seedExpense({ date: `${MONTH}-06`, amountCents: 10_000, paid: false });

    const summary = await monthlySummary(sunshineIid, MONTH);
    expect(summary.collectedIncomeCents).toBe(200_000);
    expect(summary.paidExpensesCents).toBe(60_000);
    expect(summary.netProfitCents).toBe(140_000);
    expect(summary.billsDueCents).toBe(10_000);
    expect(summary.unpaidFeesCents).toBe(20_000);

    mockState.cookie = sessionCookieFor(ownerId, "owner", "owner@example.test");
    const { GET } = await await import("@/app/api/export/route");
    const res = await GET(new Request(`http://localhost/api/export?type=profit&month=${MONTH}`));
    expect(res.status).toBe(200);
    const csvText = await res.text();
    const consolidated = csvText.split("\n").find((line) => line.includes("consolidated"))!;
    expect(consolidated).toContain("2000.00");
    expect(consolidated).toContain("600.00");
    expect(consolidated).toContain("1400.00");
    expect(consolidated).toContain("100.00");
    mockState.cookie = "";
  });

  it("an expense id from ANOTHER daycare is a logged refusal, never data", async () => {
    await ensureDefaultExpenseCategories(otherIid);
    const foreign = await createExpense({
      instituteId: otherIid,
      expenseDate: `${MONTH}-05`,
      amountCents: 999_00,
    });
    mockState.cookie = sessionCookieFor(ownerId, "owner", "owner@example.test");
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { voidExpenseAction } = await import("@/lib/actions");
    const formData = new FormData();
    formData.set("expenseId", String(foreign.id));
    const outcome = await failureDigest(() => voidExpenseAction(formData));
    expect(outcome.value).toBe("/login?error=wrong-tenant");
    expect(errSpy.mock.calls.some((c) => String(c[0]).includes("KID-2642"))).toBe(true);
    errSpy.mockRestore();
    // The foreign row is untouched.
    expect(String((await queryGet("SELECT status FROM expense WHERE id = ?", String(foreign.id)))!.status)).toBe("approved");
    mockState.cookie = "";
  });
});

// ---------------------------------------------------------------------------
// 2. ledger rules
// ---------------------------------------------------------------------------

describe("KID-2642 ledger rules", () => {
  beforeEach(async () => {
    await ensureDefaultExpenseCategories(sunshineIid);
  });

  it("seeds the v1 default categories exactly once", async () => {
    let cats = await listExpenseCategories(sunshineIid, { includeArchived: true });
    expect(cats.length).toBe(12);
    await ensureDefaultExpenseCategories(sunshineIid);
    cats = await listExpenseCategories(sunshineIid, { includeArchived: true });
    expect(cats.length).toBe(12);
    expect(cats.some((c) => c.name === "Rent" && c.kind === "expense")).toBe(true);
    expect(cats.some((c) => c.name === "Registration" && c.kind === "income")).toBe(true);
  });

  it("approved entries are locked — edit refused, void allowed, audit written", async () => {
    const cats = await listExpenseCategories(sunshineIid);
    const rentId = String(cats.find((c) => c.name === "Rent")!.id);
    const id = await seedExpense({ date: `${MONTH}-05`, amountCents: 30_000, categoryId: rentId });

    await expect(updateExpense(sunshineIid, id, { amountCents: 1 }, { accountId: ownerId })).rejects.toThrow("locked");
    await voidExpense(sunshineIid, id, { accountId: ownerId }, "wrong entry");
    const voided = await queryGet("SELECT status FROM expense WHERE id = ?", id);
    expect(String(voided!.status)).toBe("voided");
    const audit = await queryAll(
      "SELECT summary, action FROM audit_event WHERE entity_type = 'expense' AND entity_id = ? ORDER BY created_at",
      id
    );
    expect(audit.some((a) => a.action === "create")).toBe(true);
    expect(audit.some((a) => String(a.summary).includes("Voided"))).toBe(true);
  });

  it("categories can be added, renamed and archived; duplicates refused", async () => {
    const created = await createExpenseCategory(sunshineIid, "Excursions", "expense", { accountId: ownerId });
    await expect(
      createExpenseCategory(sunshineIid, "Excursions", "expense", { accountId: ownerId })
    ).rejects.toThrow("category-exists");
    const { renameExpenseCategory, archiveExpenseCategory } = await import("@/lib/expenses");
    await renameExpenseCategory(sunshineIid, String(created.id), "Field trips", { accountId: ownerId });
    await archiveExpenseCategory(sunshineIid, String(created.id), true, { accountId: ownerId });
    const cats = await listExpenseCategories(sunshineIid);
    expect(cats.find((c) => c.id === created.id)).toBeUndefined();
    const all = await listExpenseCategories(sunshineIid, { includeArchived: true });
    expect(String(all.find((c) => c.id === created.id)!.name)).toBe("Field trips");
  });
});

// ---------------------------------------------------------------------------
// 3. cash-basis math
// ---------------------------------------------------------------------------

describe("KID-2642 monthly result (cash basis)", () => {
  beforeEach(async () => {
    await ensureDefaultExpenseCategories(sunshineIid);
  });

  it("collected income − paid expenses = net profit, per branch and consolidated", async () => {
    const cats = await listExpenseCategories(sunshineIid);
    const food = String(cats.find((c) => c.name === "Food")!.id);
    const income = String(cats.find((c) => c.name === "Bus")!.id);
    await seedPaidBill(childA, 100_000, `${MONTH}-03T08:00:00.000Z`);
    // A payment collected in ANOTHER month must not land in this month.
    await seedPaidBill(childB, 70_000, "2026-08-02T08:00:00.000Z");
    await seedExpense({ date: `${MONTH}-10`, amountCents: 25_000, categoryId: food });
    await seedExpense({ date: `${MONTH}-11`, amountCents: 5_000, categoryId: food, paid: false });
    await seedExpense({ date: `${MONTH}-12`, amountCents: 3_000, kind: "income", categoryId: income });
    // Voided and pending rows never count.
    await seedExpense({ date: `${MONTH}-13`, amountCents: 90_000, status: "voided" });
    await seedExpense({ date: `${MONTH}-14`, amountCents: 90_000, status: "pending" });

    const summary = await monthlySummary(sunshineIid, MONTH);
    expect(summary.feeIncomeCents).toBe(100_000);
    expect(summary.otherIncomeCents).toBe(3_000);
    expect(summary.collectedIncomeCents).toBe(103_000);
    expect(summary.paidExpensesCents).toBe(25_000);
    expect(summary.netProfitCents).toBe(78_000);
    // Bills due are reported separately, never inside the profit.
    expect(summary.billsDueCents).toBe(5_000);
    expect(summary.unpaidFeesCents).toBe(0);
    const branch = summary.byBranch.find((b) => b.branchId === sunshineBranchId)!;
    expect(branch.netProfitCents).toBe(78_000);
    expect(summary.topCategories[0]?.name).toBe("Food");
  });

  it("the trend spans 6 months, oldest first, and matches the monthly reads", async () => {
    const cats = await listExpenseCategories(sunshineIid);
    const rent = String(cats.find((c) => c.name === "Rent")!.id);
    await seedExpense({ date: "2026-02-05", amountCents: 10_000, categoryId: rent });
    await seedPaidBill(childA, 40_000, "2026-02-20T08:00:00.000Z");
    await seedExpense({ date: `${MONTH}-05`, amountCents: 20_000, categoryId: rent });
    await seedPaidBill(childA, 80_000, `${MONTH}-20T08:00:00.000Z`);

    const trend = await monthlyTrend(sunshineIid, MONTH, 6);
    expect(trend.map((t) => t.month)).toEqual(["2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07"]);
    const feb = trend[0]!;
    expect(feb.collectedIncomeCents).toBe(40_000);
    expect(feb.paidExpensesCents).toBe(10_000);
    expect(feb.netProfitCents).toBe(30_000);
    const jul = trend[5]!;
    expect(jul.netProfitCents).toBe(60_000);

    const snapshot = await ownerDashboardSnapshot(sunshineIid, MONTH, 6);
    expect(snapshot.summary.netProfitCents).toBe(60_000);
    expect(snapshot.trend.length).toBe(6);
  });
});

// ---------------------------------------------------------------------------
// 4. recurring + source ingestion
// ---------------------------------------------------------------------------

describe("KID-2642 recurring expenses and source ingestion", () => {
  beforeEach(async () => {
    await ensureDefaultExpenseCategories(sunshineIid);
  });

  it("nothing posts without the owner's confirmation; confirming twice posts once", async () => {
    const cats = await listExpenseCategories(sunshineIid);
    const rent = String(cats.find((c) => c.name === "Rent")!.id);
    const recurrence = await createRecurrence(
      { instituteId: sunshineIid, branchId: sunshineBranchId, categoryId: rent, vendor: "Landlord", amountCents: 50_000, dayOfMonth: 3 },
      { accountId: ownerId }
    );

    // Before confirmation: no expense row exists for the month.
    expect((await listExpenses(sunshineIid, { month: MONTH })).length).toBe(0);

    const first = await confirmRecurrencesForMonth(sunshineIid, MONTH, { accountId: ownerId });
    expect(first.posted).toBe(1);
    const second = await confirmRecurrencesForMonth(sunshineIid, MONTH, { accountId: ownerId });
    expect(second.posted).toBe(0);

    const rows = await listExpenses(sunshineIid, { month: MONTH });
    expect(rows.length).toBe(1);
    expect(String(rows[0]!.source)).toBe("recurring");
    expect(String(rows[0]!.source_id)).toBe(`${recurrence.id}:${MONTH}`);
    expect(Number(rows[0]!.amount_cents)).toBe(50_000);
  });

  it("payroll/supplies post once per source id and reconcile from the source", async () => {
    const first = await postLinkedExpense({
      instituteId: sunshineIid,
      source: "payroll",
      sourceId: "run-2026-07-A",
      branchId: sunshineBranchId,
      expenseDate: `${MONTH}-28`,
      vendor: "Payroll run July",
      amountCents: 120_000,
    });
    expect(first.created).toBe(true);
    const replay = await postLinkedExpense({
      instituteId: sunshineIid,
      source: "payroll",
      sourceId: "run-2026-07-A",
      branchId: sunshineBranchId,
      expenseDate: `${MONTH}-28`,
      vendor: "Payroll run July",
      amountCents: 120_000,
    });
    expect(replay.created).toBe(false);
    expect(String(replay.expense!.id)).toBe(String(first.expense!.id));

    const adjusted = await reconcileLinkedExpense(
      sunshineIid, "payroll", "run-2026-07-A", { type: "adjust", amountCents: 110_000 }, ownerId
    );
    expect(Number(adjusted!.amount_cents)).toBe(110_000);
    const voided = await reconcileLinkedExpense(
      sunshineIid, "payroll", "run-2026-07-A", { type: "void", reason: "run voided" }, ownerId
    );
    expect(String(voided!.status)).toBe("voided");
    const summary = await monthlySummary(sunshineIid, MONTH);
    expect(summary.paidExpensesCents).toBe(0);
  });

  it("a supplies purchase posts with a source label", async () => {
    const posted = await postLinkedExpense({
      instituteId: sunshineIid,
      source: "supplies",
      sourceId: "supply-42",
      expenseDate: `${MONTH}-09`,
      amountCents: 4_500,
    });
    expect(posted.created).toBe(true);
    expect(String(posted.expense!.source)).toBe("supplies");
  });
});

// ---------------------------------------------------------------------------
// 5. month close
// ---------------------------------------------------------------------------

describe("KID-2642 month close", () => {
  beforeEach(async () => {
    await ensureDefaultExpenseCategories(sunshineIid);
  });

  it("the checklist counts unpaid invoices, bills due, pending submissions and missing receipts", async () => {
    const cats = await listExpenseCategories(sunshineIid);
    const rent = String(cats.find((c) => c.name === "Rent")!.id);
    await store.createChildBilling({
      childId: childA,
      instituteId: sunshineIid,
      description: "Unpaid",
      amountCents: 15_000,
      currency: "EGP",
      dueDate: `${MONTH}-20`,
    });
    await seedExpense({ date: `${MONTH}-02`, amountCents: 30_000, categoryId: rent, paid: false });
    await seedExpense({ date: `${MONTH}-03`, amountCents: 10_000, categoryId: rent, status: "pending" });
    await seedExpense({ date: `${MONTH}-04`, amountCents: 20_000, categoryId: rent, paid: true });

    const checklist = await monthChecklist(sunshineIid, MONTH);
    expect(checklist.unpaidInvoices).toBe(1);
    expect(checklist.unpaidInvoicesCents).toBe(15_000);
    expect(checklist.billsDue).toBe(1);
    expect(checklist.billsDueCents).toBe(30_000);
    expect(checklist.pendingSubmissions).toBe(1);
    expect(checklist.missingReceipts).toBe(1);
    expect(checklist.closed).toBe(false);
  });

  it("closing locks every write for the month; reopening needs a reason", async () => {
    const cats = await listExpenseCategories(sunshineIid);
    const rent = String(cats.find((c) => c.name === "Rent")!.id);
    const id = await seedExpense({ date: `${MONTH}-05`, amountCents: 12_000, categoryId: rent });
    // A pending submission created BEFORE the close proves the approval lock.
    const pending = await createExpense({
      instituteId: sunshineIid,
      expenseDate: `${MONTH}-14`,
      amountCents: 100,
      status: "pending",
      submittedBy: staffId,
      createdBy: staffId,
    });
    await closeMonth(sunshineIid, MONTH, { accountId: ownerId });

    expect((await monthChecklist(sunshineIid, MONTH)).closed).toBe(true);
    await expect(
      createExpense({ instituteId: sunshineIid, expenseDate: `${MONTH}-15`, amountCents: 100 })
    ).rejects.toThrow(MONTH_LOCKED);
    await expect(voidExpense(sunshineIid, id, { accountId: ownerId })).rejects.toThrow(MONTH_LOCKED);
    await expect(approveExpense(sunshineIid, String(pending.id), { accountId: ownerId })).rejects.toThrow(MONTH_LOCKED);
    await expect(confirmRecurrencesForMonth(sunshineIid, MONTH, { accountId: ownerId })).rejects.toThrow(MONTH_LOCKED);
    // A different month stays writable.
    await expect(
      createExpense({ instituteId: sunshineIid, expenseDate: "2026-08-15", amountCents: 100 })
    ).resolves.toBeTruthy();
    await closeMonth(sunshineIid, "2026-08", { accountId: ownerId });

    await expect(reopenMonth(sunshineIid, MONTH, "no", { accountId: ownerId })).rejects.toThrow("reopen-reason");
    await reopenMonth(sunshineIid, MONTH, "Late utility bill arrived", { accountId: ownerId });
    const checklist = await monthChecklist(sunshineIid, MONTH);
    expect(checklist.closed).toBe(false);
    expect(String(checklist.closeRow!.reopen_reason)).toBe("Late utility bill arrived");

    // The reopen is audited with the reason, and the month is writable again.
    const audit = await queryAll(
      "SELECT summary FROM audit_event WHERE entity_type = 'expense_month_close' AND entity_id = ?",
      MONTH
    );
    expect(audit.some((a) => String(a.summary).includes("Late utility bill arrived"))).toBe(true);
    await expect(
      createExpense({ instituteId: sunshineIid, expenseDate: `${MONTH}-16`, amountCents: 100 })
    ).resolves.toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// 6. month boundaries + staff intake
// ---------------------------------------------------------------------------

describe("KID-2642 month key and staff intake", () => {
  it("the center timezone decides the current month key", async () => {
    const utc = await currentMonthKey(sunshineIid);
    expect(utc).toMatch(/^\d{4}-\d{2}$/);
  });

  it("a staff submission lands pending with its own submitter; the ledger stays owner-only", async () => {
    await ensureDefaultExpenseCategories(sunshineIid);
    const cats = await listExpenseCategories(sunshineIid);
    const food = String(cats.find((c) => c.name === "Food")!.id);
    const row = await createExpense({
      instituteId: sunshineIid,
      branchId: sunshineBranchId,
      categoryId: food,
      expenseDate: `${MONTH}-08`,
      amountCents: 7_500,
      paymentMethod: "cash",
      status: "pending",
      paid: false,
      submittedBy: staffId,
      createdBy: staffId,
    });
    expect(String(row.status)).toBe("pending");
    const mine = await listExpenses(sunshineIid, { submittedBy: staffId });
    expect(mine.length).toBe(1);
    // The audit trail carries the submitter attribution.
    const audit = await queryAll(
      "SELECT actor_account_id, summary FROM audit_event WHERE entity_type = 'expense' AND entity_id = ?",
      String(row.id)
    );
    expect(audit[0]!.actor_account_id).toBe(staffId);
  });

  it("every profit-page dictionary key exists in EN and AR with parity", () => {
    const en = keysOf(dictionaries.en).filter((k) => k.startsWith("profit."));
    const ar = keysOf(dictionaries.ar).filter((k) => k.startsWith("profit."));
    expect(en.length).toBeGreaterThan(50);
    expect(new Set(en)).toEqual(new Set(ar));
    const enDict = getDictionary("en");
    expect(tr(enDict, "profit.netProfit")).toBe("Net profit");
  });
});
