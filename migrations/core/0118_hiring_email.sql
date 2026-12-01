CREATE TABLE wl_hiring_email_templates (
 kind TEXT PRIMARY KEY CHECK (kind IN ('acknowledgment','rejection')),
 revision INTEGER NOT NULL DEFAULT 1,
 subject TEXT NOT NULL,
 body TEXT NOT NULL
);

INSERT INTO wl_hiring_email_templates(kind,subject,body) VALUES
 ('acknowledgment','We received your application for {{opening_name}}','Hi {{candidate_name}},

Thank you for applying for {{opening_name}}. We received your application and appreciate your interest.'),
 ('rejection','Your application for {{opening_name}}','Hi {{candidate_name}},

Thank you for applying for {{opening_name}}. We have decided not to move forward with your application. We appreciate the time you put into applying.');

CREATE TABLE wl_hiring_email_deliveries (
 id TEXT PRIMARY KEY,
 application_id TEXT NOT NULL REFERENCES wl_hiring_applications(id),
 kind TEXT NOT NULL REFERENCES wl_hiring_email_templates(kind),
 template_revision INTEGER NOT NULL,
 attempted_at INTEGER NOT NULL,
 status TEXT NOT NULL CHECK (status IN ('pending','accepted','development','refused','failed','unconfirmed')),
 failure TEXT,
 UNIQUE(application_id,kind)
);
