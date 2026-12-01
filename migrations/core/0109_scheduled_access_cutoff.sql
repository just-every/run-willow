ALTER TABLE wl_case_tasks ADD COLUMN access_cutoff_at INTEGER;
ALTER TABLE wl_case_tasks ADD COLUMN access_cutoff_zone TEXT;

CREATE INDEX wl_case_tasks_access_cutoff ON wl_case_tasks(access_cutoff_at)
  WHERE status = 'open' AND superseded_at IS NULL AND access_cutoff_at IS NOT NULL;
