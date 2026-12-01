-- Preserve already-issued links on upgrade. The archive excludes portal_hash,
-- so restoring a packet preserves its work without restoring the bearer link.
ALTER TABLE wl_preboard_packets ADD COLUMN portal_hash TEXT CHECK (length(portal_hash) = 64);
UPDATE wl_preboard_packets SET portal_hash = token_hash WHERE status = 'active';
CREATE UNIQUE INDEX wl_preboard_portal_hash ON wl_preboard_packets(portal_hash) WHERE portal_hash IS NOT NULL;
