ALTER TABLE wl_case_tasks ADD COLUMN assigned_member_id TEXT REFERENCES wl_members(id);

CREATE TABLE wl_i9_revisions (
  case_id TEXT NOT NULL REFERENCES wl_cases(id),
  section INTEGER NOT NULL CHECK (section IN (1, 2)),
  version INTEGER NOT NULL CHECK (version > 0),
  section_one_version INTEGER,
  data TEXT NOT NULL CHECK (json_valid(data)),
  signer_id TEXT NOT NULL,
  signed_name TEXT NOT NULL,
  attestation TEXT NOT NULL,
  form_edition TEXT NOT NULL,
  signed_at INTEGER NOT NULL,
  signed_on TEXT NOT NULL,
  PRIMARY KEY (case_id, section, version),
  CHECK ((section = 1 AND section_one_version IS NULL) OR
         (section = 2 AND section_one_version IS NOT NULL))
);

CREATE TRIGGER wl_i9_revision_update BEFORE UPDATE ON wl_i9_revisions
BEGIN SELECT RAISE(ABORT, 'signed I-9 revisions are immutable'); END;
CREATE TRIGGER wl_i9_revision_delete BEFORE DELETE ON wl_i9_revisions
WHEN NOT EXISTS (SELECT 1 FROM wl_erasure_window)
BEGIN SELECT RAISE(ABORT, 'signed I-9 revisions are immutable'); END;

CREATE TABLE wl_i9_everify_events (
  case_id TEXT NOT NULL REFERENCES wl_cases(id),
  version INTEGER NOT NULL CHECK (version > 0),
  status TEXT NOT NULL CHECK (status IN ('submitted', 'pending', 'mismatch', 'authorized', 'closed')),
  reference TEXT NOT NULL,
  recorded_by TEXT NOT NULL,
  recorded_at INTEGER NOT NULL,
  PRIMARY KEY (case_id, version)
);

CREATE TRIGGER wl_i9_everify_update BEFORE UPDATE ON wl_i9_everify_events
BEGIN SELECT RAISE(ABORT, 'E-Verify history is immutable'); END;
CREATE TRIGGER wl_i9_everify_delete BEFORE DELETE ON wl_i9_everify_events
WHEN NOT EXISTS (SELECT 1 FROM wl_erasure_window)
BEGIN SELECT RAISE(ABORT, 'E-Verify history is immutable'); END;
