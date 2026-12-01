DROP TRIGGER wl_periods_payroll_roster_changed;
CREATE TRIGGER wl_periods_payroll_roster_changed
AFTER UPDATE OF person_id, payroll_id, start_date, end_date ON wl_periods
WHEN OLD.person_id IS NOT NEW.person_id OR OLD.payroll_id IS NOT NEW.payroll_id
  OR OLD.start_date IS NOT NEW.start_date OR OLD.end_date IS NOT NEW.end_date
BEGIN
  UPDATE wl_periods SET payroll_roster_changed_at = MAX(
    COALESCE(OLD.payroll_roster_changed_at, OLD.created_at) + 1,
    unixepoch() * 1000 + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)
  ) WHERE id = NEW.id;
END;

CREATE INDEX wl_periods_payroll_id ON wl_periods(payroll_id) WHERE payroll_id IS NOT NULL;
