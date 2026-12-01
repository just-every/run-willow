CREATE INDEX wl_hiring_applications_by_opening ON wl_hiring_applications(opening_id, created_at, id);
CREATE INDEX wl_hiring_events_by_application_date ON wl_hiring_events(application_id, at DESC, seq DESC);
