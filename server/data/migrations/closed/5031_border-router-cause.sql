-- ============================================================================
-- 5031 — The border router's outage notice names its cause   (schema v5.31)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- "Thread border router is unreachable" said nothing about why. The health
-- check now passes the cause as {message} when it knows one (design/
-- Network_Radio_Design.md §6): its radio is not on the network, is in use by
-- another server, no longer answers as a Thread radio, or no border router for
-- the network can be heard. At the END of the sentence, so an outage with no
-- known cause leaves nothing missing in the middle. Only a sentence a person
-- has not edited is replaced — the 5008 rule.

UPDATE routine_action
   SET message = 'Thread border router is unreachable. Thread devices are offline. {message}'
 WHERE action_type = 'notify'
   AND message = 'Thread border router is unreachable. Thread devices are offline.'
   AND routine_cid IN (SELECT routine_cid FROM routine WHERE system_key = 'border_router.unreachable');
