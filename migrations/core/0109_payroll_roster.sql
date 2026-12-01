ALTER TABLE wl_periods ADD COLUMN payroll_roster_changed_at INTEGER;
CREATE TRIGGER wl_periods_payroll_roster_changed
AFTER UPDATE OF payroll_id, start_date, end_date ON wl_periods
WHEN OLD.payroll_id IS NOT NEW.payroll_id OR OLD.start_date IS NOT NEW.start_date OR OLD.end_date IS NOT NEW.end_date
BEGIN
  UPDATE wl_periods SET payroll_roster_changed_at = unixepoch() * 1000 WHERE id = NEW.id;
END;

-- The latest manual observation for each employment period in a pay period.
CREATE TABLE wl_payroll_roster_evidence (
  id TEXT PRIMARY KEY,
  period_id TEXT NOT NULL REFERENCES wl_periods(id),
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL CHECK (period_end >= period_start),
  source_revision TEXT NOT NULL,
  observed_on TEXT NOT NULL,
  employment_status TEXT NOT NULL CHECK (employment_status IN ('active', 'former')),
  pay_basis TEXT NOT NULL CHECK (pay_basis IN ('salary', 'hourly')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  currency TEXT NOT NULL,
  recorded_at INTEGER NOT NULL,
  UNIQUE (period_id, period_start, period_end)
);
