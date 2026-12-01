ALTER TABLE wl_case_tasks ADD COLUMN access_cutoff_armed INTEGER NOT NULL DEFAULT 0 CHECK (access_cutoff_armed IN (0, 1));

-- Preserve pending cutoffs on an in-place upgrade. Archive transfers pause them.
UPDATE wl_case_tasks SET access_cutoff_armed = 1
  WHERE status = 'open' AND superseded_at IS NULL AND access_cutoff_at IS NOT NULL;
