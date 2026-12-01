CREATE TABLE wl_shifts (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES wl_people(id),
  start_at TEXT NOT NULL,
  end_at TEXT NOT NULL CHECK (end_at > start_at),
  revision INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL,
  published_at INTEGER
);
CREATE INDEX wl_shifts_person_start ON wl_shifts(person_id, start_at);

CREATE TRIGGER wl_guard_shift_outcomes BEFORE INSERT ON wl_guard
WHEN NEW.ok IS NOT 1
BEGIN
  SELECT CASE NEW.code
    WHEN 'shift_overlap' THEN RAISE(ABORT, 'willow_guard_shift_overlap')
    WHEN 'shift_outside_employment' THEN RAISE(ABORT, 'willow_guard_shift_outside_employment')
    WHEN 'roster_changed' THEN RAISE(ABORT, 'willow_guard_roster_changed')
  END;
END;
