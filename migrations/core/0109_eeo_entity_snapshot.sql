-- Worker classification applies to the entire employment period, like its legal entity.
-- Existing periods are unclassified, and older EEO runs keep their original scope and rows.
ALTER TABLE wl_periods ADD COLUMN worker_classification TEXT CHECK (worker_classification IN ('w2', '1099'));
ALTER TABLE wl_eeo_runs ADD COLUMN entity_id TEXT REFERENCES wl_legal_entities(id);
ALTER TABLE wl_eeo_runs ADD COLUMN entity_name TEXT;
ALTER TABLE wl_eeo_run_rows ADD COLUMN worker_classification TEXT CHECK (worker_classification = 'w2');
