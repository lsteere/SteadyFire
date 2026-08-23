-- ============================================================================
-- 2056 — a notice can name more than one device           (schema v2.56)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- Notification.fireOffline no longer fires per device: it collects the
-- transitions of one outage and sends a single notice naming them all, with
-- {source_device_name} holding a phrase ("Kitchen Light, Porch Sensor and 3
-- more") instead of one name. See fireOffline for why the bundle lives there.
--
-- ★ THE TEMPLATES HAD SINGULAR GRAMMAR BAKED IN. "Device {source_device_name}
-- is offline" reads "Device Kitchen Light, Porch Sensor and 3 more is offline"
-- the moment the token holds more than one name. The token cannot fix that —
-- the sentence around it is the part that assumes one device — so the seeded
-- sentences become count-neutral: the names are a SUBJECT the line labels, not
-- a noun the line conjugates a verb for. That shape reads correctly at one
-- device and at twelve, which is the whole requirement.
--
-- ⚠ EXACT-TEXT REPLACE, NOT json_set, AND THAT IS THE POINT. These sentences are
-- user-editable — they live in the Tell Someone step's params since 2039 — and a
-- house that already reworded its offline notice must keep its wording. REPLACE
-- against the seeded string is a no-op on anything else, so this migration can
-- only ever touch a sentence nobody has changed. (params is `text` in both
-- dialects, which is why one file serves both.)
--
-- ⚠ ASCII SEPARATOR in the critical line, deliberately: an em dash mojibakes to
-- "Â-" the first time a non-UTF-8-clean transport touches the string, and this
-- one is bound for email and TTS. Same reason cidName joins with " - ".
--
-- ⚠ THE ROUTINE NAMES ARE LEFT ALONE ("Device Offline"), and they are what the
-- email subject and the inbox title still say. A label naming a category reads
-- as a category at any count; it is only the SENTENCE that had a verb to agree
-- with. Renaming them would also rename rows a user may already refer to.

UPDATE routine_action
   SET params = REPLACE(params,
           'Device {source_device_name} is offline',
           'Offline: {source_device_name}')
 WHERE action_type = 'notify'
   AND routine_cid IN (SELECT routine_cid FROM routine WHERE system_key = 'node.offline');

UPDATE routine_action
   SET params = REPLACE(params,
           'CRITICAL: {source_device_name} is offline',
           'CRITICAL - offline: {source_device_name}')
 WHERE action_type = 'notify'
   AND routine_cid IN (SELECT routine_cid FROM routine WHERE system_key = 'node.offline.critical');

UPDATE routine_action
   SET params = REPLACE(params,
           'Device {source_device_name} is back online.',
           'Back online: {source_device_name}')
 WHERE action_type = 'notify'
   AND routine_cid IN (SELECT routine_cid FROM routine WHERE system_key = 'node.online');
