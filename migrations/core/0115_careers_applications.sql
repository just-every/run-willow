-- One receipt per submission, scoped to an opening. The random form key is
-- never stored in plaintext and an email address is never a deduplication key.
ALTER TABLE wl_hiring_applications ADD COLUMN careers_request_hash TEXT;
CREATE UNIQUE INDEX wl_careers_request ON wl_hiring_applications(opening_id, careers_request_hash)
  WHERE careers_request_hash IS NOT NULL;

-- Public submissions have no Willow member. Preserve all existing event
-- identities, sequence numbers and erasure-aware immutability.
CREATE TABLE wl_hiring_events_with_applicants (
 seq INTEGER PRIMARY KEY AUTOINCREMENT, application_id TEXT NOT NULL REFERENCES wl_hiring_applications(id),
 actor TEXT REFERENCES wl_members(id), kind TEXT NOT NULL,
 from_stage TEXT, to_stage TEXT NOT NULL, at INTEGER NOT NULL, agent_label TEXT,
 CHECK (actor IS NOT NULL OR kind='created')
);
INSERT INTO wl_hiring_events_with_applicants(seq,application_id,actor,kind,from_stage,to_stage,at,agent_label)
 SELECT seq,application_id,actor,kind,from_stage,to_stage,at,agent_label FROM wl_hiring_events;
DROP TABLE wl_hiring_events;
ALTER TABLE wl_hiring_events_with_applicants RENAME TO wl_hiring_events;
CREATE TRIGGER wl_hiring_events_no_delete BEFORE DELETE ON wl_hiring_events
 WHEN NOT EXISTS (SELECT 1 FROM wl_erasure_window) BEGIN SELECT RAISE(ABORT,'willow_immutable'); END;
CREATE TRIGGER wl_hiring_events_no_update BEFORE UPDATE ON wl_hiring_events
 WHEN NOT EXISTS (SELECT 1 FROM wl_erasure_window) BEGIN SELECT RAISE(ABORT,'willow_immutable'); END;
