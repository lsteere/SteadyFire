-- ============================================================================
-- 2087 — the clock belongs to the house                    (schema v2.87)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- Timezone stops being a per-person preference. It is now one server setting,
-- `config.location.timezone`, sitting beside the coordinates it has always
-- belonged with.
--
-- ★★ THE SPLIT WAS PRODUCING TWO TIMES FOR ONE EVENT. The scheduler has never
-- read this setting: ScheduleDoEngine, CurveFollower and ScheduleAllow all call
-- getHours()/getDay() on the process clock, so "fire at 8:00 PM" has always
-- meant 8:00 PM on the box. The stored per-user zone reached display only —
-- and only the half of display that formats an INSTANT. formatClock() renders a
-- schedule's wall-clock string untouched, by design. So on one screen a Do said
-- "8:00 PM" (box time) while the event log said "11:00 PM" (the reader's zone)
-- for the very firing that Do caused.
--
-- ★ time_format and date_format STAY per-user, and the difference is the whole
-- rule: 12h-vs-24h is how this person likes to read a clock, while the zone is
-- which clock the house is on — the same class of fact as latitude, which was
-- already a server setting on the same settings card. A traveller reading the
-- back-door log wants house time, not hotel time.
--
-- Nothing is preserved on the way out. The default this column ever held was
-- the box's own resolved zone (UserService.defaultSettings), which is exactly
-- what the server keeps using when config names no zone — so dropping the key
-- changes no displayed time on any install that never overrode it, and on one
-- that did, it corrects the disagreement above.
UPDATE user_account
   SET settings = json_remove(settings, '$.timezone')
 WHERE settings IS NOT NULL;
