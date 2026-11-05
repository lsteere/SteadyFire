-- ============================================================================
-- 4011 — the Matter notices name what can actually happen   (schema v4.11)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- Matter runs inside the server now, so there is no connection to another program
-- to lose. What is left is Matter failing to open, including when it refuses a
-- store that disagrees with the devices in the database. Text a person has changed
-- is left alone.

UPDATE routine SET name = 'Matter Could Not Start'
 WHERE system_key = 'matter.unreachable' AND name = 'Matter Server Unreachable';
UPDATE routine SET description = 'Matter could not start. Matter devices cannot be controlled until this is fixed.'
 WHERE system_key = 'matter.unreachable'
   AND description = 'The connection to matterjs-server is down. Matter devices cannot be controlled.';
UPDATE routine_action SET message = 'Matter could not start. Matter devices cannot be controlled until this is fixed.'
 WHERE message = 'Matterjs-server is unreachable. Matter devices are offline.'
   AND routine_cid IN (SELECT routine_cid FROM routine WHERE system_key = 'matter.unreachable');

UPDATE routine SET name = 'Matter Running Again'
 WHERE system_key = 'matter.reachable' AND name = 'Matter Server Restored';
UPDATE routine_action SET message = 'Matter is running again.'
 WHERE message = 'Matter server is back online.'
   AND routine_cid IN (SELECT routine_cid FROM routine WHERE system_key = 'matter.reachable');
