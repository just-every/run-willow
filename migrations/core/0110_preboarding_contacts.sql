CREATE TABLE wl_preboard_packet_types (
  id TEXT PRIMARY KEY,
  role TEXT NOT NULL COLLATE NOCASE,
  work_state TEXT NOT NULL,
  required_fields TEXT NOT NULL,
  UNIQUE (role, work_state)
);

-- Each invitation keeps the requirements in effect when it was sent.
-- Existing invitations have no contact step and keep their EEO-only behavior.
CREATE TABLE wl_preboard_contacts (
  packet_id TEXT PRIMARY KEY REFERENCES wl_preboard_packets(id),
  role TEXT NOT NULL,
  work_state TEXT NOT NULL,
  required_fields TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'awaiting' CHECK (status IN ('awaiting', 'submitted', 'returned', 'approved')),
  revision INTEGER NOT NULL DEFAULT 0,
  details TEXT,
  correction TEXT,
  updated_at INTEGER NOT NULL
);
