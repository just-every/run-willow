CREATE TABLE wl_benefit_offers (
  id TEXT PRIMARY KEY,
  period_id TEXT NOT NULL UNIQUE REFERENCES wl_periods(id),
  plan TEXT NOT NULL CHECK (length(trim(plan)) > 0),
  deadline TEXT NOT NULL,
  offered_by TEXT NOT NULL REFERENCES wl_members(id),
  offered_at INTEGER NOT NULL,
  choice TEXT CHECK (choice IN ('elect', 'waive')),
  responded_at INTEGER,
  carrier_reference TEXT,
  coverage_start TEXT,
  confirmed_by TEXT REFERENCES wl_members(id),
  confirmed_at INTEGER,
  CHECK ((choice IS NULL) = (responded_at IS NULL)),
  CHECK (
    (confirmed_at IS NULL AND carrier_reference IS NULL AND coverage_start IS NULL AND confirmed_by IS NULL)
    OR (confirmed_at IS NOT NULL AND choice IS 'elect' AND carrier_reference IS NOT NULL
        AND length(trim(carrier_reference)) > 0 AND coverage_start IS NOT NULL AND confirmed_by IS NOT NULL)
  )
);
