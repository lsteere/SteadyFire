-- 0003_seed_retention_policy.sqlite.sql
-- Seeds the five default log-retention rules.
--
-- WHY THIS EXISTS: retention_policy was created by 0001_baseline but never
-- seeded — the defaults on existing boxes came from a hand-run
-- add_retention_policy.sql in the pre-migration era that never entered the
-- stream. The 0001+0002 squash deliberately reproduced that (empty) shipped
-- behaviour rather than change it. Consequence: a FRESH install starts with an
-- empty retention_policy, Maintenance._runSweep() early-returns on zero rules,
-- and system_log / event_log / notification_log / telemetry grow unbounded.
-- This migration closes that gap.
--
-- Bucket-3 (system defaults in a user-writable table): INSERT OR IGNORE so a
-- box that already carries these policy_ids — including this live box, whose
-- rows predate the stream — keeps its own edits and this applies as a no-op.

PRAGMA foreign_keys = OFF;

-- retention_policy (5) — system defaults; match_column NULL = rule spans the whole table
INSERT OR IGNORE INTO "retention_policy" ("policy_id", "log_table", "timestamp_column", "match_column", "match_value", "retain_days", "priority", "is_active", "description") VALUES ('retain-system_log-default', 'system_log', 'timestamp', NULL, NULL, 14, 0, 1, 'Server diagnostics — purge after 14 days');
INSERT OR IGNORE INTO "retention_policy" ("policy_id", "log_table", "timestamp_column", "match_column", "match_value", "retain_days", "priority", "is_active", "description") VALUES ('retain-event_log-default', 'event_log', 'timestamp', NULL, NULL, 90, 0, 1, 'Device / audit history — keep 90 days');
INSERT OR IGNORE INTO "retention_policy" ("policy_id", "log_table", "timestamp_column", "match_column", "match_value", "retain_days", "priority", "is_active", "description") VALUES ('retain-notification_log-default', 'notification_log', 'sent_at', NULL, NULL, 90, 0, 1, 'Notification history — keep 90 days');
INSERT OR IGNORE INTO "retention_policy" ("policy_id", "log_table", "timestamp_column", "match_column", "match_value", "retain_days", "priority", "is_active", "description") VALUES ('retain-telemetry-default', 'telemetry', 'recorded_at', NULL, NULL, 14, 0, 1, 'Raw telemetry — keep 14 days of fine detail');
INSERT OR IGNORE INTO "retention_policy" ("policy_id", "log_table", "timestamp_column", "match_column", "match_value", "retain_days", "priority", "is_active", "description") VALUES ('retain-telemetry_rollup-default', 'telemetry_rollup', 'bucket', NULL, NULL, 730, 0, 1, 'Hourly telemetry rollup — keep ~2 years');

PRAGMA foreign_keys = ON;
