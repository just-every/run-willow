CREATE TABLE wl_texas_new_hire_receipts (
  period_id TEXT PRIMARY KEY REFERENCES wl_periods(id),
  entity_id TEXT NOT NULL REFERENCES wl_legal_entities(id),
  entity_name TEXT NOT NULL,
  employee_name TEXT NOT NULL,
  start_date TEXT NOT NULL,
  due_date TEXT NOT NULL,
  receipt TEXT NOT NULL CHECK (length(trim(receipt)) BETWEEN 1 AND 120),
  recorded_by TEXT NOT NULL,
  recorded_at INTEGER NOT NULL
);
