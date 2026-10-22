-- ============================================================================
-- 3056 — Device Offline tells the app   (schema v3.56)
-- The seed shipped the node.offline system routine as email + tts only. A
-- fresh install has neither SMTP nor a speech service, so the step reached
-- nobody — Broken.js correctly flagged it "Email not set up", and a device
-- going offline told no one. Every other system routine carries
-- app_notification; this one now does too, and keeps email + tts for boxes
-- that set them up.
--
-- ★ Matches the shipped value EXACTLY, so an owner's edit is kept.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

UPDATE routine_action
   SET params = '{"channels":["app_notification","email","tts"],"message":"Offline: {source_device_name}","audience":["role:admin"],"annunciator_cid":"@speaker"}'
 WHERE routine_cid = (SELECT routine_cid FROM routine WHERE system_key = 'node.offline')
   AND execution_order = 1
   AND params = '{"channels":["email","tts"],"message":"Offline: {source_device_name}","audience":["role:admin"],"annunciator_cid":"@speaker"}';
