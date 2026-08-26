-- ============================================================================
-- 2061 — a service can see what uses it   (schema v2.61)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- The reverse of the cid reference registry: everything currently pointing AT
-- one service. It backs the two behaviors lenses, which until now listed only
-- the relationships someone had remembered to wire up by hand — so an override
-- indicator switched a plug that showed nothing, and a contact sensor stood
-- between a door and a thrown bolt with its own page silent about it.
--
-- 'read', matching interlock.getAll: it returns cids and a kind, resolves no
-- names, carries no values, and answers only about wiring the same page already
-- shows in its other cards. Anyone who can open the page can see it.
--
-- Without a row here the handler fails closed and is hidden from every role,
-- and auditPolicy() reports it on each boot as an unlisted command.
INSERT INTO authz_command (command, capability) VALUES ('device.getUsedBy', 'read');
