ALTER TABLE wl_members ADD COLUMN locale TEXT NOT NULL DEFAULT 'en-US'
  CHECK (locale IN ('en-US', 'es-US'));
