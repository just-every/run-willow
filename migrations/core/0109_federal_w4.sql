-- Federal W-4 custody is separate from personnel documents and payroll exports.
-- The assembled PDF is the sole copy of the employee's tax answers.
CREATE TABLE wl_w4_versions (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL REFERENCES wl_cases(id),
  version INTEGER NOT NULL CHECK (version > 0),
  form_year INTEGER NOT NULL,
  signed_by TEXT NOT NULL,
  signed_at INTEGER NOT NULL,
  signed_on TEXT NOT NULL,
  pdf BLOB NOT NULL,
  sha256 TEXT NOT NULL,
  UNIQUE (case_id, version)
);

CREATE TABLE wl_w4_receipts (
  version_id TEXT PRIMARY KEY REFERENCES wl_w4_versions(id),
  recorded_by TEXT NOT NULL,
  recorded_at INTEGER NOT NULL,
  effective_on TEXT NOT NULL
);

CREATE TRIGGER wl_w4_version_immutable BEFORE UPDATE ON wl_w4_versions
BEGIN SELECT RAISE(ABORT, 'willow_immutable'); END;
CREATE TRIGGER wl_w4_receipt_immutable BEFORE UPDATE ON wl_w4_receipts
BEGIN SELECT RAISE(ABORT, 'willow_immutable'); END;
