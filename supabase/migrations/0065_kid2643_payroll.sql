-- KID-2643: role-configurable Payroll and HR — backend foundation.
--
-- New tables:
--   role_permission       scoped feature grants ('payroll' for v1); enabled=0
--                         row is an explicit revoke; branch_id NULL = all branches.
--   payroll_branch_rule   overtime/absence/late defaults per branch.
--   payroll_config        pay setup per staff member (salary type + base pay).
--   payroll_attendance_correction  manager corrections to a worked day inside a
--                         payroll month (reason required).
--   payroll_advance       salary advances; deduct_month is when it is recovered.
--   payroll_run           one run per (institute, month) with draft/approved/
--                         locked lifecycle and a frozen JSON snapshot at approve.
--   payroll_run_line      one payslip line per staff per run.
--   expense               owner-only expense ledger; approved runs post one row
--                         per branch with source='payroll'.
--
-- Money is stored as plain decimal amounts (DOUBLE PRECISION here, the Postgres
-- translation of the SQLite mirror's REAL), matching the app-side round2
-- discipline — no integer-cents conversion anywhere.
--
-- The (source, source_id, COALESCE(branch_id, '')) unique index makes expense
-- posting idempotent: retries and re-approvals update the same row instead of
-- inserting duplicates.
--
-- Idempotent: safe to apply on every app startup. Every table carries the
-- KID-1177 deny-by-default posture (owner role exempt, anon/authenticated get
-- nothing).

CREATE TABLE IF NOT EXISTS role_permission (
  id TEXT PRIMARY KEY,
  institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  permission TEXT NOT NULL DEFAULT 'payroll',
  branch_id TEXT REFERENCES branch(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_role_permission
  ON role_permission (institute_id, role, permission, COALESCE(branch_id, ''));

CREATE TABLE IF NOT EXISTS payroll_branch_rule (
  id TEXT PRIMARY KEY,
  institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL UNIQUE REFERENCES branch(id) ON DELETE CASCADE,
  overtime_multiplier DOUBLE PRECISION NOT NULL DEFAULT 1.5,
  standard_daily_hours DOUBLE PRECISION NOT NULL DEFAULT 8,
  late_grace_minutes INTEGER NOT NULL DEFAULT 15,
  late_deduction_per_minute DOUBLE PRECISION NOT NULL DEFAULT 0,
  absence_day_deduction DOUBLE PRECISION NOT NULL DEFAULT 0,
  updated_by_account_id TEXT REFERENCES account(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS payroll_config (
  id TEXT PRIMARY KEY,
  institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
  staff_id TEXT NOT NULL UNIQUE REFERENCES staff(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES branch(id) ON DELETE CASCADE,
  salary_type TEXT NOT NULL CHECK (salary_type IN ('monthly','daily','hourly')),
  base_pay DOUBLE PRECISION NOT NULL DEFAULT 0,
  fixed_allowance DOUBLE PRECISION NOT NULL DEFAULT 0,
  overtime_rate DOUBLE PRECISION,
  absence_day_deduction DOUBLE PRECISION,
  late_deduction_per_minute DOUBLE PRECISION,
  start_date TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  updated_by_account_id TEXT REFERENCES account(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payroll_config_branch ON payroll_config (institute_id, branch_id);

CREATE TABLE IF NOT EXISTS payroll_attendance_correction (
  id TEXT PRIMARY KEY,
  institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
  month TEXT NOT NULL,
  staff_id TEXT NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  work_date TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('absent','late_minutes','overtime_minutes','unpaid_leave','present')),
  value DOUBLE PRECISION NOT NULL DEFAULT 0,
  reason TEXT NOT NULL,
  created_by_account_id TEXT REFERENCES account(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_payroll_corr
  ON payroll_attendance_correction (staff_id, month, work_date, kind);

CREATE TABLE IF NOT EXISTS payroll_advance (
  id TEXT PRIMARY KEY,
  institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
  staff_id TEXT NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  branch_id TEXT REFERENCES branch(id) ON DELETE CASCADE,
  amount DOUBLE PRECISION NOT NULL,
  paid_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deduct_month TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','settled')),
  note TEXT,
  created_by_account_id TEXT REFERENCES account(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payroll_advance_staff ON payroll_advance (staff_id, status);

CREATE TABLE IF NOT EXISTS payroll_run (
  id TEXT PRIMARY KEY,
  institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
  month TEXT NOT NULL,
  currency TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','locked')),
  snapshot TEXT,
  created_by_account_id TEXT REFERENCES account(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  approved_by_account_id TEXT REFERENCES account(id),
  approved_at TIMESTAMPTZ,
  locked_by_account_id TEXT REFERENCES account(id),
  locked_at TIMESTAMPTZ,
  reopened_by_account_id TEXT REFERENCES account(id),
  reopened_at TIMESTAMPTZ,
  reopen_reason TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_payroll_run_month ON payroll_run (institute_id, month);

CREATE TABLE IF NOT EXISTS payroll_run_line (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES payroll_run(id) ON DELETE CASCADE,
  institute_id TEXT NOT NULL,
  staff_id TEXT NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  branch_id TEXT,
  salary_type TEXT NOT NULL,
  base_pay DOUBLE PRECISION NOT NULL DEFAULT 0,
  allowances DOUBLE PRECISION NOT NULL DEFAULT 0,
  overtime_minutes DOUBLE PRECISION NOT NULL DEFAULT 0,
  overtime_pay DOUBLE PRECISION NOT NULL DEFAULT 0,
  absent_days DOUBLE PRECISION NOT NULL DEFAULT 0,
  absence_deduction DOUBLE PRECISION NOT NULL DEFAULT 0,
  late_minutes DOUBLE PRECISION NOT NULL DEFAULT 0,
  late_deduction DOUBLE PRECISION NOT NULL DEFAULT 0,
  unpaid_leave_days DOUBLE PRECISION NOT NULL DEFAULT 0,
  unpaid_leave_deduction DOUBLE PRECISION NOT NULL DEFAULT 0,
  bonus DOUBLE PRECISION NOT NULL DEFAULT 0,
  penalty DOUBLE PRECISION NOT NULL DEFAULT 0,
  advance_deduction DOUBLE PRECISION NOT NULL DEFAULT 0,
  adjustment DOUBLE PRECISION NOT NULL DEFAULT 0,
  adjustment_reason TEXT,
  gross DOUBLE PRECISION NOT NULL DEFAULT 0,
  net DOUBLE PRECISION NOT NULL DEFAULT 0,
  paid INTEGER NOT NULL DEFAULT 0,
  paid_at TIMESTAMPTZ,
  payment_ref TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_payroll_run_line ON payroll_run_line (run_id, staff_id);

CREATE TABLE IF NOT EXISTS expense (
  id TEXT PRIMARY KEY,
  institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
  branch_id TEXT REFERENCES branch(id) ON DELETE CASCADE,
  expense_date TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'salary',
  source TEXT NOT NULL DEFAULT 'manual',
  source_id TEXT,
  amount DOUBLE PRECISION NOT NULL,
  currency TEXT NOT NULL,
  note TEXT,
  created_by_account_id TEXT REFERENCES account(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_expense_source ON expense (source, source_id, COALESCE(branch_id, ''));
CREATE INDEX IF NOT EXISTS idx_expense_institute ON expense (institute_id, expense_date DESC);

-- 0040 enabled RLS over the tables that existed when it ran; these tables are
-- newer, so carry the same deny-by-default posture explicitly.
ALTER TABLE role_permission ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON role_permission FROM anon, authenticated;
ALTER TABLE payroll_branch_rule ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON payroll_branch_rule FROM anon, authenticated;
ALTER TABLE payroll_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON payroll_config FROM anon, authenticated;
ALTER TABLE payroll_attendance_correction ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON payroll_attendance_correction FROM anon, authenticated;
ALTER TABLE payroll_advance ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON payroll_advance FROM anon, authenticated;
ALTER TABLE payroll_run ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON payroll_run FROM anon, authenticated;
ALTER TABLE payroll_run_line ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON payroll_run_line FROM anon, authenticated;
ALTER TABLE expense ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON expense FROM anon, authenticated;
