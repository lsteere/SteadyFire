-- ============================================================================
-- 3020 — every Switch event shows in the Event Viewer's tidy view (schema v3.20)
-- 3019 hid InitialPress, LongRelease and MultiPressOngoing as by-products of the
-- press they begin or end. That broke the way a new button is learned: press
-- it, read the log, and use what appeared as the watch source. Each of those is
-- a DISTINCT trigger — InitialPress fires before release (the most responsive
-- choice), LongRelease is "let go to stop dimming" — and the tidy view is what
-- a person is looking at when they learn the device.
--
-- The rule hide_by_default now follows (stated in Catalog.js): hide only what
-- nobody would choose as a watch source because the tidy view already shows
-- the same fact another way. Switch CurrentPosition stays hidden — it only
-- shadows these events.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

UPDATE cluster_event_dict SET hide_by_default = 0
WHERE protocol = 'Matter' AND cluster_id = 59;
