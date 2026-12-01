-- An invitation belongs to one application and never creates an operator or person.
CREATE TABLE wl_hiring_offers (
 id TEXT PRIMARY KEY,
 application_id TEXT NOT NULL REFERENCES wl_hiring_applications(id),
 application_revision INTEGER NOT NULL,
 template_id TEXT NOT NULL REFERENCES wl_sign_templates(id),
 hr_member TEXT NOT NULL,
 snapshot TEXT NOT NULL CHECK(json_valid(snapshot)),
 approved_sha256 TEXT NOT NULL,
 current_file TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('draft','invited','accepted','signed','declined','withdrawn')),
 revision INTEGER NOT NULL DEFAULT 1,
 created_at INTEGER NOT NULL,
 expires_at INTEGER NOT NULL,
 token_hash TEXT UNIQUE,
 delivery TEXT CHECK(delivery IN ('accepted','development','failed','refused','uncertain')),
 candidate_evidence TEXT CHECK(candidate_evidence IS NULL OR json_valid(candidate_evidence)),
 certificate TEXT CHECK(certificate IS NULL OR json_valid(certificate)),
 proposal_id TEXT UNIQUE,
 filed_person TEXT,
 filed_version TEXT
);
CREATE INDEX wl_hiring_offers_application ON wl_hiring_offers(application_id, created_at);

CREATE TABLE wl_hiring_offer_files (
 id TEXT PRIMARY KEY,
 offer_id TEXT NOT NULL REFERENCES wl_hiring_offers(id),
 sha256 TEXT NOT NULL,
 size INTEGER NOT NULL,
 created_at INTEGER NOT NULL,
 -- Reviews are redeemable only at the exact offer revision by the same signer.
 offer_revision INTEGER,
 signer_binding TEXT,
 values_json TEXT CHECK(values_json IS NULL OR json_valid(values_json))
);
CREATE INDEX wl_hiring_offer_files_offer ON wl_hiring_offer_files(offer_id);
