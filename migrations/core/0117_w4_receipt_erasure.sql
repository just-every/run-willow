-- Keep receipt fields immutable while allowing the erasure journal to anonymize
-- a former payroll member's attribution on another employee's receipt.
DROP TRIGGER wl_w4_receipt_immutable;
CREATE TRIGGER wl_w4_receipt_immutable BEFORE UPDATE ON wl_w4_receipts
WHEN NOT EXISTS (SELECT 1 FROM wl_erasure_window)
  OR NEW.version_id IS NOT OLD.version_id
  OR NEW.recorded_at IS NOT OLD.recorded_at
  OR NEW.effective_on IS NOT OLD.effective_on
BEGIN SELECT RAISE(ABORT, 'willow_immutable'); END;
