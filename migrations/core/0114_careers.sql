ALTER TABLE wl_hiring_openings ADD COLUMN posting_status TEXT NOT NULL DEFAULT 'draft'
  CHECK (posting_status IN ('draft', 'approved', 'published', 'closed'));
ALTER TABLE wl_hiring_openings ADD COLUMN posting_description TEXT;
ALTER TABLE wl_hiring_openings ADD COLUMN posting_location TEXT;
ALTER TABLE wl_hiring_openings ADD COLUMN posting_pay_min INTEGER CHECK (posting_pay_min > 0);
ALTER TABLE wl_hiring_openings ADD COLUMN posting_pay_max INTEGER CHECK (posting_pay_max >= posting_pay_min);
ALTER TABLE wl_hiring_openings ADD COLUMN posting_pay_period TEXT CHECK (posting_pay_period IN ('hour', 'year'));
CREATE INDEX wl_careers_postings ON wl_hiring_openings(posting_status, name);
