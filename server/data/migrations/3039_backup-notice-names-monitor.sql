-- ============================================================================
-- 3039 — the backup notice names the page the Backup card is on   (schema v3.39)
-- Server Config was renamed System Settings, and Backup (with Power) moved off
-- it onto the System Monitor: the machine's upkeep, not how the house behaves.
-- 3034's "Backups Not Working" system routine still sends people to
-- "Server Config → Backup", a page name that no longer exists.
--
-- REPLACE on the phrase only, so a message the user has reworded keeps their
-- wording; one that no longer contains the phrase is left untouched.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

UPDATE routine_action
   SET params = REPLACE(params, 'Open Server Config → Backup', 'Open System Monitor → Backup')
 WHERE routine_cid = 'Rout.687389a7-7127-4fc3-8af5-cf1a1a234f5a'
   AND params LIKE '%Open Server Config → Backup%';

UPDATE routine
   SET description = REPLACE(description, 'Open Server Config → Backup', 'Open System Monitor → Backup')
 WHERE routine_cid = 'Rout.687389a7-7127-4fc3-8af5-cf1a1a234f5a'
   AND description LIKE '%Open Server Config → Backup%';
