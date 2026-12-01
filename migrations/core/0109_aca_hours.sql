-- One employer-reported hours-of-service input per employee and calendar month.
CREATE TABLE wl_aca_hours (
  person_id TEXT NOT NULL REFERENCES wl_people(id),
  month TEXT NOT NULL,
  minutes INTEGER NOT NULL CHECK (minutes >= 0),
  source_reference TEXT NOT NULL,
  revision TEXT NOT NULL,
  recorded_at INTEGER NOT NULL,
  PRIMARY KEY (month, person_id)
);
CREATE INDEX wl_aca_hours_person ON wl_aca_hours(person_id);
