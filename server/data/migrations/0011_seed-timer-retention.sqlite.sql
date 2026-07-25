-- ============================================================================
-- 0011 — seed timer retention
-- Hand-written data/schema migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- WHY THIS EXISTS: `timer` had no retention rule, so every fired and cancelled
-- timer accumulated forever — one removed node alone left 43 of them behind.
-- Nothing reads a timer that is not active (Timer.js loads only
-- status = 'active' at boot; no command exposes timer history), and what the
-- timer actually did is already recorded in event_log, which has its own
-- 90-day rule. So a completed timer row is residue, not history.
--
-- TWO RULES, because an active timer must survive regardless of age — a user
-- can set an ad-hoc timer weeks out, and pruning that row would silently
-- cancel it. Maintenance._pruneTable evaluates rules priority DESC and lets a
-- higher rule "claim" its rows so lower rules exclude them: the priority-10
-- rule claims every active timer with a retention window it can never reach,
-- and the priority-0 default then governs only what is left (fired/cancelled).
--
-- Bucket-3 (system defaults in a user-writable table): INSERT OR IGNORE on
-- fixed policy_ids, so a box that already carries these rows keeps its edits.

-- Protective rule — claims active timers so the default below never sees them.
INSERT OR IGNORE INTO "retention_policy" ("policy_id", "log_table", "timestamp_column", "match_column", "match_value", "retain_days", "priority", "is_active", "description") VALUES ('retain-timer-active', 'timer', 'created_at', 'status', 'active', 36500, 10, 1, 'Pending timers — kept while active, whatever their age');

-- Default rule — fired and cancelled timers age out.
INSERT OR IGNORE INTO "retention_policy" ("policy_id", "log_table", "timestamp_column", "match_column", "match_value", "retain_days", "priority", "is_active", "description") VALUES ('retain-timer-default', 'timer', 'created_at', NULL, NULL, 30, 0, 1, 'Fired / cancelled timers — purge after 30 days');
