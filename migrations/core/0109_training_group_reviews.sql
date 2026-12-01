-- The roster fingerprint binds the review without retaining employee rows in it.
CREATE TABLE wl_training_group_reviews (
 id TEXT PRIMARY KEY,
 created_by TEXT NOT NULL,
 created_at INTEGER NOT NULL,
 course_id TEXT NOT NULL REFERENCES wl_training_courses(id),
 job_title TEXT NOT NULL,
 location_id TEXT NOT NULL REFERENCES wl_locations(id),
 due_date TEXT NOT NULL,
 as_of TEXT NOT NULL,
 roster_hash TEXT NOT NULL,
 applied_at INTEGER
);
