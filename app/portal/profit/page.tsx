// KID-2642: the OWNER PROFIT VIEW — the daycare owner's one place for the
// expense ledger and the monthly net result across every branch.
//
// Owner-only on BOTH surfaces (the KID-246 pattern): the sidebar tab renders
// for the exact owner role only, and this page re-checks the session so a
// direct URL visit by any other role is refused — the tab and the route can
// never drift apart. This is deliberately NOT a grantable custom role; the
// plan forbids exposing it through role configuration (lib/permissions.ts
// keeps the page in OWNER_EXCLUSIVE_PAGES).
//
// Tabs: Dashboard (monthly cards, per-branch result, trend, top categories),
// Ledger (CRUD + approval + categories), Recurring (monthly confirmations —
// nothing posts without the owner's one action) and Month close (checklist,
// lock, reopen-with-reason). Exports ride /api/export (CSV / Excel / PDF),
// which re-checks the same owner gate.

import Link from "next/link";
import { redirect } from "next/navigation";
import { requireSession } from "@/lib/require";
import { isOwnerRole } from "@/lib/role";
import { resolveTenantInstituteId } from "@/lib/tenant";
import { i18nForAccount } from "@/lib/i18n-session";
import { tr, type Dict } from "@/lib/i18n";
import { getInstitute } from "@/lib/store";
import { DEFAULT_CURRENCY, normalizeCurrency } from "@/lib/currency";
import { signedUrlsForRefs } from "@/lib/storage";
import { recordToolUsage } from "@/lib/tool-usage";
import ExportLink from "@/components/ExportLink";
import {
  currentMonthKey,
  ensureDefaultExpenseCategories,
  listBranches,
  listExpenseCategories,
  listExpenses,
  listRecurrences,
  monthChecklist,
  monthlySummary,
  monthlyTrend,
  ownerDashboardSnapshot,
  recurrencesDueForMonth,
  type MonthSummary,
} from "@/lib/expenses";
import {
  approveExpenseAction,
  archiveExpenseCategoryAction,
  closeMonthAction,
  confirmRecurrencesAction,
  createExpenseAction,
  createExpenseCategoryAction,
  createRecurrenceAction,
  reopenMonthAction,
  updateRecurrenceAction,
  renameExpenseCategoryAction,
  updateExpenseAction,
  voidExpenseAction,
} from "@/lib/actions";

export const dynamic = "force-dynamic";

const TABS = ["dashboard", "ledger", "recurring", "close"] as const;
type Tab = (typeof TABS)[number];

function money(centsValue: number, currency: string): string {
  return `${currency} ${(Number(centsValue ?? 0) / 100).toFixed(2)}`;
}

const STATUS_TONE: Record<string, string> = {
  pending: "badge-amber",
  approved: "badge-green",
  voided: "badge-gray",
};

const SOURCE_KEY: Record<string, string> = {
  manual: "profit.sourceManual",
  payroll: "profit.sourcePayroll",
  supplies: "profit.sourceSupplies",
  recurring: "profit.sourceRecurring",
};

const ERROR_KEY: Record<string, string> = {
  "month-locked": "profit.errMonthLocked",
  locked: "profit.errLocked",
  "not-pending": "profit.errNotPending",
  "already-void": "profit.errAlreadyVoid",
  "already-closed": "profit.errAlreadyClosed",
  "not-closed": "profit.errNotClosed",
  "reopen-reason": "profit.errReopenReason",
  "category-name": "profit.errCategoryName",
  "category-kind": "profit.errCategoryName",
  "category-exists": "profit.errCategoryExists",
  "recurrence-day": "profit.errRecurrenceDay",
  "expense-date": "profit.errExpense",
  "expense-amount": "profit.errExpense",
  "expense-kind": "profit.errExpense",
  "expense-method": "profit.errExpense",
  "expense-category": "profit.errExpense",
  "expense-branch": "profit.errExpense",
  "not-found": "profit.errExpense",
  receiptType: "profit.errReceiptType",
  receiptSize: "profit.errReceiptSize",
  receiptUpload: "profit.errReceiptUpload",
};

function savedMessage(saved: string, dict: Dict, month: string): string {
  switch (saved) {
    case "expense": return tr(dict, "profit.savedExpense");
    case "approved": return tr(dict, "profit.savedApproved");
    case "voided": return tr(dict, "profit.savedVoided");
    case "category": return tr(dict, "profit.savedCategory");
    case "recurrence": return tr(dict, "profit.savedRecurrence");
    case "confirmed": return tr(dict, "profit.savedConfirmed", { month });
    case "closed": return tr(dict, "profit.savedClosed", { month });
    case "reopened": return tr(dict, "profit.savedReopened", { month });
    default: return "";
  }
}

const inputStyle = { padding: "6px 8px", border: "1px solid var(--color-border)", borderRadius: 6, width: "100%" } as const;
const cellStyle = { padding: 8 } as const;

function MonthPicker({ month, dict }: { month: string; dict: Dict }) {
  return (
    <form method="get" className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
      <label className="label" htmlFor="profit-month">{tr(dict, "profit.month")}</label>
      <input id="profit-month" type="month" name="month" defaultValue={month} style={{ ...inputStyle, width: 180 }} />
      <button className="btn btn-ghost small" type="submit">{tr(dict, "finance.apply")}</button>
    </form>
  );
}

export default async function OwnerProfitPage(props: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const searchParams = (await props.searchParams) ?? {};
  const session = await requireSession();
  if (!isOwnerRole(session.role)) {
    // Admins, staff and parents render the portal; nothing here is theirs to
    // see — a redirect is a quiet refusal (the account-billing pattern).
    redirect("/portal/dashboard");
  }
  const { dict, dir } = await i18nForAccount(session.accountId);
  const instituteId = await resolveTenantInstituteId();
  if (!instituteId) {
    return <p className="muted">{tr(dict, "profit.noInstitute")}</p>;
  }
  await recordToolUsage({ instituteId: String(instituteId), accountId: session.accountId, toolKey: "profit", source: "portal", metadata: null });

  await ensureDefaultExpenseCategories(String(instituteId));
  const tab: Tab = TABS.includes((searchParams.tab ?? "") as Tab) ? ((searchParams.tab ?? "") as Tab) : "dashboard";
  const monthParam = typeof searchParams.month === "string" ? searchParams.month.trim() : "";
  const month = /^\d{4}-\d{2}$/.test(monthParam) ? monthParam : await currentMonthKey(String(instituteId));
  const back = `/portal/profit?tab=${tab}&month=${month}`;

  const center = await getInstitute(String(instituteId));
  const currency = normalizeCurrency(center?.default_currency, DEFAULT_CURRENCY);
  const branches = await listBranches(String(instituteId));
  const categories = await listExpenseCategories(String(instituteId), { includeArchived: true });
  const activeCategories = categories.filter((c) => !Number(c.archived));
  const expenseCategories = activeCategories.filter((c) => String(c.kind) !== "income");

  const errorParam = typeof searchParams.error === "string" ? searchParams.error : "";
  const savedParam = typeof searchParams.saved === "string" ? searchParams.saved : "";
  const banner = ERROR_KEY[errorParam]
    ? { tone: "banner-error", text: tr(dict, ERROR_KEY[errorParam]) }
    : savedParam
      ? { tone: "banner-success", text: savedMessage(savedParam, dict, month) }
      : null;

  const align = dir === "rtl" ? "right" : "left";

  // ---- shared data -------------------------------------------------------
  let summary: MonthSummary | null = null;
  let trend: Awaited<ReturnType<typeof monthlyTrend>> = [];
  let expenses: Awaited<ReturnType<typeof listExpenses>> = [];
  let checklist: Awaited<ReturnType<typeof monthChecklist>> | null = null;
  let dueRecurrences: Awaited<ReturnType<typeof recurrencesDueForMonth>> = [];
  let recurrences: Awaited<ReturnType<typeof listRecurrences>> = [];
  let receiptUrls = new Map<string, string | null>();

  if (tab === "dashboard") {
    const snapshot = await ownerDashboardSnapshot(String(instituteId), month, 6);
    summary = snapshot.summary;
    trend = snapshot.trend;
  } else if (tab === "ledger") {
    const statusFilter = typeof searchParams.status === "string" ? searchParams.status : "";
    const branchFilter = typeof searchParams.branch === "string" ? searchParams.branch : "";
    const categoryFilter = typeof searchParams.category === "string" ? searchParams.category : "";
    expenses = await listExpenses(String(instituteId), {
      month,
      status: statusFilter || undefined,
      branchId: branchFilter || undefined,
      categoryId: categoryFilter || undefined,
    });
    const refs = expenses.map((e) => String(e.receipt_ref ?? "")).filter(Boolean);
    receiptUrls = refs.length ? await signedUrlsForRefs(refs) : new Map();
  } else if (tab === "recurring") {
    recurrences = await listRecurrences(String(instituteId), true);
    dueRecurrences = await recurrencesDueForMonth(String(instituteId), month);
  } else if (tab === "close") {
    checklist = await monthChecklist(String(instituteId), month);
  }

  const badge = (key: string) => (
    <span className={`badge ${STATUS_TONE[key] ?? "badge-gray"}`}>{tr(dict, key === "pending" ? "profit.statusPending" : key === "approved" ? "profit.statusApproved" : "profit.statusVoided")}</span>
  );

  return (
    <div>
      <h1 className="title">{tr(dict, "nav.ownerProfit")}</h1>
      <p className="subtitle">{tr(dict, "profit.subtitle", { currency })}</p>
      <p className="small muted">{tr(dict, "profit.ownerOnlyNote")}</p>

      {banner && (
        <div className={`card mb-4 ${banner.tone}`} role="status">
          {banner.text}
        </div>
      )}

      <div className="row" style={{ gap: 6, flexWrap: "wrap", marginBottom: 12, borderBottom: "2px solid var(--color-border)" }}>
        {TABS.map((t) => (
          <Link
            key={t}
            href={`/portal/profit?tab=${t}&month=${month}`}
            className={`btn ${tab === t ? "btn-primary" : "btn-ghost"} small`}
            style={{ textDecoration: "none", borderRadius: 0, borderBottom: tab === t ? "3px solid var(--brand-primary)" : "3px solid transparent" }}
          >
            {tr(dict, t === "dashboard" ? "profit.tabDashboard" : t === "ledger" ? "profit.tabLedger" : t === "recurring" ? "profit.tabRecurring" : "profit.tabClose")}
          </Link>
        ))}
      </div>

      <div style={{ marginBottom: 16 }}>
        <MonthPicker month={month} dict={dict} />
      </div>

      {tab === "dashboard" && summary && (
        <div>
          <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 12, marginBottom: 16 }}>
            <div className="card col" style={{ minWidth: 180 }}>
              <span className="label">{tr(dict, "profit.collectedIncome")}</span>
              <strong style={{ fontSize: 20 }}>{money(summary.collectedIncomeCents, currency)}</strong>
              <span className="small muted">{tr(dict, "profit.collectedIncomeHint", { month })}</span>
            </div>
            <div className="card col" style={{ minWidth: 180 }}>
              <span className="label">{tr(dict, "profit.paidExpenses")}</span>
              <strong style={{ fontSize: 20 }}>{money(summary.paidExpensesCents, currency)}</strong>
              <span className="small muted">{tr(dict, "profit.month")}: {month}</span>
            </div>
            <div className="card col" style={{ minWidth: 180 }}>
              <span className="label">{tr(dict, "profit.netProfit")}</span>
              <strong style={{ fontSize: 20, color: summary.netProfitCents >= 0 ? "var(--brand-accent, #10B981)" : "#dc2626" }}>
                {money(summary.netProfitCents, currency)}
              </strong>
              <span className="small muted">{tr(dict, "profit.cashBasis")} — {tr(dict, "profit.netProfitHint")}</span>
            </div>
            <div className="card col" style={{ minWidth: 180 }}>
              <span className="label">{tr(dict, "profit.unpaidFees")}</span>
              <strong style={{ fontSize: 20 }}>{money(summary.unpaidFeesCents, currency)}</strong>
              <span className="small muted">{summary.unpaidFeesCount}</span>
            </div>
            <div className="card col" style={{ minWidth: 180 }}>
              <span className="label">{tr(dict, "profit.billsDueAllMonths")}</span>
              <strong style={{ fontSize: 20 }}>{money(summary.billsDueCents, currency)}</strong>
              <span className="small muted">{tr(dict, "profit.billsDue")}: {summary.billsDueCount}</span>
            </div>
          </div>

          <div className="card mb-4">
            <h2 className="label" style={{ marginBottom: 8 }}>{tr(dict, "profit.byBranch")}</h2>
            <table className="data table-wide" style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  <th className="label" style={{ textAlign: align, ...cellStyle }}>{tr(dict, "profit.branch")}</th>
                  <th className="label" style={{ textAlign: align, ...cellStyle }}>{tr(dict, "profit.income")}</th>
                  <th className="label" style={{ textAlign: align, ...cellStyle }}>{tr(dict, "profit.expenses")}</th>
                  <th className="label" style={{ textAlign: align, ...cellStyle }}>{tr(dict, "profit.profit")}</th>
                  <th className="label" style={{ textAlign: align, ...cellStyle }}>{tr(dict, "profit.billsDue")}</th>
                </tr>
              </thead>
              <tbody>
                {summary.byBranch.map((b) => (
                  <tr key={b.branchId || "unassigned"} style={{ borderTop: "1px solid var(--color-border)" }}>
                    <td className="small" data-label={tr(dict, "profit.branch")} style={cellStyle}>
                      {b.branchName || tr(dict, "profit.filterAll")}
                    </td>
                    <td className="small" data-label={tr(dict, "profit.income")} style={cellStyle}>{money(b.collectedIncomeCents, currency)}</td>
                    <td className="small" data-label={tr(dict, "profit.expenses")} style={cellStyle}>{money(b.paidExpensesCents, currency)}</td>
                    <td className="small" data-label={tr(dict, "profit.profit")} style={cellStyle}><strong>{money(b.netProfitCents, currency)}</strong></td>
                    <td className="small" data-label={tr(dict, "profit.billsDue")} style={cellStyle}>{money(b.billsDueCents, currency)}</td>
                  </tr>
                ))}
                <tr style={{ borderTop: "2px solid var(--color-border)" }}>
                  <td className="small" style={cellStyle}><strong>{tr(dict, "profit.byBranch")}</strong></td>
                  <td className="small" style={cellStyle}><strong>{money(summary.collectedIncomeCents, currency)}</strong></td>
                  <td className="small" style={cellStyle}><strong>{money(summary.paidExpensesCents, currency)}</strong></td>
                  <td className="small" style={cellStyle}><strong>{money(summary.netProfitCents, currency)}</strong></td>
                  <td className="small" style={cellStyle}><strong>{money(summary.billsDueCents, currency)}</strong></td>
                </tr>
              </tbody>
            </table>
          </div>

          <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: 12 }}>
            <div className="card mb-4">
              <h2 className="label" style={{ marginBottom: 8 }}>{tr(dict, "profit.trend")}</h2>
              <table className="data" style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead>
                  <tr>
                    <th className="label" style={{ textAlign: align, ...cellStyle }}>{tr(dict, "profit.month")}</th>
                    <th className="label" style={{ textAlign: align, ...cellStyle }}>{tr(dict, "profit.income")}</th>
                    <th className="label" style={{ textAlign: align, ...cellStyle }}>{tr(dict, "profit.expenses")}</th>
                    <th className="label" style={{ textAlign: align, ...cellStyle }}>{tr(dict, "profit.profit")}</th>
                  </tr>
                </thead>
                <tbody>
                  {trend.map((p) => (
                    <tr key={p.month} style={{ borderTop: "1px solid var(--color-border)" }}>
                      <td className="small" style={cellStyle}>{p.month}</td>
                      <td className="small" style={cellStyle}>{money(p.collectedIncomeCents, currency)}</td>
                      <td className="small" style={cellStyle}>{money(p.paidExpensesCents, currency)}</td>
                      <td className="small" style={cellStyle}>{money(p.netProfitCents, currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="card mb-4">
              <h2 className="label" style={{ marginBottom: 8 }}>{tr(dict, "profit.topCategories")}</h2>
              {summary.topCategories.length === 0 ? (
                <p className="small muted">{tr(dict, "profit.noData")}</p>
              ) : (
                <ul style={{ margin: 0, paddingLeft: 18 }}>
                  {summary.topCategories.map((c) => (
                    <li key={c.categoryId || c.name} className="small" style={{ marginBottom: 6 }}>
                      {c.name} — <strong>{money(c.cents, currency)}</strong>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            <ExportLink className="btn btn-ghost small" href={`/api/export?type=profit&month=${month}&format=pdf`}>{tr(dict, "profit.exportProfitPdf")}</ExportLink>
            <ExportLink className="btn btn-ghost small" href={`/api/export?type=profit&month=${month}`}>{tr(dict, "profit.exportProfitCsv")}</ExportLink>
            <ExportLink className="btn btn-ghost small" href={`/api/export?type=expenses&month=${month}`}>{tr(dict, "profit.exportExpensesCsv")}</ExportLink>
            <ExportLink className="btn btn-ghost small" href={`/api/export?type=expenses&month=${month}&format=xlsx`}>{tr(dict, "profit.exportExpensesXlsx")}</ExportLink>
          </div>
        </div>
      )}

      {tab === "ledger" && (
        <div>
          <details className="card mb-4">
            <summary className="label">{tr(dict, "profit.addExpense")}</summary>
            <form action={createExpenseAction} className="col" style={{ gap: 10, marginTop: 10 }}>
              <input type="hidden" name="back" value={back} />
              <input type="hidden" name="kind" value="expense" />
              <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 10 }}>
                <label className="col small">{tr(dict, "profit.date")}
                  <input type="date" name="expenseDate" required defaultValue={`${month}-01`} style={inputStyle} />
                </label>
                <label className="col small">{tr(dict, "profit.branch")}
                  <select name="branchId" style={inputStyle}>
                    {branches.map((b) => <option key={String(b.id)} value={String(b.id)}>{String(b.name)}</option>)}
                  </select>
                </label>
                <label className="col small">{tr(dict, "profit.category")}
                  <select name="categoryId" style={inputStyle}>
                    {expenseCategories.map((c) => <option key={String(c.id)} value={String(c.id)}>{String(c.name)}</option>)}
                  </select>
                </label>
                <label className="col small">{tr(dict, "profit.vendor")}
                  <input name="vendor" maxLength={200} style={inputStyle} />
                </label>
                <label className="col small">{tr(dict, "profit.amount")}
                  <input name="amount" inputMode="decimal" required style={inputStyle} />
                </label>
                <label className="col small">{tr(dict, "profit.vat")}
                  <input name="vat" inputMode="decimal" style={inputStyle} />
                </label>
                <label className="col small">{tr(dict, "profit.paidFrom")}
                  <select name="paymentMethod" style={inputStyle}>
                    <option value="cash">{tr(dict, "profit.methodCash")}</option>
                    <option value="bank">{tr(dict, "profit.methodBank")}</option>
                    <option value="wallet">{tr(dict, "profit.methodWallet")}</option>
                  </select>
                </label>
                <label className="col small">{tr(dict, "profit.paid")}
                  <select name="paid" style={inputStyle}>
                    <option value="1">{tr(dict, "profit.paid")}</option>
                    <option value="0">{tr(dict, "profit.unpaid")}</option>
                  </select>
                </label>
                <label className="col small">{tr(dict, "profit.receipt")}
                  <input type="file" name="receipt" accept="image/png,image/jpeg,application/pdf" style={inputStyle} />
                </label>
              </div>
              <label className="col small">{tr(dict, "profit.note")}
                <input name="note" maxLength={1000} style={inputStyle} />
              </label>
              <div><button className="btn btn-primary small" type="submit">{tr(dict, "profit.save")}</button></div>
            </form>
          </details>

          <div className="card mb-4">
            <form method="get" className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <input type="hidden" name="tab" value="ledger" />
              <input type="hidden" name="month" value={month} />
              <label className="small">{tr(dict, "profit.filterStatus")}
                <select name="status" defaultValue={typeof searchParams.status === "string" ? searchParams.status : ""} style={{ ...inputStyle, width: "auto" }}>
                  <option value="">{tr(dict, "profit.filterAll")}</option>
                  <option value="pending">{tr(dict, "profit.statusPending")}</option>
                  <option value="approved">{tr(dict, "profit.statusApproved")}</option>
                  <option value="voided">{tr(dict, "profit.statusVoided")}</option>
                </select>
              </label>
              <label className="small">{tr(dict, "profit.filterBranch")}
                <select name="branch" defaultValue={typeof searchParams.branch === "string" ? searchParams.branch : ""} style={{ ...inputStyle, width: "auto" }}>
                  <option value="">{tr(dict, "profit.filterAll")}</option>
                  {branches.map((b) => <option key={String(b.id)} value={String(b.id)}>{String(b.name)}</option>)}
                </select>
              </label>
              <label className="small">{tr(dict, "profit.filterCategory")}
                <select name="category" defaultValue={typeof searchParams.category === "string" ? searchParams.category : ""} style={{ ...inputStyle, width: "auto" }}>
                  <option value="">{tr(dict, "profit.filterAll")}</option>
                  {categories.map((c) => <option key={String(c.id)} value={String(c.id)}>{String(c.name)}{Number(c.archived) ? ` (${tr(dict, "profit.archivedTag")})` : ""}</option>)}
                </select>
              </label>
              <button className="btn btn-ghost small" type="submit">{tr(dict, "finance.apply")}</button>
            </form>
          </div>

          {expenses.length === 0 ? (
            <div className="card mb-4">{tr(dict, "profit.noExpenses")}</div>
          ) : (
            <table className="card table-wide" style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  <th className="label" style={{ textAlign: align, ...cellStyle }}>{tr(dict, "profit.date")}</th>
                  <th className="label" style={{ textAlign: align, ...cellStyle }}>{tr(dict, "profit.branch")}</th>
                  <th className="label" style={{ textAlign: align, ...cellStyle }}>{tr(dict, "profit.category")}</th>
                  <th className="label" style={{ textAlign: align, ...cellStyle }}>{tr(dict, "profit.vendor")}</th>
                  <th className="label" style={{ textAlign: align, ...cellStyle }}>{tr(dict, "profit.amount")}</th>
                  <th className="label" style={{ textAlign: align, ...cellStyle }}>{tr(dict, "profit.paidFrom")}</th>
                  <th className="label" style={{ textAlign: align, ...cellStyle }}>{tr(dict, "profit.status")}</th>
                  <th className="label" style={{ textAlign: align, ...cellStyle }}>{tr(dict, "profit.source")}</th>
                  <th className="label" style={{ textAlign: align, ...cellStyle }}>{tr(dict, "profit.receipt")}</th>
                  <th className="label" style={{ textAlign: align, ...cellStyle }}></th>
                </tr>
              </thead>
              <tbody>
                {expenses.map((e) => {
                  const id = String(e.id);
                  const status = String(e.status);
                  const receiptUrl = e.receipt_ref ? receiptUrls.get(String(e.receipt_ref)) ?? null : null;
                  return (
                    <tr key={id} style={{ borderTop: "1px solid var(--color-border)" }}>
                      <td className="small" data-label={tr(dict, "profit.date")} style={cellStyle}>{String(e.expense_date)}{Number(e.paid) ? "" : ` · ${tr(dict, "profit.unpaid")}`}</td>
                      <td className="small" data-label={tr(dict, "profit.branch")} style={cellStyle}>{String(e.branch_name ?? "—")}</td>
                      <td className="small" data-label={tr(dict, "profit.category")} style={cellStyle}>{String(e.category_name ?? "—")}</td>
                      <td className="small" data-label={tr(dict, "profit.vendor")} style={cellStyle}>{String(e.vendor ?? "—")}</td>
                      <td className="small" data-label={tr(dict, "profit.amount")} style={cellStyle}><strong>{money(Number(e.amount_cents), String(e.currency ?? currency))}</strong>{Number(e.vat_cents) > 0 ? <div className="small muted">VAT {money(Number(e.vat_cents), String(e.currency ?? currency))}</div> : null}</td>
                      <td className="small" data-label={tr(dict, "profit.paidFrom")} style={cellStyle}>{tr(dict, e.payment_method === "bank" ? "profit.methodBank" : e.payment_method === "wallet" ? "profit.methodWallet" : "profit.methodCash")}</td>
                      <td className="small" data-label={tr(dict, "profit.status")} style={cellStyle}>{badge(status)}</td>
                      <td className="small" data-label={tr(dict, "profit.source")} style={cellStyle}>{tr(dict, SOURCE_KEY[String(e.source)] ?? "profit.sourceManual")}</td>
                      <td className="small" data-label={tr(dict, "profit.receipt")} style={cellStyle}>
                        {receiptUrl ? <a className="small" href={receiptUrl} target="_blank" rel="noreferrer">{tr(dict, "profit.receiptView")}</a> : tr(dict, "profit.receiptNone")}
                      </td>
                      <td className="small" style={cellStyle}>
                        <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                          {status === "pending" && (
                            <>
                              <form action={approveExpenseAction}>
                                <input type="hidden" name="expenseId" value={id} />
                                <input type="hidden" name="back" value={back} />
                                <button className="btn btn-primary small" type="submit">{tr(dict, "profit.approve")}</button>
                              </form>
                              <details>
                                <summary className="small" style={{ cursor: "pointer" }}>{tr(dict, "profit.editExpense")}</summary>
                                <form action={updateExpenseAction} className="col" style={{ gap: 8, marginTop: 8, minWidth: 260 }}>
                                  <input type="hidden" name="expenseId" value={id} />
                                  <input type="hidden" name="back" value={back} />
                                  <label className="col small">{tr(dict, "profit.date")}
                                    <input type="date" name="expenseDate" defaultValue={String(e.expense_date)} required style={inputStyle} />
                                  </label>
                                  <label className="col small">{tr(dict, "profit.branch")}
                                    <select name="branchId" defaultValue={String(e.branch_id ?? "")} style={inputStyle}>
                                      {branches.map((b) => <option key={String(b.id)} value={String(b.id)}>{String(b.name)}</option>)}
                                    </select>
                                  </label>
                                  <label className="col small">{tr(dict, "profit.category")}
                                    <select name="categoryId" defaultValue={String(e.category_id ?? "")} style={inputStyle}>
                                      {expenseCategories.map((c) => <option key={String(c.id)} value={String(c.id)}>{String(c.name)}</option>)}
                                    </select>
                                  </label>
                                  <label className="col small">{tr(dict, "profit.vendor")}
                                    <input name="vendor" defaultValue={String(e.vendor ?? "")} maxLength={200} style={inputStyle} />
                                  </label>
                                  <label className="col small">{tr(dict, "profit.amount")}
                                    <input name="amount" inputMode="decimal" defaultValue={(Number(e.amount_cents) / 100).toFixed(2)} required style={inputStyle} />
                                  </label>
                                  <label className="col small">{tr(dict, "profit.paidFrom")}
                                    <select name="paymentMethod" defaultValue={String(e.payment_method)} style={inputStyle}>
                                      <option value="cash">{tr(dict, "profit.methodCash")}</option>
                                      <option value="bank">{tr(dict, "profit.methodBank")}</option>
                                      <option value="wallet">{tr(dict, "profit.methodWallet")}</option>
                                    </select>
                                  </label>
                                  <label className="col small">{tr(dict, "profit.paid")}
                                    <select name="paid" defaultValue={Number(e.paid) ? "1" : "0"} style={inputStyle}>
                                      <option value="1">{tr(dict, "profit.paid")}</option>
                                      <option value="0">{tr(dict, "profit.unpaid")}</option>
                                    </select>
                                  </label>
                                  <label className="col small">{tr(dict, "profit.note")}
                                    <input name="note" defaultValue={String(e.note ?? "")} maxLength={1000} style={inputStyle} />
                                  </label>
                                  <div><button className="btn btn-primary small" type="submit">{tr(dict, "profit.save")}</button></div>
                                </form>
                              </details>
                            </>
                          )}
                          {status !== "voided" && (
                            <form action={voidExpenseAction} className="row" style={{ gap: 4 }}>
                              <input type="hidden" name="expenseId" value={id} />
                              <input type="hidden" name="back" value={back} />
                              <input name="reason" placeholder={tr(dict, "profit.voidReason")} maxLength={200} style={{ ...inputStyle, width: 140 }} />
                              <button className="btn btn-danger small" type="submit">{tr(dict, "profit.void")}</button>
                            </form>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}

          <details className="card mb-4">
            <summary className="label">{tr(dict, "profit.categories")}</summary>
            <div className="col" style={{ gap: 10, marginTop: 10 }}>
              <form action={createExpenseCategoryAction} className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                <input type="hidden" name="back" value={back} />
                <input name="name" placeholder={tr(dict, "profit.categoryName")} maxLength={80} required style={{ ...inputStyle, width: 220 }} />
                <select name="kind" style={{ ...inputStyle, width: "auto" }}>
                  <option value="expense">{tr(dict, "profit.kindExpense")}</option>
                  <option value="income">{tr(dict, "profit.kindIncome")}</option>
                </select>
                <button className="btn btn-primary small" type="submit">{tr(dict, "profit.addCategory")}</button>
              </form>
              <table className="data" style={{ width: "100%", borderCollapse: "collapse" }}>
                <tbody>
                  {categories.map((c) => (
                    <tr key={String(c.id)} style={{ borderTop: "1px solid var(--color-border)" }}>
                      <td className="small" style={cellStyle}>
                        {String(c.name)}{" "}
                        <span className="badge badge-gray">{tr(dict, String(c.kind) === "income" ? "profit.kindIncome" : "profit.kindExpense")}</span>
                        {Number(c.archived) ? <span className="badge badge-gray">{tr(dict, "profit.archivedTag")}</span> : null}
                      </td>
                      <td style={{ ...cellStyle, textAlign: align }}>
                        <div className="row" style={{ gap: 6, flexWrap: "wrap", justifyContent: dir === "rtl" ? "flex-start" : "flex-end" }}>
                          <form action={renameExpenseCategoryAction} className="row" style={{ gap: 4 }}>
                            <input type="hidden" name="categoryId" value={String(c.id)} />
                            <input type="hidden" name="back" value={back} />
                            <input name="name" placeholder={tr(dict, "profit.rename")} defaultValue={String(c.name)} maxLength={80} style={{ ...inputStyle, width: 160 }} />
                            <button className="btn btn-ghost small" type="submit">{tr(dict, "profit.rename")}</button>
                          </form>
                          <form action={archiveExpenseCategoryAction}>
                            <input type="hidden" name="categoryId" value={String(c.id)} />
                            <input type="hidden" name="back" value={back} />
                            <input type="hidden" name="archived" value={Number(c.archived) ? "0" : "1"} />
                            <button className="btn btn-ghost small" type="submit">{tr(dict, Number(c.archived) ? "profit.restore" : "profit.archive")}</button>
                          </form>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </div>
      )}

      {tab === "recurring" && (
        <div>
          <p className="small muted">{tr(dict, "profit.recurrenceNote")}</p>

          <div className="card mb-4">
            <h2 className="label" style={{ marginBottom: 8 }}>{tr(dict, "profit.dueNow")}</h2>
            {dueRecurrences.length === 0 ? (
              <p className="small muted">{tr(dict, "profit.nothingDue", { month })}</p>
            ) : (
              <>
                <p className="small">{tr(dict, "profit.dueCount", { count: dueRecurrences.length, month })}</p>
                <ul style={{ margin: 0, paddingLeft: 18, marginBottom: 10 }}>
                  {dueRecurrences.map((r) => (
                    <li key={String(r.id)} className="small">
                      {String(r.vendor || r.category_name || "")} — {money(Number(r.amount_cents), currency)}
                    </li>
                  ))}
                </ul>
                <form action={confirmRecurrencesAction}>
                  <input type="hidden" name="month" value={month} />
                  <input type="hidden" name="back" value={back} />
                  <button className="btn btn-primary small" type="submit">{tr(dict, "profit.confirmFor", { month })}</button>
                </form>
              </>
            )}
          </div>

          <details className="card mb-4">
            <summary className="label">{tr(dict, "profit.addRecurrence")}</summary>
            <form action={createRecurrenceAction} className="col" style={{ gap: 10, marginTop: 10 }}>
              <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 10 }}>
                <label className="col small">{tr(dict, "profit.branch")}
                  <select name="branchId" style={inputStyle}>
                    {branches.map((b) => <option key={String(b.id)} value={String(b.id)}>{String(b.name)}</option>)}
                  </select>
                </label>
                <label className="col small">{tr(dict, "profit.category")}
                  <select name="categoryId" style={inputStyle}>
                    {expenseCategories.map((c) => <option key={String(c.id)} value={String(c.id)}>{String(c.name)}</option>)}
                  </select>
                </label>
                <label className="col small">{tr(dict, "profit.vendor")}
                  <input name="vendor" maxLength={200} style={inputStyle} />
                </label>
                <label className="col small">{tr(dict, "profit.amount")}
                  <input name="amount" inputMode="decimal" required style={inputStyle} />
                </label>
                <label className="col small">{tr(dict, "profit.paidFrom")}
                  <select name="paymentMethod" style={inputStyle}>
                    <option value="cash">{tr(dict, "profit.methodCash")}</option>
                    <option value="bank">{tr(dict, "profit.methodBank")}</option>
                    <option value="wallet">{tr(dict, "profit.methodWallet")}</option>
                  </select>
                </label>
                <label className="col small">{tr(dict, "profit.dayOfMonth")}
                  <input name="dayOfMonth" type="number" min={1} max={28} defaultValue={1} required style={inputStyle} />
                </label>
              </div>
              <label className="col small">{tr(dict, "profit.note")}
                <input name="note" maxLength={500} style={inputStyle} />
              </label>
              <div><button className="btn btn-primary small" type="submit">{tr(dict, "profit.save")}</button></div>
            </form>
          </details>

          <table className="card table-wide" style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr>
                <th className="label" style={{ textAlign: align, ...cellStyle }}>{tr(dict, "profit.branch")}</th>
                <th className="label" style={{ textAlign: align, ...cellStyle }}>{tr(dict, "profit.category")}</th>
                <th className="label" style={{ textAlign: align, ...cellStyle }}>{tr(dict, "profit.vendor")}</th>
                <th className="label" style={{ textAlign: align, ...cellStyle }}>{tr(dict, "profit.amount")}</th>
                <th className="label" style={{ textAlign: align, ...cellStyle }}>{tr(dict, "profit.dayOfMonth")}</th>
                <th className="label" style={{ textAlign: align, ...cellStyle }}>{tr(dict, "profit.lastPosted")}</th>
                <th className="label" style={{ textAlign: align, ...cellStyle }}></th>
              </tr>
            </thead>
            <tbody>
              {recurrences.map((r) => (
                <tr key={String(r.id)} style={{ borderTop: "1px solid var(--color-border)" }}>
                  <td className="small" data-label={tr(dict, "profit.branch")} style={cellStyle}>{String(r.branch_name ?? "—")}</td>
                  <td className="small" data-label={tr(dict, "profit.category")} style={cellStyle}>{String(r.category_name ?? "—")}</td>
                  <td className="small" data-label={tr(dict, "profit.vendor")} style={cellStyle}>{String(r.vendor ?? "—")}</td>
                  <td className="small" data-label={tr(dict, "profit.amount")} style={cellStyle}>{money(Number(r.amount_cents), currency)}</td>
                  <td className="small" data-label={tr(dict, "profit.dayOfMonth")} style={cellStyle}>{Number(r.day_of_month)}</td>
                  <td className="small" data-label={tr(dict, "profit.lastPosted")} style={cellStyle}>{String(r.last_posted_month ?? "") || tr(dict, "profit.neverPosted")}</td>
                  <td className="small" style={cellStyle}>
                    <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                      <form action={updateRecurrenceAction}>
                        <input type="hidden" name="recurrenceId" value={String(r.id)} />
                        <input type="hidden" name="active" value={Number(r.active) ? "0" : "1"} />
                        <button className="btn btn-ghost small" type="submit">{tr(dict, Number(r.active) ? "profit.deactivate" : "profit.activate")}</button>
                      </form>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === "close" && checklist && (
        <div>
          <p className="small muted">{tr(dict, "profit.closeSubtitle")}</p>
          <div className="card mb-4">
            <h2 className="label" style={{ marginBottom: 8 }}>{tr(dict, "profit.checklist")} — {month}</h2>
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              <li className="small">{tr(dict, "profit.checkUnpaidInvoices")}: <strong>{checklist.unpaidInvoices}</strong> ({money(checklist.unpaidInvoicesCents, currency)})</li>
              <li className="small">{tr(dict, "profit.checkBillsDue")}: <strong>{checklist.billsDue}</strong> ({money(checklist.billsDueCents, currency)})</li>
              <li className="small">{tr(dict, "profit.checkPending")}: <strong>{checklist.pendingSubmissions}</strong></li>
              <li className="small">{tr(dict, "profit.checkReceipts")}: <strong>{checklist.missingReceipts}</strong></li>
            </ul>
          </div>

          <div className="card mb-4">
            {checklist.closed ? (
              <>
                <p>
                  <span className="badge badge-red">{tr(dict, "profit.closedLabel")}</span>{" "}
                  <strong>{month}</strong> — {tr(dict, "profit.lockedNote")}
                </p>
                <form action={reopenMonthAction} className="col" style={{ gap: 8, marginTop: 8 }}>
                  <input type="hidden" name="month" value={month} />
                  <input type="hidden" name="back" value={back} />
                  <label className="col small">{tr(dict, "profit.reopenReason", { month })}
                    <input name="reason" required style={inputStyle} />
                  </label>
                  <div><button className="btn btn-primary small" type="submit">{tr(dict, "profit.reopenBtn")}</button></div>
                </form>
              </>
            ) : (
              <>
                <p><span className="badge badge-green">{tr(dict, "profit.openLabel")}</span> <strong>{month}</strong></p>
                <form action={closeMonthAction}>
                  <input type="hidden" name="month" value={month} />
                  <input type="hidden" name="back" value={back} />
                  <button className="btn btn-danger small" type="submit">{tr(dict, "profit.closeMonthBtn", { month })}</button>
                </form>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
