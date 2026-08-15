-- ============================================================================
-- 2037 — the alert tables retire                          (schema v2.37)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- Phase 5, the teardown. Migration 2036 converted all eighteen alerts into
-- routines and re-pointed `fireSystem` at `routine.system_key`; the tables have
-- been inert since. This removes them, and with them the last rows that name a
-- command nothing answers.
--
-- ★ THE TABLES OUTLIVED THE CONVERSION ON PURPOSE. Keeping them through one
-- release meant a mistake found in the meantime was recoverable by reading the
-- rows the conversion was derived from. Nothing has needed them, so they go.

-- ── The authz rows go FIRST, and not only for tidiness ──────────────────────
-- ⚠ A CAPABILITY ROW FOR A COMMAND THAT NO LONGER EXISTS IS NOT INERT. It is
-- what a permissions screen enumerates, so leaving these behind would offer an
-- admin nine switches that grant access to nothing — the same class of thing as
-- a setting whose only power is to contradict its own description.
--
-- Seeded by migration 2002, one per alert command plus `notification.fire`,
-- which had no client caller even before this.
DELETE FROM authz_command
 WHERE command LIKE 'alert.%'
    OR command = 'notification.fire';

-- ── The tables ──────────────────────────────────────────────────────────────
-- alert_action carries `ON DELETE CASCADE` to alert_, so order matters only in
-- that dropping the child first means no cascade has to run at all.
--
-- ⚠ NOTHING ELSE REFERENCES THEM. Checked before writing: the `action` table's
-- rows were rewritten to 'Rout.…' in 2036, `notification_log` was cleared in the
-- same migration, and `CidReferences` had exactly one entry pointing here
-- (alert_action.target_cid) which is deleted in this release. There is no
-- foreign key into either table from anywhere else in the schema.
DROP TABLE alert_action;
DROP TABLE alert_;
