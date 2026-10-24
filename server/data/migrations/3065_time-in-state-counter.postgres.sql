-- ============================================================================
-- 3065 — no "Open for" readings: the counter is a plain chip   (schema v3.65)
-- design/Time_In_State_Design.md §9
--
-- Since 3060 no watch reads a Range on an "Open for" duration, so such a Range
-- was a second "too long" nothing acted on — free to disagree with the watch's
-- own. Durations stop being readings: no "<attribute_cid>~<State>" cid, no
-- Range measuring 'duration'. What stays is one plain counter per timed
-- service, "Open · 23m" (placement item 'time_in_state', hidden by default),
-- read from the clock a watch's "for at least" reads.
--
-- Duration Ranges and their bands and attachments go, as does any placement
-- chosen for a duration. Rows that named one keep their history, pointed at
-- the attribute the duration timed. Measured 2026-10-23: this box has no
-- duration Range left, 1 placement, 9 log rows; the remote Pi never had one.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

DELETE FROM range_band
 WHERE range_cid IN (SELECT range_cid FROM range_ WHERE measures = 'duration');
DELETE FROM range_attach
 WHERE range_cid IN (SELECT range_cid FROM range_ WHERE measures = 'duration');
DELETE FROM range_ WHERE measures = 'duration';

DELETE FROM range_attach WHERE strpos(value_cid, '~') > 0;
DELETE FROM reading_placement WHERE strpos(item_key, '~') > 0;

UPDATE event_log
   SET target_cid = substr(target_cid, 1, strpos(target_cid, '~') - 1)
 WHERE strpos(target_cid, '~') > 0;
UPDATE watch_source
   SET target_cid = substr(target_cid, 1, strpos(target_cid, '~') - 1)
 WHERE strpos(target_cid, '~') > 0;
