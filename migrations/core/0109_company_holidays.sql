-- One calendar of employer-local dates per Willow installation.
CREATE TABLE wl_company_holidays (
  date TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL
);
