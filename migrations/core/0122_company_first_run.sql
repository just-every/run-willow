-- Company answers already configure the employer. Finish setup when the
-- bootstrap transaction creates its designated owner, for local and hosted
-- claims alike. Restored and manually configured installations confirm as usual.
CREATE TRIGGER wl_finish_company_setup AFTER INSERT ON oa_operators
WHEN NEW.role = 'owner' AND NEW.status = 'active'
  AND EXISTS (SELECT 1 FROM oa_bootstrap WHERE claim_id = NEW.id)
  AND EXISTS (SELECT 1 FROM wl_audit WHERE action = 'first_run.employer' AND actor = 'system:installer')
  AND NOT EXISTS (SELECT 1 FROM rer_portability_state WHERE import_job IS NOT NULL OR applying = 1)
BEGIN
  INSERT INTO oa_first_run (singleton, completed_by, completed_at)
  VALUES (1, NEW.id, NEW.created_at) ON CONFLICT (singleton) DO NOTHING;
END;
