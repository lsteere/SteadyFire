-- ============================================================================
-- 5039 — Move all is removed                                      (schema v5.39)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- The Thread card's Move all (5033) is gone by decision (user, 2026-12-10):
-- devices are moved one at a time. Its first real run showed why — each device
-- that did not make it needed a person to look at it (one out of range, one
-- whose firmware will not change networks), and a person moving them one by one
-- can choose the order from what they know of the house. A single Move stays.
-- Its handlers are gone; without these rows going too, auditPolicy() reports
-- stale policy every boot.

DELETE FROM authz_command WHERE command = 'network.moveAll';
DELETE FROM authz_command WHERE command = 'network.stopMoveAll';
