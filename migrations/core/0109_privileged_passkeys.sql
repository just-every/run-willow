CREATE TABLE wl_passkey_policy (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  revision INTEGER NOT NULL DEFAULT 0
);
INSERT INTO wl_passkey_policy (singleton) VALUES (1);

CREATE TABLE wl_passkeys (
  member_id TEXT PRIMARY KEY REFERENCES wl_members(id) ON DELETE CASCADE,
  operator_id TEXT NOT NULL REFERENCES oa_operators(id) ON DELETE CASCADE,
  credential_id TEXT NOT NULL UNIQUE,
  public_key TEXT NOT NULL,
  counter INTEGER NOT NULL CHECK (counter >= 0),
  created_at INTEGER NOT NULL
);

CREATE TABLE wl_passkey_challenges (
  session_id TEXT PRIMARY KEY REFERENCES oa_sessions(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES wl_members(id) ON DELETE CASCADE,
  challenge TEXT NOT NULL,
  policy_revision INTEGER NOT NULL,
  ceremony TEXT NOT NULL CHECK (ceremony IN ('register', 'authenticate')),
  expires_at INTEGER NOT NULL
);

CREATE TABLE wl_passkey_sessions (
  session_id TEXT PRIMARY KEY REFERENCES oa_sessions(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES wl_passkeys(member_id) ON DELETE CASCADE,
  proof_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

-- Session and policy changes invalidate both in-progress ceremonies and proofs.
CREATE TRIGGER wl_passkey_revoke_session AFTER UPDATE OF revoked_at ON oa_sessions
WHEN NEW.revoked_at IS NOT NULL
BEGIN
  DELETE FROM wl_passkey_challenges WHERE session_id = NEW.id;
  DELETE FROM wl_passkey_sessions WHERE session_id = NEW.id;
END;

CREATE TRIGGER wl_passkey_change_policy AFTER UPDATE OF enabled ON wl_passkey_policy
WHEN OLD.enabled <> NEW.enabled
BEGIN
  DELETE FROM wl_passkey_challenges;
  DELETE FROM wl_passkey_sessions;
END;
