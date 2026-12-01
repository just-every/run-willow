CREATE TABLE wl_benefit_deduction_rules (
  id TEXT PRIMARY KEY NOT NULL,
  person_id TEXT NOT NULL REFERENCES wl_people(id),
  code TEXT NOT NULL,
  effective_from TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  currency TEXT NOT NULL,
  approved_at INTEGER NOT NULL,
  UNIQUE (person_id, code, effective_from)
);

CREATE TABLE wl_benefit_deduction_reviews (
  id TEXT PRIMARY KEY NOT NULL,
  person_id TEXT NOT NULL REFERENCES wl_people(id),
  code TEXT NOT NULL,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL CHECK (period_end >= period_start),
  expected_cents INTEGER NOT NULL CHECK (expected_cents >= 0),
  currency TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  assignee TEXT NOT NULL REFERENCES wl_members(id),
  created_at INTEGER NOT NULL,
  UNIQUE (person_id, code, period_start, period_end, fingerprint)
);

CREATE TABLE wl_benefit_deduction_observations (
  id TEXT PRIMARY KEY NOT NULL,
  review_id TEXT NOT NULL REFERENCES wl_benefit_deduction_reviews(id),
  reference TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  position INTEGER NOT NULL CHECK (position > 0),
  recorded_at INTEGER NOT NULL,
  UNIQUE (review_id, reference),
  UNIQUE (review_id, position)
);
