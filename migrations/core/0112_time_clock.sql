-- A week's shifts and their break intervals share one revision. Submitting the
-- week freezes the reviewed punches and their total in the same row.
CREATE TABLE wl_timesheets (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES wl_people(id),
  week_start TEXT NOT NULL,
  timezone TEXT NOT NULL,
  shifts TEXT NOT NULL CHECK (json_valid(shifts) AND json_type(shifts) = 'array'),
  clock_open INTEGER NOT NULL CHECK (clock_open IN (0,1)),
  revision INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted','approved')),
  worked_ms INTEGER CHECK (worked_ms >= 0),
  created_at INTEGER NOT NULL,
  submitted_at INTEGER,
  approved_at INTEGER,
  approved_by TEXT REFERENCES wl_members(id),
  UNIQUE (person_id, week_start),
  CHECK (status = 'draft' OR clock_open = 0),
  CHECK ((status = 'draft' AND submitted_at IS NULL AND worked_ms IS NULL)
      OR (status <> 'draft' AND submitted_at IS NOT NULL AND worked_ms IS NOT NULL)),
  CHECK ((status = 'approved' AND approved_at IS NOT NULL AND approved_by IS NOT NULL)
      OR (status <> 'approved' AND approved_at IS NULL AND approved_by IS NULL))
);
CREATE UNIQUE INDEX wl_timesheets_one_open ON wl_timesheets(person_id) WHERE clock_open = 1;
CREATE TRIGGER wl_timesheets_freeze
  BEFORE UPDATE OF shifts, clock_open, worked_ms, submitted_at, week_start, timezone ON wl_timesheets
  WHEN OLD.status <> 'draft'
  BEGIN SELECT RAISE(ABORT, 'willow_immutable'); END;
CREATE TRIGGER wl_timesheets_close
  BEFORE UPDATE OF status, approved_at ON wl_timesheets
  WHEN OLD.status = 'approved' OR (OLD.status = 'submitted' AND NEW.status <> 'approved')
  BEGIN SELECT RAISE(ABORT, 'willow_immutable'); END;
