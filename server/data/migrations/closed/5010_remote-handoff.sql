-- ============================================================================
-- 5010 — Remote access handoff                                     (schema v5.10)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- design/Remote_Access_Design.md §4.4. session.handoff gives a signed-in person
-- a one-time link that opens the house's remote address already signed in, so
-- it is 'self', like user.logout. Its partner, session.redeemHandoff, is in
-- PUBLIC_COMMANDS (the token is the credential) and so has no row here.

INSERT INTO authz_command (command, capability) VALUES ('session.handoff', 'self') ON CONFLICT DO NOTHING;
