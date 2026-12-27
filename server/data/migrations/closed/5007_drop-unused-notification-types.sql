-- ============================================================================
-- 5007 — drop the 'reminder' and 'mode_change' notification types   (schema v5.7)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- Both sat in the Notification Preferences matrix as "coming soon" with nothing
-- producing them. Mode-change notices will not be built, and a date's reminder
-- is set on the date itself, per person, so neither keeps a matrix row. Any
-- preference stored under them is governed by no switch on screen.

DELETE FROM notification_pref WHERE event_type IN ('reminder', 'mode_change');
