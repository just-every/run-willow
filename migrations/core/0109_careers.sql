-- Existing internal openings start as unpublished drafts.
ALTER TABLE wl_hiring_openings ADD COLUMN posting_status TEXT NOT NULL DEFAULT 'draft'
 CHECK (posting_status IN ('draft','approved','published','closed'));
ALTER TABLE wl_hiring_openings ADD COLUMN posting_department TEXT;
ALTER TABLE wl_hiring_openings ADD COLUMN posting_location TEXT;
ALTER TABLE wl_hiring_openings ADD COLUMN posting_employment_type TEXT;
ALTER TABLE wl_hiring_openings ADD COLUMN posting_description TEXT;
ALTER TABLE wl_hiring_openings ADD COLUMN posting_pay_basis TEXT CHECK (posting_pay_basis IN ('salary','hourly'));
ALTER TABLE wl_hiring_openings ADD COLUMN posting_pay_min_cents INTEGER CHECK (posting_pay_min_cents > 0);
ALTER TABLE wl_hiring_openings ADD COLUMN posting_pay_max_cents INTEGER CHECK (posting_pay_max_cents >= posting_pay_min_cents);

-- Retry custody follows the application through export, restore and erasure.
ALTER TABLE wl_hiring_applications ADD COLUMN careers_request_hash TEXT;
CREATE UNIQUE INDEX wl_hiring_careers_request ON wl_hiring_applications(opening_id,careers_request_hash)
 WHERE careers_request_hash IS NOT NULL;
