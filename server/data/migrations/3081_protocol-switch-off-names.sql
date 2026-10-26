-- ============================================================================
-- 3081 — Rename the protocol switch-off commands   (schema v3.81)
-- 3080 registered them as system.protocolOffCheck and system.protocolForget.
-- The check is a read, so it is named like one (system.protocol.getSwitchOff)
-- — the settings pages that ask it render a header Save, and an editor may
-- send only reads and immediate actions (test/editorSaves.test.js).
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

UPDATE authz_command SET command = 'system.protocol.getSwitchOff'
 WHERE command = 'system.protocolOffCheck';

UPDATE authz_command SET command = 'system.protocol.forget'
 WHERE command = 'system.protocolForget';
