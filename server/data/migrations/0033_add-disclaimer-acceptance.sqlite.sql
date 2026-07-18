-- ============================================================================
-- 0033 — add disclaimer acceptance
-- Hand-written data/schema migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- Per-account liability/suitability disclaimer acceptance (blocking gate,
-- shown once per user on login; disclaimer_version lets a future material
-- rewrite of the disclaimer force re-acceptance). NULL = not yet accepted,
-- including every pre-existing account — nobody is grandfathered in.
ALTER TABLE user_account ADD COLUMN disclaimer_accepted_at text;
ALTER TABLE user_account ADD COLUMN disclaimer_version text;

INSERT INTO authz_command (command, capability) VALUES
    ('user.acceptDisclaimer', 'self');
