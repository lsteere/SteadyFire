-- ============================================================================
-- 3080 — Switching a protocol off forgets its devices   (schema v3.80)
-- A protocol switched off left every one of its devices reading offline for
-- good. Switching off now forgets them, refused while anything still uses
-- them. system.protocolOffCheck says what stands in the way;
-- system.protocolForget clears a protocol that is not running. Admin-only,
-- like the settings save that switches a protocol off.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

INSERT INTO authz_command (command, capability)
SELECT 'system.protocolOffCheck', 'system.admin'
 WHERE NOT EXISTS (SELECT 1 FROM authz_command WHERE command = 'system.protocolOffCheck');

INSERT INTO authz_command (command, capability)
SELECT 'system.protocolForget', 'system.admin'
 WHERE NOT EXISTS (SELECT 1 FROM authz_command WHERE command = 'system.protocolForget');
