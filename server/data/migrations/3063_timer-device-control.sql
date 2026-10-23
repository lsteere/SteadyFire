-- ============================================================================
-- 3063 — a device timer is a device control                (schema v3.63)
-- timer.set and timer.cancel sat under watch.author, so anyone allowed to
-- switch a light could not say "off in 30 minutes" from its page, and could see
-- running timers on Home (timer.list is `read`) without being able to cancel
-- them.
--
-- Neither reaches further than device.control already does. An ad-hoc timer
-- only sends 'on' or 'off' to its target later, through the same chokepoint as
-- cluster.setState (interlocks included). Cancelling one leaves the target as it
-- is; cancelling an override timer is releasing a manual hold, which
-- override.hold.release already grants.
--
-- Only a row still at its old capability moves, so an edit made on the
-- Security Policy page stands.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

UPDATE authz_command SET capability = 'device.control'
 WHERE capability = 'watch.author' AND command IN ('timer.set', 'timer.cancel');
