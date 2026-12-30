-- KID-2642: owner-only expense ledger + monthly net-profit view.
--
-- Owner-only module: every read/write/report route re-checks the exact owner
-- role at the server (the tables carry no extra policy because all app access
-- already flows through the server actions, which gate the role). The staff
-- intake path is the single exception: a staff/branch-manager account may
-- INSERT a pending expense for the owner to approve, but can never read the
-- ledger.
--
-- All tables follow the TEXT-id + institute_id pattern so lib/store.ts runs
-- unchanged on Postgres and the SQLite mirror.

CREATE TABLE IF NOT EXISTS expense_category (
  id TEXT PRIMARY KEY,
  institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  -- 'expense' (rent, salaries, …) or 'income' (registration, bus, events …).
  kind TEXT NOT NULL DEFAULT 'expense',
  archived SMALLINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_expense_category_name
  ON expense_category (institute_id, name);

CREATE TABLE IF NOT EXISTS expense (
  id TEXT PRIMARY KEY,
  institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
  branch_id TEXT REFERENCES branch(id) ON DELETE SET NULL,
  category_id TEXT REFERENCES expense_category(id) ON DELETE SET NULL,
  -- 'expense' | 'income' (other collected income the owner records directly).
  kind TEXT NOT NULL DEFAULT 'expense',
  -- Center-local calendar date (YYYY-MM-DD). Month grouping uses this prefix,
  -- so the center timezone decides month boundaries.
  expense_date TEXT NOT NULL,
  vendor TEXT,
  amount_cents INTEGER NOT NULL DEFAULT 0,
  currency TEXT,
  vat_cents INTEGER NOT NULL DEFAULT 0,
  -- 'cash' | 'bank' | 'wallet'
  payment_method TEXT NOT NULL DEFAULT 'cash',
  -- 'pending' (staff submission) | 'approved' | 'voided'
  status TEXT NOT NULL DEFAULT 'approved',
  -- 1 = paid in cash basis; 0 = approved but unpaid bill (never in profit).
  paid SMALLINT NOT NULL DEFAULT 1,
  note TEXT,
  receipt_ref TEXT,
  -- 'manual' | 'payroll' | 'supplies' | 'recurring' — the source label that
  -- keeps the owner from entering payroll/supplies twice.
  source TEXT NOT NULL DEFAULT 'manual',
  source_id TEXT,
  submitted_by TEXT REFERENCES account(id),
  approved_by TEXT REFERENCES account(id),
  approved_at TIMESTAMPTZ,
  created_by TEXT REFERENCES account(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_expense_inst_date ON expense (institute_id, expense_date);
CREATE INDEX IF NOT EXISTS idx_expense_branch ON expense (branch_id);
-- Idempotent source posting: a payroll run / supply purchase / recurring
-- confirmation posts exactly once per source id.
CREATE UNIQUE INDEX IF NOT EXISTS uq_expense_source
  ON expense (institute_id, source, source_id)
  WHERE source_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS expense_recurrence (
  id TEXT PRIMARY KEY,
  institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
  branch_id TEXT REFERENCES branch(id) ON DELETE SET NULL,
  category_id TEXT REFERENCES expense_category(id) ON DELETE SET NULL,
  vendor TEXT,
  amount_cents INTEGER NOT NULL DEFAULT 0,
  payment_method TEXT NOT NULL DEFAULT 'cash',
  day_of_month INTEGER NOT NULL DEFAULT 1,
  note TEXT,
  active SMALLINT NOT NULL DEFAULT 1,
  -- 'YYYY-MM' of the last month the owner confirmed a posting for. Nothing
  -- posts automatically: the owner's confirm action is the only writer.
  last_posted_month TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_expense_recurrence_inst ON expense_recurrence (institute_id, active);

CREATE TABLE IF NOT EXISTS expense_month_close (
  id TEXT PRIMARY KEY,
  institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
  month TEXT NOT NULL,
  -- 'closed' | 'open'
  status TEXT NOT NULL DEFAULT 'closed',
  closed_by TEXT,
  closed_at TIMESTAMPTZ,
  reopen_reason TEXT,
  reopened_by TEXT,
  reopened_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_expense_month_close
  ON expense_month_close (institute_id, month);

-- KID-2642: when a fee invoice is marked paid the finance module must record
-- WHEN the money was collected — the owner profit view is cash-basis and
-- groups collected income by the center-local month of that moment.
ALTER TABLE child_billing ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ;
