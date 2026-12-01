-- Ending access (including via a leaver task) clears dated approval authority.
CREATE TRIGGER wl_leave_backups_end_access
AFTER UPDATE OF status ON wl_members
WHEN NEW.status = 'ended' AND OLD.status <> 'ended'
BEGIN
  UPDATE wl_leave_backups SET revoked_at = unixepoch() * 1000
  WHERE revoked_at IS NULL AND NEW.id IN (approver_member_id, backup_member_id);
END;

UPDATE wl_leave_backups SET revoked_at = unixepoch() * 1000
WHERE revoked_at IS NULL AND EXISTS (
  SELECT 1 FROM wl_members m WHERE m.status = 'ended' AND m.id IN (approver_member_id, backup_member_id)
);
