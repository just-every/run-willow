CREATE TRIGGER wl_guard_shift_hold BEFORE INSERT ON wl_guard
WHEN NEW.ok IS NOT 1 AND NEW.code = 'shift_held'
BEGIN
  SELECT RAISE(ABORT, 'willow_guard_shift_held');
END;
