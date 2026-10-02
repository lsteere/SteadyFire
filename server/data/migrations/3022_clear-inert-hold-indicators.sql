-- ============================================================================
-- 3022 — clear hold indicators left under a mode of Off   (schema v3.22)
-- A hold indicator lights only while a user override holds, and a service
-- whose override is Off (0, or never set) never holds — yet setting the mode
-- back to Off used to leave the indicator saved. It did nothing, but the
-- used-by registry still reported it on the indicator service's own page, and
-- once the User Override card hid itself there was no way left to clear it.
-- Saving a mode that engages no hold now clears the indicator
-- (DeviceService.dropOverrideIndicator); this clears the ones already stranded.
--
-- No hold can be running on these rows (Off never arms one), so there is no
-- lit indicator to switch off first.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

UPDATE service_settings
   SET override_indicator_cid  = NULL,
       override_indicator_type = 'cluster'
 WHERE override_indicator_cid IS NOT NULL
   AND COALESCE(user_override_seconds, 0) = 0;
