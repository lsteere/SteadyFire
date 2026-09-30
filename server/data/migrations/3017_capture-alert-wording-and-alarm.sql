-- ============================================================================
-- 3017 — capture alert wording and alarm   (schema v3.17)
-- Three system alerts edited on the live box become the default everywhere
-- (user decision at the 0.5.2 cut, release Step 2c):
--   node.offline.critical  "Critical device offline: …" and a shorter description
--   matter.unreachable     names matterjs-server, the thing actually down
--   network.unreachable    also plays alarm.wav
-- Volume, TTS and speaker choices on those rows stay per-install.
--
-- ★ Each UPDATE matches the value a fresh install shipped, EXACTLY. An install
-- whose owner already edited that alert keeps the edit — this changes only rows
-- nobody has touched. The live box already holds the new values, so it is a
-- no-op there.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

UPDATE routine
   SET description = 'Fires when a device flagged critical goes offline.'
 WHERE system_key  = 'node.offline.critical'
   AND description = 'Fires when a device flagged critical goes offline. Emergency — bypasses notification suppression.';

UPDATE routine_action
   SET params = '{"channels":["app_notification","email","tts"],"message":"Critical device offline: {source_device_name}","audience":["all"],"annunciator_cid":"@speaker","Volume":80}'
 WHERE routine_cid = (SELECT routine_cid FROM routine WHERE system_key = 'node.offline.critical')
   AND execution_order = 1
   AND params = '{"channels":["app_notification","email","tts"],"message":"CRITICAL - offline: {source_device_name}","audience":["all"],"annunciator_cid":"@speaker","Volume":80}';

UPDATE routine_action
   SET params = '{"channels":["app_notification","email","tts"],"message":"Matterjs-server is unreachable. Matter devices are offline.","audience":["role:admin"],"annunciator_cid":"@speaker","Volume":80}'
 WHERE routine_cid = (SELECT routine_cid FROM routine WHERE system_key = 'matter.unreachable')
   AND execution_order = 1
   AND params = '{"channels":["app_notification","email","tts"],"message":"Matter server is unreachable. Matter devices are offline.","audience":["role:admin"],"annunciator_cid":"@speaker","Volume":80}';

UPDATE routine_action
   SET params = '{"channels":["app_notification","email","tts","sound"],"message":"Network connection is down.","audience":["role:admin"],"annunciator_cid":"@speaker","Sound":"alarm.wav"}'
 WHERE routine_cid = (SELECT routine_cid FROM routine WHERE system_key = 'network.unreachable')
   AND execution_order = 1
   AND params = '{"channels":["app_notification","email","tts"],"message":"Network connection is down.","audience":["role:admin"],"annunciator_cid":"@speaker"}';
