-- Company answers configure a fresh employer before its designated owner
-- claims it. The pending marker stays local to this installation.
CREATE TABLE wl_company_setup_pending (singleton INTEGER PRIMARY KEY CHECK (singleton = 1));

CREATE TRIGGER wl_finish_company_setup AFTER INSERT ON oa_operators
WHEN NEW.role = 'owner' AND NEW.status = 'active'
  AND EXISTS (SELECT 1 FROM oa_bootstrap WHERE claim_id = NEW.id)
  AND EXISTS (SELECT 1 FROM wl_company_setup_pending WHERE singleton = 1)
  AND NOT EXISTS (SELECT 1 FROM rer_portability_state WHERE import_job IS NOT NULL OR applying = 1)
BEGIN
  INSERT INTO oa_first_run (singleton, completed_by, completed_at)
  VALUES (1, NEW.id, NEW.created_at) ON CONFLICT (singleton) DO NOTHING;
  DELETE FROM wl_company_setup_pending WHERE singleton = 1;
END;
