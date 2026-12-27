-- ============================================================================
-- 5029 — The system notices say "the server", not "the house"   (schema v5.29)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- Three system routines (5002 seed, 5009) called the server "the house". Only
-- text a person has not edited is replaced — the 5008 rule.

UPDATE routine
   SET description = 'A configured audio output is no longer reported by the system. The server may have no way to sound an alarm locally.'
 WHERE system_key = 'local_audio.unreachable'
   AND description = 'A configured audio output is no longer reported by the system. The house may have no way to sound an alarm locally.';

UPDATE routine
   SET description = 'Fires when this server has lost its connection to the remote-access relay, or the relay has refused it. Phones away from home cannot reach the server until it is back; the server''s own address on the home Wi-Fi still works.'
 WHERE system_key = 'remote_access.unreachable'
   AND description = 'Fires when this server has lost its connection to the remote-access relay, or the relay has refused it. Phones away from home cannot reach the house until it is back; the house''s own address on the home Wi-Fi still works.';

UPDATE routine_action
   SET message = 'Remote access is down: phones away from home cannot reach the server. Open Server Config → Remote Access to see why.'
 WHERE action_type = 'notify'
   AND message = 'Remote access is down: phones away from home cannot reach the house. Open Server Config → Remote Access to see why.'
   AND routine_cid IN (SELECT routine_cid FROM routine WHERE system_key = 'remote_access.unreachable');

UPDATE routine
   SET description = 'Fires 14, 7 and 2 days before the server''s remote-access certificate expires, while it is failing to renew. When it expires, phones away from home cannot reach the server.'
 WHERE system_key = 'remote_access.certificate'
   AND description = 'Fires 14, 7 and 2 days before the house''s remote-access certificate expires, while it is failing to renew. When it expires, phones away from home cannot open the house.';
