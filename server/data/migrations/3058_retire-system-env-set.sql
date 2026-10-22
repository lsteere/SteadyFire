-- ============================================================================
-- 3058 — retire system.env.set   (schema v3.58)
-- Its one sender was Server Config's password fields, which saved on their own
-- inside an editor. They are part of the page's draft now and go up in its one
-- system.config.set patch, which already routes db.password and
-- email.password to .env (Config.js RUNTIME_SECRETS) after the same refusals
-- every other setting passes (design/Save_Rules_Design.md §4.2). The handler
-- is gone, so its policy row goes too, or auditPolicy() reports stale policy
-- on every boot.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

DELETE FROM authz_command WHERE command = 'system.env.set';
