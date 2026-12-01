-- Benefits elections use the shared immutable request and decision queue.
CREATE TABLE wl_self_changes_benefits (
 id TEXT PRIMARY KEY, person_id TEXT NOT NULL REFERENCES wl_people(id), kind TEXT NOT NULL CHECK(kind IN ('legalName','dependent','personal','document','customField','goal','review','recordRow','training','performanceEntry','benefits')),
 row_id TEXT, before_json TEXT NOT NULL CHECK(json_valid(before_json)), after_json TEXT NOT NULL CHECK(json_valid(after_json)),
 source_revision TEXT NOT NULL, table_version_id TEXT, requested_by TEXT NOT NULL, requested_at INTEGER NOT NULL, due_date TEXT NOT NULL
);
CREATE TABLE wl_self_decisions_benefits (
 change_id TEXT PRIMARY KEY REFERENCES wl_self_changes_benefits(id), outcome TEXT NOT NULL CHECK(outcome IN ('approved','rejected')),
 decided_by TEXT NOT NULL, decided_at INTEGER NOT NULL, comment TEXT NOT NULL
);
CREATE TABLE wl_self_reconciliation_benefits (
 change_id TEXT PRIMARY KEY REFERENCES wl_self_changes_benefits(id), reference TEXT NOT NULL, recorded_by TEXT NOT NULL, recorded_at INTEGER NOT NULL
);
INSERT INTO wl_self_changes_benefits SELECT * FROM wl_self_changes;
INSERT INTO wl_self_decisions_benefits SELECT * FROM wl_self_decisions;
INSERT INTO wl_self_reconciliation_benefits SELECT * FROM wl_self_reconciliation;
DROP TABLE wl_self_reconciliation;
DROP TABLE wl_self_decisions;
DROP TABLE wl_self_changes;
ALTER TABLE wl_self_changes_benefits RENAME TO wl_self_changes;
ALTER TABLE wl_self_decisions_benefits RENAME TO wl_self_decisions;
ALTER TABLE wl_self_reconciliation_benefits RENAME TO wl_self_reconciliation;
CREATE TRIGGER wl_self_changes_immutable BEFORE UPDATE ON wl_self_changes WHEN NOT EXISTS(SELECT 1 FROM wl_erasure_window) BEGIN SELECT RAISE(ABORT,'willow_immutable'); END;
CREATE TRIGGER wl_self_changes_keep BEFORE DELETE ON wl_self_changes WHEN NOT EXISTS(SELECT 1 FROM wl_erasure_window) BEGIN SELECT RAISE(ABORT,'willow_immutable'); END;
CREATE TRIGGER wl_self_decisions_immutable BEFORE UPDATE ON wl_self_decisions WHEN NOT EXISTS(SELECT 1 FROM wl_erasure_window) BEGIN SELECT RAISE(ABORT,'willow_immutable'); END;
CREATE TRIGGER wl_self_decisions_keep BEFORE DELETE ON wl_self_decisions WHEN NOT EXISTS(SELECT 1 FROM wl_erasure_window) BEGIN SELECT RAISE(ABORT,'willow_immutable'); END;
CREATE TRIGGER wl_self_reconciliation_immutable BEFORE UPDATE ON wl_self_reconciliation WHEN NOT EXISTS(SELECT 1 FROM wl_erasure_window) BEGIN SELECT RAISE(ABORT,'willow_immutable'); END;
CREATE TRIGGER wl_self_reconciliation_keep BEFORE DELETE ON wl_self_reconciliation WHEN NOT EXISTS(SELECT 1 FROM wl_erasure_window) BEGIN SELECT RAISE(ABORT,'willow_immutable'); END;

CREATE TABLE wl_benefit_life_events (
 change_id TEXT PRIMARY KEY REFERENCES wl_self_changes(id),
 event_type TEXT NOT NULL CHECK(event_type IN ('marriage','birth')),
 event_date TEXT NOT NULL,
 dependent_name TEXT NOT NULL,
 dependent_birth_date TEXT NOT NULL,
 carrier TEXT NOT NULL,
 plan TEXT NOT NULL,
 effective_date TEXT NOT NULL CHECK(effective_date >= event_date)
);
CREATE TABLE wl_benefit_files (
 change_id TEXT NOT NULL REFERENCES wl_benefit_life_events(change_id),
 kind TEXT NOT NULL CHECK(kind IN ('evidence','confirmation')),
 filename TEXT NOT NULL,
 size INTEGER NOT NULL CHECK(size BETWEEN 1 AND 1000000),
 content_base64 TEXT NOT NULL,
 reference TEXT CHECK((kind='confirmation') = (reference IS NOT NULL)),
 recorded_by TEXT NOT NULL,
 recorded_at INTEGER NOT NULL,
 PRIMARY KEY(change_id,kind)
);

CREATE TRIGGER wl_benefit_life_events_immutable BEFORE UPDATE ON wl_benefit_life_events BEGIN SELECT RAISE(ABORT,'willow_immutable'); END;
CREATE TRIGGER wl_benefit_life_events_keep BEFORE DELETE ON wl_benefit_life_events WHEN NOT EXISTS(SELECT 1 FROM wl_erasure_window) BEGIN SELECT RAISE(ABORT,'willow_immutable'); END;
CREATE TRIGGER wl_benefit_files_immutable BEFORE UPDATE ON wl_benefit_files WHEN NOT EXISTS(SELECT 1 FROM wl_erasure_window) BEGIN SELECT RAISE(ABORT,'willow_immutable'); END;
CREATE TRIGGER wl_benefit_files_keep BEFORE DELETE ON wl_benefit_files WHEN NOT EXISTS(SELECT 1 FROM wl_erasure_window) BEGIN SELECT RAISE(ABORT,'willow_immutable'); END;
