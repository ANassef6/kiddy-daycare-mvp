// KID-2642: the owner-only expense ledger and monthly net-profit view.
//
// Access lives at the edges (portal page, server actions, export routes —
// every one re-checks the exact owner role); this module holds the data rules:
//
// - Cash basis: collected income (fee payments marked paid in the month, plus
//   owner-recorded other income) minus expenses marked paid in the month.
//   Approved-but-unpaid bills surface separately and never enter the profit.
// - Month boundaries follow the CENTER's timezone. Expense dates are stored
//   as the center-local YYYY-MM-DD the owner picked, so month grouping is the
//   date prefix; fee income carries child_billing.paid_at (the collection
//   moment), which is converted to the center-local month key.
// - Every expense belongs to exactly one branch; the group view is the sum of
//   the owner's branches (all queries are institute-scoped).
// - Source-generated expenses (payroll, supplies) post once per source id and
//   reconcile from the source: this module owns the shared ingestion
//   interface postLinkedExpense() the payroll task calls.
// - The owner confirms each recurring month with one action; nothing posts
//   automatically.
// - Month close locks every write that touches the month; reopening requires
//   a reason and both moves are audited (lib/audit).

import { queryAll, queryGet, queryRun, uid, type Row } from "./db";

export type { Row as ExpenseRow } from "./db";
import { normalizeTimeZone, zonedDateKey } from "./timezone";
import { getInstitute } from "./store";
import { recordAuditEvent } from "./audit";

export const EXPENSE_KINDS = ["expense", "income"] as const;
export const EXPENSE_STATUSES = ["pending", "approved", "voided"] as const;
export const EXPENSE_SOURCES = ["manual", "payroll", "supplies", "recurring"] as const;
export const PAYMENT_METHODS = ["cash", "bank", "wallet"] as const;

export type ExpenseKind = (typeof EXPENSE_KINDS)[number];
export type ExpenseStatus = (typeof EXPENSE_STATUSES)[number];
export type ExpenseSource = (typeof EXPENSE_SOURCES)[number];
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

// V1 category defaults (plan §2). Seeded per institute on first use; the
// owner can add, rename and archive beyond them.
export const DEFAULT_EXPENSE_CATEGORIES = [
  "Rent",
  "Salaries",
  "Food",
  "Supplies",
  "Utilities",
  "Transport",
  "Maintenance",
  "Marketing",
  "Other",
] as const;

// Plan §5: other collected-income categories beside fee invoices.
export const DEFAULT_INCOME_CATEGORIES = [
  "Registration",
  "Bus",
  "Events",
] as const;

// The lock error surfaces as a localized banner; callers catch "month-locked".
export const MONTH_LOCKED = "month-locked";

function cents(v: unknown): number {
  const n = Math.round(Number(v ?? 0));
  return Number.isFinite(n) ? n : 0;
}

function isIsoDate(v: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(v);
}

/** The center's IANA zone (falls back to the platform default). */
async function centerTimeZone(instituteId: string): Promise<string> {
  const center = instituteId ? await getInstitute(instituteId) : undefined;
  return normalizeTimeZone(center?.timezone);
}

/** 'YYYY-MM' the center-local calendar is in right now. */
export async function currentMonthKey(instituteId: string): Promise<string> {
  const tz = await centerTimeZone(instituteId);
  return zonedDateKey(new Date(), tz).slice(0, 7);
}

/** Center-local month key of a stored timestamp (fee collection moment). */
export function monthKeyOfTimestamp(iso: unknown, timeZone: string): string {
  const at = new Date(String(iso ?? ""));
  if (Number.isNaN(at.getTime())) return "";
  return zonedDateKey(at, timeZone).slice(0, 7);
}

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

/** Seeds the v1 defaults the first time the ledger is used at a center. */
export async function ensureDefaultExpenseCategories(instituteId: string): Promise<void> {
  const rows = await queryAll("SELECT name FROM expense_category WHERE institute_id = ?", instituteId);
  if (rows.length > 0) return;
  for (const name of DEFAULT_EXPENSE_CATEGORIES) {
    await queryRun(
      "INSERT INTO expense_category (id, institute_id, name, kind) VALUES (?, ?, ?, 'expense')",
      uid(), instituteId, name
    );
  }
  for (const name of DEFAULT_INCOME_CATEGORIES) {
    await queryRun(
      "INSERT INTO expense_category (id, institute_id, name, kind) VALUES (?, ?, ?, 'income')",
      uid(), instituteId, name
    );
  }
}

export async function listExpenseCategories(
  instituteId: string,
  opts: { includeArchived?: boolean; kind?: ExpenseKind } = {}
): Promise<Row[]> {
  const where = [`institute_id = ?`];
  const args: unknown[] = [instituteId];
  if (!opts.includeArchived) where.push("archived = 0");
  if (opts.kind) {
    where.push("kind = ?");
    args.push(opts.kind);
  }
  return queryAll(
    `SELECT * FROM expense_category WHERE ${where.join(" AND ")} ORDER BY kind DESC, name ASC`,
    ...args
  );
}

export async function createExpenseCategory(
  instituteId: string,
  name: string,
  kind: ExpenseKind,
  actor: { accountId: string }
): Promise<Row> {
  const trimmed = String(name ?? "").trim();
  if (!trimmed || trimmed.length > 80) throw new Error("category-name");
  if (kind !== "expense" && kind !== "income") throw new Error("category-kind");
  const existing = await queryGet(
    "SELECT id FROM expense_category WHERE institute_id = ? AND name = ?",
    instituteId,
    trimmed
  );
  if (existing) throw new Error("category-exists");
  const id = uid();
  await queryRun(
    "INSERT INTO expense_category (id, institute_id, name, kind) VALUES (?, ?, ?, ?)",
    id, instituteId, trimmed, kind
  );
  await recordAuditEvent({
    instituteId,
    actorAccountId: actor.accountId,
    action: "create",
    entityType: "expense_category",
    entityId: id,
    summary: `Added the ${kind} category "${trimmed}"`,
  });
  return (await queryGet("SELECT * FROM expense_category WHERE id = ?", id))!;
}

export async function renameExpenseCategory(
  instituteId: string,
  categoryId: string,
  name: string,
  actor: { accountId: string }
): Promise<void> {
  const trimmed = String(name ?? "").trim();
  if (!trimmed || trimmed.length > 80) throw new Error("category-name");
  const row = await categoryInInstitute(instituteId, categoryId);
  if (!row) throw new Error("not-found");
  await queryRun(
    "UPDATE expense_category SET name = ? WHERE id = ? AND institute_id = ?",
    trimmed, categoryId, instituteId
  );
  await recordAuditEvent({
    instituteId,
    actorAccountId: actor.accountId,
    action: "update",
    entityType: "expense_category",
    entityId: categoryId,
    summary: `Renamed the category "${row.name}" to "${trimmed}"`,
  });
}

export async function archiveExpenseCategory(
  instituteId: string,
  categoryId: string,
  archived: boolean,
  actor: { accountId: string }
): Promise<void> {
  const row = await categoryInInstitute(instituteId, categoryId);
  if (!row) throw new Error("not-found");
  await queryRun(
    "UPDATE expense_category SET archived = ? WHERE id = ? AND institute_id = ?",
    archived ? 1 : 0, categoryId, instituteId
  );
  await recordAuditEvent({
    instituteId,
    actorAccountId: actor.accountId,
    action: "update",
    entityType: "expense_category",
    entityId: categoryId,
    summary: `${archived ? "Archived" : "Restored"} the category "${row.name}"`,
  });
}

async function categoryInInstitute(instituteId: string, categoryId: string): Promise<Row | undefined> {
  if (!categoryId) return undefined;
  return queryGet(
    "SELECT * FROM expense_category WHERE id = ? AND institute_id = ?",
    categoryId, instituteId
  );
}

// ---------------------------------------------------------------------------
// Branches (the owner sees all of them; every expense picks exactly one)
// ---------------------------------------------------------------------------

export async function listBranches(instituteId: string): Promise<Row[]> {
  return queryAll(
    "SELECT id, name FROM branch WHERE institute_id = ? ORDER BY created_at ASC, name ASC",
    instituteId
  );
}

// ---------------------------------------------------------------------------
// Month-close lock
// ---------------------------------------------------------------------------

export async function monthCloseRow(instituteId: string, month: string): Promise<Row | undefined> {
  return queryGet(
    "SELECT * FROM expense_month_close WHERE institute_id = ? AND month = ?",
    instituteId, month
  );
}

/** True when the month is closed — every write touching it must refuse. */
export async function isMonthClosed(instituteId: string, month: string): Promise<boolean> {
  const row = await monthCloseRow(instituteId, month);
  return String(row?.status ?? "open") === "closed";
}

async function assertMonthOpen(instituteId: string, expenseDate: string): Promise<void> {
  const month = String(expenseDate ?? "").slice(0, 7);
  if (month && (await isMonthClosed(instituteId, month))) throw new Error(MONTH_LOCKED);
}

export async function closeMonth(
  instituteId: string,
  month: string,
  actor: { accountId: string }
): Promise<void> {
  const existing = await monthCloseRow(instituteId, month);
  if (existing && String(existing.status) === "closed") throw new Error("already-closed");
  if (existing) {
    await queryRun(
      "UPDATE expense_month_close SET status = 'closed', closed_by = ?, closed_at = ?, reopen_reason = NULL, reopened_by = NULL, reopened_at = NULL WHERE id = ?",
      actor.accountId, new Date().toISOString(), existing.id
    );
  } else {
    await queryRun(
      "INSERT INTO expense_month_close (id, institute_id, month, status, closed_by, closed_at) VALUES (?, ?, ?, 'closed', ?, ?)",
      uid(), instituteId, month, actor.accountId, new Date().toISOString()
    );
  }
  await recordAuditEvent({
    instituteId,
    actorAccountId: actor.accountId,
    action: "update",
    entityType: "expense_month_close",
    entityId: month,
    summary: `Closed the ${month} books`,
    metadata: { month },
  });
}

export async function reopenMonth(
  instituteId: string,
  month: string,
  reason: string,
  actor: { accountId: string }
): Promise<void> {
  const trimmed = String(reason ?? "").trim();
  // The reason is the audited why — an empty reopen is refused.
  if (trimmed.length < 4) throw new Error("reopen-reason");
  const existing = await monthCloseRow(instituteId, month);
  if (!existing || String(existing.status) !== "closed") throw new Error("not-closed");
  await queryRun(
    "UPDATE expense_month_close SET status = 'open', reopen_reason = ?, reopened_by = ?, reopened_at = ? WHERE id = ?",
    trimmed, actor.accountId, new Date().toISOString(), existing.id
  );
  await recordAuditEvent({
    instituteId,
    actorAccountId: actor.accountId,
    action: "update",
    entityType: "expense_month_close",
    entityId: month,
    summary: `Reopened the ${month} books: ${trimmed}`.slice(0, 240),
    metadata: { month, reason: trimmed.slice(0, 200) },
  });
}

export type MonthChecklist = {
  month: string;
  closed: boolean;
  closeRow?: Row;
  unpaidInvoices: number;
  unpaidInvoicesCents: number;
  billsDue: number;
  billsDueCents: number;
  pendingSubmissions: number;
  missingReceipts: number;
};

/** The pre-close checklist: unpaid fee invoices, approved-but-unpaid bills
 *  (payroll and supplier bills included) and paid expenses without a receipt. */
export async function monthChecklist(instituteId: string, month: string): Promise<MonthChecklist> {
  const tz = await centerTimeZone(instituteId);
  const bills = await queryAll(
    "SELECT amount_cents, status, paid_at, due_date FROM child_billing WHERE institute_id = ?",
    instituteId
  );
  let unpaidInvoices = 0;
  let unpaidInvoicesCents = 0;
  for (const b of bills) {
    const status = String(b.status ?? "");
    if (status === "paid" || status === "cancelled") continue;
    const inMonth = b.paid_at
      ? monthKeyOfTimestamp(b.paid_at, tz) === month
      : String(b.due_date ?? "").slice(0, 7) === month;
    if (inMonth) {
      unpaidInvoices += 1;
      unpaidInvoicesCents += cents(b.amount_cents);
    }
  }
  const expenses = await queryAll(
    `SELECT paid, status, receipt_ref, source, kind, amount_cents
     FROM expense WHERE institute_id = ? AND expense_date LIKE ?`,
    instituteId, `${month}%`
  );
  let billsDue = 0;
  let billsDueCents = 0;
  let pendingSubmissions = 0;
  let missingReceipts = 0;
  for (const e of expenses) {
    if (String(e.kind ?? "expense") !== "expense") continue;
    const status = String(e.status ?? "");
    if (status === "pending") pendingSubmissions += 1;
    if (status !== "approved") continue;
    if (!Number(e.paid)) {
      billsDue += 1;
      billsDueCents += cents(e.amount_cents);
    } else if (!e.receipt_ref) {
      missingReceipts += 1;
    }
  }
  const closeRow = await monthCloseRow(instituteId, month);
  return {
    month,
    closed: String(closeRow?.status ?? "open") === "closed",
    closeRow,
    unpaidInvoices,
    unpaidInvoicesCents,
    billsDue,
    billsDueCents,
    pendingSubmissions,
    missingReceipts,
  };
}

// ---------------------------------------------------------------------------
// Expenses
// ---------------------------------------------------------------------------

export type ExpenseInput = {
  instituteId: string;
  branchId?: string | null;
  categoryId?: string | null;
  kind?: ExpenseKind;
  expenseDate: string;
  vendor?: string | null;
  amountCents: number;
  vatCents?: number;
  paymentMethod?: PaymentMethod;
  paid?: boolean;
  note?: string | null;
  receiptRef?: string | null;
  status?: ExpenseStatus;
  submittedBy?: string | null;
  createdBy?: string | null;
};

const EXPENSE_SELECT = `
  SELECT e.*, c.name AS category_name, c.kind AS category_kind, b.name AS branch_name
  FROM expense e
  LEFT JOIN expense_category c ON c.id = e.category_id
  LEFT JOIN branch b ON b.id = e.branch_id`;

export async function listExpenses(
  instituteId: string,
  filters: { month?: string; branchId?: string; status?: string; categoryId?: string; submittedBy?: string } = {}
): Promise<Row[]> {
  const where = ["e.institute_id = ?"];
  const args: unknown[] = [instituteId];
  if (filters.month) {
    where.push("e.expense_date LIKE ?");
    args.push(`${filters.month}%`);
  }
  if (filters.branchId) {
    where.push("e.branch_id = ?");
    args.push(filters.branchId);
  }
  if (filters.status) {
    where.push("e.status = ?");
    args.push(filters.status);
  }
  if (filters.categoryId) {
    where.push("e.category_id = ?");
    args.push(filters.categoryId);
  }
  if (filters.submittedBy) {
    where.push("e.submitted_by = ?");
    args.push(filters.submittedBy);
  }
  return queryAll(`${EXPENSE_SELECT} WHERE ${where.join(" AND ")} ORDER BY e.expense_date DESC, e.created_at DESC`, ...args);
}

export async function getExpense(instituteId: string, expenseId: string): Promise<Row | undefined> {
  return queryGet(`${EXPENSE_SELECT} WHERE e.institute_id = ? AND e.id = ?`, instituteId, expenseId);
}

function validateExpenseInput(input: ExpenseInput): void {
  if (!isIsoDate(String(input.expenseDate ?? ""))) throw new Error("expense-date");
  if (!Number.isFinite(input.amountCents) || input.amountCents < 0) throw new Error("expense-amount");
  const kind = input.kind ?? "expense";
  if (kind !== "expense" && kind !== "income") throw new Error("expense-kind");
  const method = input.paymentMethod ?? "cash";
  if (!PAYMENT_METHODS.includes(method)) throw new Error("expense-method");
}

/** Owner path: creates the row directly (approved + paid by default). */
export async function createExpense(input: ExpenseInput): Promise<Row> {
  validateExpenseInput(input);
  await assertMonthOpen(input.instituteId, input.expenseDate);
  if (input.categoryId && !(await categoryInInstitute(input.instituteId, input.categoryId))) {
    throw new Error("expense-category");
  }
  if (input.branchId && !(await branchInInstitute(input.instituteId, input.branchId))) {
    throw new Error("expense-branch");
  }
  const id = uid();
  await queryRun(
    `INSERT INTO expense
       (id, institute_id, branch_id, category_id, kind, expense_date, vendor, amount_cents,
        vat_cents, payment_method, status, paid, note, receipt_ref, source, source_id,
        submitted_by, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', NULL, ?, ?)`,
    id,
    input.instituteId,
    input.branchId ?? null,
    input.categoryId ?? null,
    input.kind ?? "expense",
    input.expenseDate,
    input.vendor ?? null,
    cents(input.amountCents),
    cents(input.vatCents),
    input.paymentMethod ?? "cash",
    input.status ?? "approved",
    input.paid === false ? 0 : 1,
    input.note ?? null,
    input.receiptRef ?? null,
    input.submittedBy ?? null,
    input.createdBy ?? null
  );
  await recordAuditEvent({
    instituteId: input.instituteId,
    actorAccountId: input.createdBy ?? null,
    action: "create",
    entityType: "expense",
    entityId: id,
    summary: input.status === "pending" ? "Submitted an expense for approval" : "Recorded an expense in the ledger",
    metadata: {
      kind: input.kind ?? "expense",
      amountCents: cents(input.amountCents),
      expenseDate: input.expenseDate,
      categoryId: input.categoryId ?? null,
    },
  });
  return (await getExpense(input.instituteId, id))!;
}

/** Stores the receipt reference on an expense (called right after the upload
 *  succeeded; the upload helpers log their own failures). */
export async function setExpenseReceipt(instituteId: string, expenseId: string, receiptRef: string): Promise<void> {
  await queryRun(
    "UPDATE expense SET receipt_ref = ?, updated_at = ? WHERE id = ? AND institute_id = ?",
    receiptRef, new Date().toISOString(), expenseId, instituteId
  );
}

async function branchInInstitute(instituteId: string, branchId: string): Promise<boolean> {
  if (!branchId) return false;
  return !!(await queryGet("SELECT id FROM branch WHERE id = ? AND institute_id = ?", branchId, instituteId));
}

/** Owner edits a pending (submitted) row. Approved rows are locked — void
 *  them instead; the audit trail records who changed what either way. */
export async function updateExpense(
  instituteId: string,
  expenseId: string,
  patch: Partial<Omit<ExpenseInput, "instituteId">>,
  actor: { accountId: string }
): Promise<Row> {
  const row = await getExpense(instituteId, expenseId);
  if (!row) throw new Error("not-found");
  const status = String(row.status ?? "");
  if (status === "approved" || status === "voided") throw new Error("locked");
  await assertMonthOpen(instituteId, String(patch.expenseDate ?? row.expense_date));
  if (patch.categoryId && !(await categoryInInstitute(instituteId, patch.categoryId))) {
    throw new Error("expense-category");
  }
  if (patch.branchId && !(await branchInInstitute(instituteId, patch.branchId))) {
    throw new Error("expense-branch");
  }
  const next = {
    branchId: patch.branchId !== undefined ? patch.branchId : row.branch_id,
    categoryId: patch.categoryId !== undefined ? patch.categoryId : row.category_id,
    kind: (patch.kind ?? row.kind ?? "expense") as ExpenseKind,
    expenseDate: String(patch.expenseDate ?? row.expense_date),
    vendor: patch.vendor !== undefined ? patch.vendor : row.vendor,
    amountCents: patch.amountCents !== undefined ? cents(patch.amountCents) : cents(row.amount_cents),
    vatCents: patch.vatCents !== undefined ? cents(patch.vatCents) : cents(row.vat_cents),
    paymentMethod: (patch.paymentMethod ?? row.payment_method ?? "cash") as PaymentMethod,
    paid: patch.paid !== undefined ? patch.paid : !!Number(row.paid),
    note: patch.note !== undefined ? patch.note : row.note,
    receiptRef: patch.receiptRef !== undefined ? patch.receiptRef : row.receipt_ref,
  };
  validateExpenseInput({
    instituteId,
    branchId: next.branchId,
    categoryId: next.categoryId,
    kind: next.kind,
    expenseDate: next.expenseDate,
    amountCents: next.amountCents,
    vatCents: next.vatCents,
    paymentMethod: next.paymentMethod,
  });
  await queryRun(
    `UPDATE expense SET branch_id = ?, category_id = ?, kind = ?, expense_date = ?, vendor = ?,
       amount_cents = ?, vat_cents = ?, payment_method = ?, paid = ?, note = ?, receipt_ref = ?,
       updated_at = ?
     WHERE id = ? AND institute_id = ? AND status = 'pending'`,
    next.branchId ?? null,
    next.categoryId ?? null,
    next.kind,
    next.expenseDate,
    next.vendor ?? null,
    next.amountCents,
    next.vatCents,
    next.paymentMethod,
    next.paid ? 1 : 0,
    next.note ?? null,
    next.receiptRef ?? null,
    new Date().toISOString(),
    expenseId,
    instituteId
  );
  await recordAuditEvent({
    instituteId,
    actorAccountId: actor.accountId,
    action: "update",
    entityType: "expense",
    entityId: expenseId,
    summary: "Updated a submitted expense",
    metadata: {
      amountCents: next.amountCents,
      expenseDate: next.expenseDate,
      categoryId: next.categoryId ?? null,
    },
  });
  return (await getExpense(instituteId, expenseId))!;
}

/** Owner-only approval of a staff submission: the row is locked afterwards. */
export async function approveExpense(
  instituteId: string,
  expenseId: string,
  actor: { accountId: string }
): Promise<Row> {
  const row = await getExpense(instituteId, expenseId);
  if (!row) throw new Error("not-found");
  if (String(row.status) !== "pending") throw new Error("not-pending");
  await assertMonthOpen(instituteId, String(row.expense_date));
  await queryRun(
    "UPDATE expense SET status = 'approved', approved_by = ?, approved_at = ?, updated_at = ? WHERE id = ? AND institute_id = ? AND status = 'pending'",
    actor.accountId, new Date().toISOString(), new Date().toISOString(), expenseId, instituteId
  );
  await recordAuditEvent({
    instituteId,
    actorAccountId: actor.accountId,
    action: "update",
    entityType: "expense",
    entityId: expenseId,
    summary: "Approved a submitted expense",
    metadata: { amountCents: cents(row.amount_cents), expenseDate: row.expense_date },
  });
  return (await getExpense(instituteId, expenseId))!;
}

/** Owner-only void: pending and approved rows can both be voided (never
 *  deleted — the audit trail keeps the history). */
export async function voidExpense(
  instituteId: string,
  expenseId: string,
  actor: { accountId: string },
  reason?: string
): Promise<Row> {
  const row = await getExpense(instituteId, expenseId);
  if (!row) throw new Error("not-found");
  const status = String(row.status ?? "");
  if (status === "voided") throw new Error("already-void");
  await assertMonthOpen(instituteId, String(row.expense_date));
  await queryRun(
    "UPDATE expense SET status = 'voided', updated_at = ? WHERE id = ? AND institute_id = ?",
    new Date().toISOString(), expenseId, instituteId
  );
  await recordAuditEvent({
    instituteId,
    actorAccountId: actor.accountId,
    action: "update",
    entityType: "expense",
    entityId: expenseId,
    summary: `Voided an expense${reason ? `: ${reason}` : ""}`.slice(0, 240),
    metadata: {
      statusBefore: status,
      amountCents: cents(row.amount_cents),
      source: String(row.source ?? "manual"),
    },
  });
  return (await getExpense(instituteId, expenseId))!;
}

// ---------------------------------------------------------------------------
// Shared source ingestion (payroll / supplies) — plan §8
// ---------------------------------------------------------------------------

export type LinkedExpenseInput = {
  instituteId: string;
  source: "payroll" | "supplies";
  sourceId: string;
  branchId?: string | null;
  categoryId?: string | null;
  expenseDate: string;
  vendor?: string | null;
  amountCents: number;
  note?: string | null;
  actorAccountId?: string | null;
};

/** The one posting interface the payroll task and the supplies flow call.
 *  Idempotent per (institute, source, sourceId): a replay returns the row it
 *  already created, never a duplicate. Linked rows are approved + paid in the
 *  cash basis with a source label the ledger shows. */
export async function postLinkedExpense(input: LinkedExpenseInput): Promise<{ created: boolean; expense?: Row }> {
  if (!input.sourceId) throw new Error("expense-source-id");
  if (input.source !== "payroll" && input.source !== "supplies") throw new Error("expense-source");
  validateExpenseInput({ instituteId: input.instituteId, expenseDate: input.expenseDate, amountCents: input.amountCents });
  const existing = await queryGet(
    "SELECT id FROM expense WHERE institute_id = ? AND source = ? AND source_id = ?",
    input.instituteId, input.source, input.sourceId
  );
  if (existing) {
    const row = await getExpense(input.instituteId, String(existing.id));
    return { created: false, expense: row };
  }
  await assertMonthOpen(input.instituteId, input.expenseDate);
  const id = uid();
  await queryRun(
    `INSERT INTO expense
       (id, institute_id, branch_id, category_id, kind, expense_date, vendor, amount_cents,
        vat_cents, payment_method, status, paid, note, source, source_id, created_by)
     VALUES (?, ?, ?, ?, 'expense', ?, ?, ?, 0, 'bank', 'approved', 1, ?, ?, ?, ?)`,
    id,
    input.instituteId,
    input.branchId ?? null,
    input.categoryId ?? null,
    input.expenseDate,
    input.vendor ?? null,
    cents(input.amountCents),
    input.note ?? null,
    input.source,
    input.sourceId,
    input.actorAccountId ?? null
  );
  await recordAuditEvent({
    instituteId: input.instituteId,
    actorAccountId: input.actorAccountId ?? null,
    action: "create",
    entityType: "expense",
    entityId: id,
    summary: `Posted a linked ${input.source} expense into the ledger`,
    metadata: { source: input.source, sourceId: input.sourceId, amountCents: cents(input.amountCents) },
  });
  const row = await getExpense(input.instituteId, id);
  return { created: true, expense: row };
}

/** Source reconciliation: when the payroll run or supply purchase is edited
 *  or voided, the linked expense follows. Adjusting updates the amount;
 *  voiding voids the ledger row (both audited, never silent). */
export async function reconcileLinkedExpense(
  instituteId: string,
  source: "payroll" | "supplies",
  sourceId: string,
  action: { type: "void"; reason?: string } | { type: "adjust"; amountCents: number },
  actorAccountId?: string | null
): Promise<Row | undefined> {
  const row = await queryGet(
    "SELECT id FROM expense WHERE institute_id = ? AND source = ? AND source_id = ?",
    instituteId, source, sourceId
  );
  if (!row) return undefined;
  const id = String(row.id);
  if (action.type === "void") {
    const current = await getExpense(instituteId, id);
    if (current && String(current.status) !== "voided") {
      await voidExpense(instituteId, id, { accountId: actorAccountId ?? "" }, action.reason ?? "source voided");
    }
  } else {
    await queryRun(
      "UPDATE expense SET amount_cents = ?, updated_at = ? WHERE id = ? AND institute_id = ?",
      cents(action.amountCents), new Date().toISOString(), id, instituteId
    );
    await recordAuditEvent({
      instituteId,
      actorAccountId: actorAccountId ?? null,
      action: "update",
      entityType: "expense",
      entityId: id,
      summary: `Reconciled a linked ${source} expense to its source`,
      metadata: { source, sourceId, amountCents: cents(action.amountCents) },
    });
  }
  return getExpense(instituteId, id);
}

// ---------------------------------------------------------------------------
// Recurring expenses — plan §3
// ---------------------------------------------------------------------------

export type RecurrenceInput = {
  instituteId: string;
  branchId?: string | null;
  categoryId?: string | null;
  vendor?: string | null;
  amountCents: number;
  paymentMethod?: PaymentMethod;
  dayOfMonth: number;
  note?: string | null;
};

export async function listRecurrences(instituteId: string, includeInactive = false): Promise<Row[]> {
  const where = includeInactive ? "institute_id = ?" : "institute_id = ? AND active = 1";
  return queryAll(
    `SELECT r.*, c.name AS category_name, b.name AS branch_name
     FROM expense_recurrence r
     LEFT JOIN expense_category c ON c.id = r.category_id
     LEFT JOIN branch b ON b.id = r.branch_id
     WHERE r.${where}
     ORDER BY r.active DESC, r.created_at ASC`,
    instituteId
  );
}

export async function createRecurrence(input: RecurrenceInput, actor: { accountId: string }): Promise<Row> {
  if (!Number.isFinite(input.amountCents) || input.amountCents < 0) throw new Error("expense-amount");
  const day = Math.round(Number(input.dayOfMonth ?? 0));
  if (!Number.isInteger(day) || day < 1 || day > 28) throw new Error("recurrence-day");
  if (input.categoryId && !(await categoryInInstitute(input.instituteId, input.categoryId))) {
    throw new Error("expense-category");
  }
  if (input.branchId && !(await branchInInstitute(input.instituteId, input.branchId))) {
    throw new Error("expense-branch");
  }
  const id = uid();
  await queryRun(
    `INSERT INTO expense_recurrence
       (id, institute_id, branch_id, category_id, vendor, amount_cents, payment_method, day_of_month, note)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    input.instituteId,
    input.branchId ?? null,
    input.categoryId ?? null,
    input.vendor ?? null,
    cents(input.amountCents),
    input.paymentMethod ?? "cash",
    day,
    input.note ?? null
  );
  await recordAuditEvent({
    instituteId: input.instituteId,
    actorAccountId: actor.accountId,
    action: "create",
    entityType: "expense_recurrence",
    entityId: id,
    summary: "Added a monthly recurring expense",
    metadata: { dayOfMonth: day, amountCents: cents(input.amountCents) },
  });
  return (await queryGet("SELECT * FROM expense_recurrence WHERE id = ?", id))!;
}

export async function updateRecurrence(
  instituteId: string,
  recurrenceId: string,
  patch: Partial<RecurrenceInput> & { active?: boolean },
  actor: { accountId: string }
): Promise<void> {
  const row = await queryGet(
    "SELECT * FROM expense_recurrence WHERE id = ? AND institute_id = ?",
    recurrenceId, instituteId
  );
  if (!row) throw new Error("not-found");
  if (patch.categoryId && !(await categoryInInstitute(instituteId, patch.categoryId))) {
    throw new Error("expense-category");
  }
  if (patch.branchId && !(await branchInInstitute(instituteId, patch.branchId))) {
    throw new Error("expense-branch");
  }
  const day = patch.dayOfMonth !== undefined ? Math.round(Number(patch.dayOfMonth)) : Number(row.day_of_month);
  if (!Number.isInteger(day) || day < 1 || day > 28) throw new Error("recurrence-day");
  await queryRun(
    `UPDATE expense_recurrence SET branch_id = ?, category_id = ?, vendor = ?, amount_cents = ?,
       payment_method = ?, day_of_month = ?, note = ?, active = ?
     WHERE id = ? AND institute_id = ?`,
    patch.branchId !== undefined ? patch.branchId : row.branch_id,
    patch.categoryId !== undefined ? patch.categoryId : row.category_id,
    patch.vendor !== undefined ? patch.vendor : row.vendor,
    patch.amountCents !== undefined ? cents(patch.amountCents) : cents(row.amount_cents),
    patch.paymentMethod ?? row.payment_method,
    day,
    patch.note !== undefined ? patch.note : row.note,
    patch.active !== undefined ? (patch.active ? 1 : 0) : Number(row.active),
    recurrenceId,
    instituteId
  );
  await recordAuditEvent({
    instituteId,
    actorAccountId: actor.accountId,
    action: "update",
    entityType: "expense_recurrence",
    entityId: recurrenceId,
    summary: patch.active === false ? "Deactivated a recurring expense" : "Updated a recurring expense",
  });
}

/** A recurrence is due for `month` when it is active and the owner has not
 *  confirmed a posting for that month yet. */
export async function recurrencesDueForMonth(instituteId: string, month: string): Promise<Row[]> {
  const rows = await listRecurrences(instituteId);
  const due: Row[] = [];
  for (const r of rows) {
    const posted = await queryGet(
      "SELECT id FROM expense WHERE institute_id = ? AND source = 'recurring' AND source_id = ?",
      instituteId, `${r.id}:${month}`
    );
    if (posted) continue;
    if (r.last_posted_month && String(r.last_posted_month) >= month) continue;
    due.push(r);
  }
  return due;
}

/** The owner's one-action confirmation: posts every due recurrence for the
 *  month as a real expense (source 'recurring', per-month idempotent). Never
 *  called by a scheduler — nothing posts silently. */
export async function confirmRecurrencesForMonth(
  instituteId: string,
  month: string,
  actor: { accountId: string }
): Promise<{ posted: number; skipped: number }> {
  if (!/^\d{4}-\d{2}$/.test(month)) throw new Error("recurrence-month");
  if (await isMonthClosed(instituteId, month)) throw new Error(MONTH_LOCKED);
  const due = await recurrencesDueForMonth(instituteId, month);
  let posted = 0;
  let skipped = 0;
  // The unique (source, source_id) index keeps each month posted exactly once
  // even across concurrent confirmations; recurrencesDueForMonth already
  // skips every month the owner confirmed before.
  for (const r of due) {
    const sourceId = `${r.id}:${month}`;
    const existing = await queryGet(
      "SELECT id FROM expense WHERE institute_id = ? AND source = 'recurring' AND source_id = ?",
      instituteId, sourceId
    );
    if (existing) {
      skipped += 1;
      continue;
    }
    const day = String(Math.min(Math.max(Number(r.day_of_month) || 1, 1), 28)).padStart(2, "0");
    await queryRun(
      `INSERT INTO expense
         (id, institute_id, branch_id, category_id, kind, expense_date, vendor, amount_cents,
          vat_cents, payment_method, status, paid, note, source, source_id, created_by)
       VALUES (?, ?, ?, ?, 'expense', ?, ?, ?, 0, ?, 'approved', 1, ?, 'recurring', ?, ?)`,
      uid(),
      instituteId,
      r.branch_id ?? null,
      r.category_id ?? null,
      `${month}-${day}`,
      r.vendor ?? null,
      cents(r.amount_cents),
      r.payment_method ?? "cash",
      r.note ?? null,
      sourceId,
      actor.accountId
    );
    await queryRun(
      "UPDATE expense_recurrence SET last_posted_month = ? WHERE id = ? AND institute_id = ?",
      month, r.id, instituteId
    );
    await recordAuditEvent({
      instituteId,
      actorAccountId: actor.accountId,
      action: "create",
      entityType: "expense",
      entityId: `${r.id}:${month}`,
      summary: "Confirmed a recurring monthly expense",
      metadata: { month, recurrenceId: r.id, amountCents: cents(r.amount_cents) },
    });
    posted += 1;
  }
  return { posted, skipped };
}

// ---------------------------------------------------------------------------
// Reporting — plan §6/§7
// ---------------------------------------------------------------------------

export type BranchSummary = {
  branchId: string;
  branchName: string;
  collectedIncomeCents: number;
  paidExpensesCents: number;
  netProfitCents: number;
  billsDueCents: number;
};

export type MonthSummary = {
  month: string;
  collectedIncomeCents: number;
  feeIncomeCents: number;
  otherIncomeCents: number;
  paidExpensesCents: number;
  netProfitCents: number;
  unpaidFeesCents: number;
  unpaidFeesCount: number;
  billsDueCents: number;
  billsDueCount: number;
  byBranch: BranchSummary[];
  topCategories: { categoryId: string; name: string; kind: string; cents: number }[];
};

async function branchMap(instituteId: string): Promise<Map<string, string>> {
  const rows = await listBranches(instituteId);
  return new Map(rows.map((r) => [String(r.id), String(r.name ?? "")]));
}

function emptyBranch(branchId: string, branchName: string): BranchSummary {
  return {
    branchId,
    branchName,
    collectedIncomeCents: 0,
    paidExpensesCents: 0,
    netProfitCents: 0,
    billsDueCents: 0,
  };
}

/** The month result: collected income − paid expenses = net profit (cash
 *  basis). Fee income reads the finance module's payment state
 *  (child_billing.paid_at); other income rides the ledger's own income kind.
 *  Bills due (approved, unpaid) are reported separately, never in profit. */
export async function monthlySummary(instituteId: string, month: string): Promise<MonthSummary> {
  if (!/^\d{4}-\d{2}$/.test(month)) throw new Error("summary-month");
  const tz = await centerTimeZone(instituteId);
  const branches = await branchMap(instituteId);
  const summary: MonthSummary = {
    month,
    collectedIncomeCents: 0,
    feeIncomeCents: 0,
    otherIncomeCents: 0,
    paidExpensesCents: 0,
    netProfitCents: 0,
    unpaidFeesCents: 0,
    unpaidFeesCount: 0,
    billsDueCents: 0,
    billsDueCount: 0,
    byBranch: [],
    topCategories: [],
  };
  const ensureBranch = (branchId: string | null): BranchSummary => {
    const key = branchId ? String(branchId) : "";
    let s = summary.byBranch.find((b) => b.branchId === key);
    if (!s) {
      s = emptyBranch(key, key ? branches.get(key) ?? "" : "");
      summary.byBranch.push(s);
    }
    return s;
  };

  // Fee income — the finance module's own payment facts, never duplicated.
  const bills = await queryAll(
    `SELECT cb.amount_cents, cb.status, cb.paid_at, ch.branch_id
     FROM child_billing cb
     LEFT JOIN child ch ON ch.id = cb.child_id
     WHERE cb.institute_id = ?`,
    instituteId
  );
  for (const b of bills) {
    const status = String(b.status ?? "");
    if (status === "paid") {
      const paidMonth = b.paid_at ? monthKeyOfTimestamp(b.paid_at, tz) : "";
      if (paidMonth !== month) continue;
      const amount = cents(b.amount_cents);
      summary.collectedIncomeCents += amount;
      summary.feeIncomeCents += amount;
      ensureBranch(b.branch_id).collectedIncomeCents += amount;
    } else if (status !== "cancelled") {
      // Outstanding fees (invoiced, not collected) — shown separately.
      const outstandingMonth = String(b.due_date ?? "").slice(0, 7) || month;
      if (outstandingMonth === month) {
        summary.unpaidFeesCents += cents(b.amount_cents);
        summary.unpaidFeesCount += 1;
      }
    }
  }

  // Ledger: expenses + owner-recorded other income.
  const expenses = await queryAll(
    `SELECT e.*, c.name AS category_name, c.kind AS category_kind
     FROM expense e
     LEFT JOIN expense_category c ON c.id = e.category_id
     WHERE e.institute_id = ? AND e.expense_date LIKE ?`,
    instituteId, `${month}%`
  );
  const categoryTotals = new Map<string, { categoryId: string; name: string; kind: string; cents: number }>();
  for (const e of expenses) {
    const status = String(e.status ?? "");
    if (status !== "approved") continue;
    const amount = cents(e.amount_cents);
    const branch = ensureBranch(e.branch_id ?? null);
    const kind = String(e.kind ?? "expense");
    if (kind === "income") {
      if (Number(e.paid)) {
        summary.collectedIncomeCents += amount;
        summary.otherIncomeCents += amount;
        branch.collectedIncomeCents += amount;
      }
      continue;
    }
    if (Number(e.paid)) {
      summary.paidExpensesCents += amount;
      branch.paidExpensesCents += amount;
      const catKey = e.category_id ? String(e.category_id) : "";
      const name = String(e.category_name ?? "Other");
      const total = categoryTotals.get(catKey) ?? {
        categoryId: catKey,
        name,
        kind: String(e.category_kind ?? "expense"),
        cents: 0,
      };
      total.cents += amount;
      categoryTotals.set(catKey, total);
    } else {
      // Approved but unpaid — bills due, OUTSIDE the cash-basis profit.
      summary.billsDueCents += amount;
      summary.billsDueCount += 1;
      branch.billsDueCents += amount;
    }
  }
  summary.byBranch.sort((a, b) => a.branchName.localeCompare(b.branchName));
  for (const branch of summary.byBranch) {
    branch.netProfitCents = branch.collectedIncomeCents - branch.paidExpensesCents;
  }
  summary.topCategories = [...categoryTotals.values()]
    .filter((t) => t.kind === "expense")
    .sort((a, b) => b.cents - a.cents)
    .slice(0, 5);
  summary.netProfitCents = summary.collectedIncomeCents - summary.paidExpensesCents;
  return summary;
}

export type TrendPoint = {
  month: string;
  collectedIncomeCents: number;
  paidExpensesCents: number;
  netProfitCents: number;
};

/** The 6–12 month trend, oldest first, ending at `endMonth` (inclusive). */
export async function monthlyTrend(
  instituteId: string,
  endMonth: string,
  months = 6
): Promise<TrendPoint[]> {
  const count = Math.min(Math.max(Math.round(Number(months) || 6), 1), 12);
  const [y, m] = endMonth.split("-").map((p) => Number(p));
  if (!y || !m) throw new Error("trend-month");
  const keys: string[] = [];
  for (let i = 0; i < count; i++) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    keys.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
  }
  keys.reverse();
  const first = keys[0];
  const tz = await centerTimeZone(instituteId);

  const trend = new Map<string, TrendPoint>(
    keys.map((k) => [k, { month: k, collectedIncomeCents: 0, paidExpensesCents: 0, netProfitCents: 0 }])
  );

  const bills = await queryAll(
    "SELECT amount_cents, status, paid_at FROM child_billing WHERE institute_id = ?",
    instituteId
  );
  for (const b of bills) {
    if (String(b.status ?? "") !== "paid" || !b.paid_at) continue;
    const month = monthKeyOfTimestamp(b.paid_at, tz);
    const point = trend.get(month);
    if (point) point.collectedIncomeCents += cents(b.amount_cents);
  }

  const expenses = await queryAll(
    `SELECT kind, amount_cents, paid, status, expense_date
     FROM expense
     WHERE institute_id = ? AND status = 'approved' AND expense_date >= ?`,
    instituteId, `${first}-01`
  );
  for (const e of expenses) {
    const point = trend.get(String(e.expense_date).slice(0, 7));
    if (!point) continue;
    if (String(e.kind ?? "expense") === "income") {
      if (Number(e.paid)) point.collectedIncomeCents += cents(e.amount_cents);
    } else if (Number(e.paid)) {
      point.paidExpensesCents += cents(e.amount_cents);
    }
  }
  for (const point of trend.values()) {
    point.netProfitCents = point.collectedIncomeCents - point.paidExpensesCents;
  }
  return keys.map((k) => trend.get(k)!);
}

/** Everything the owner dashboard shows for one month, in one read set. */
export async function ownerDashboardSnapshot(
  instituteId: string,
  month: string,
  trendMonths = 6
): Promise<{ summary: MonthSummary; trend: TrendPoint[]; outstandingAllMonths: { cents: number; count: number } }> {
  const summary = await monthlySummary(instituteId, month);
  const trend = await monthlyTrend(instituteId, month, trendMonths);
  // The dashboard's bills-due card covers ALL months (money still owed),
  // while the monthly view scopes bills due to the selected month.
  const rows = await queryAll(
    `SELECT amount_cents FROM expense
     WHERE institute_id = ? AND status = 'approved' AND paid = 0 AND kind = 'expense'`,
    instituteId
  );
  const outstanding = rows.reduce((acc, r) => acc + cents(r.amount_cents), 0);
  return { summary, trend, outstandingAllMonths: { cents: outstanding, count: rows.length } };
}
