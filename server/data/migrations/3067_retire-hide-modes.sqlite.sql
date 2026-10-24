-- ============================================================================
-- 3067 — "Show Modes" is no longer a per-person preference   (schema v3.67)
-- Modes became a feature switch on System Settings › Features, for the whole
-- house: off, they stay out of sight until something uses one (Mode.inUse).
-- The per-person `hide_modes` key has no reader now, so it leaves every
-- account. Measured 2026-10-24: one account on this box carries it (0).
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

UPDATE user_account
   SET settings = json_remove(settings, '$.hide_modes')
 WHERE json_extract(settings, '$.hide_modes') IS NOT NULL;
