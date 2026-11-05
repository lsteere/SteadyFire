-- ============================================================================
-- 4012 — our border router switches network as its own action   (schema v4.12)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- network.select only records a choice now, and devices are moved one at a time.
-- Moving this server's own radio is the last step and a separate command, kept
-- to the same capability as choosing the network.

INSERT OR IGNORE INTO authz_command (command, capability) VALUES ('network.switchBorderRouter', 'system.admin');
