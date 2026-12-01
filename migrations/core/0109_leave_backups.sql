CREATE TABLE wl_leave_backups (
  id TEXT PRIMARY KEY,
  approver_member_id TEXT NOT NULL REFERENCES wl_members(id),
  backup_member_id TEXT NOT NULL REFERENCES wl_members(id),
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER,
  CHECK (approver_member_id <> backup_member_id),
  CHECK (start_date <= end_date)
);

CREATE INDEX wl_leave_backups_window ON wl_leave_backups(approver_member_id, start_date, end_date) WHERE revoked_at IS NULL;
