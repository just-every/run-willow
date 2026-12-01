CREATE TABLE wl_hiring_private_versions (
 application_id TEXT NOT NULL REFERENCES wl_hiring_applications(id),
 version INTEGER NOT NULL CHECK(version > 0),
 notes TEXT NOT NULL,
 pay_expectations TEXT NOT NULL,
 recorded_by TEXT NOT NULL REFERENCES wl_members(id),
 recorded_at INTEGER NOT NULL,
 PRIMARY KEY(application_id,version)
);
CREATE TRIGGER wl_hiring_private_versions_no_update BEFORE UPDATE ON wl_hiring_private_versions
 WHEN NOT EXISTS (SELECT 1 FROM wl_erasure_window) BEGIN SELECT RAISE(ABORT,'willow_immutable'); END;
CREATE TRIGGER wl_hiring_private_versions_no_delete BEFORE DELETE ON wl_hiring_private_versions
 WHEN NOT EXISTS (SELECT 1 FROM wl_erasure_window) BEGIN SELECT RAISE(ABORT,'willow_immutable'); END;

CREATE UNIQUE INDEX wl_hiring_application_opening ON wl_hiring_applications(id,opening_id);
CREATE TABLE wl_hiring_private_reviewers (
 application_id TEXT NOT NULL,
 opening_id TEXT NOT NULL,
 member_id TEXT NOT NULL,
 granted_at INTEGER NOT NULL,
 PRIMARY KEY(application_id,member_id),
 FOREIGN KEY(application_id,opening_id) REFERENCES wl_hiring_applications(id,opening_id),
 FOREIGN KEY(opening_id,member_id) REFERENCES wl_hiring_team(opening_id,member_id) ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX wl_hiring_private_reviewers_team ON wl_hiring_private_reviewers(opening_id,member_id);
