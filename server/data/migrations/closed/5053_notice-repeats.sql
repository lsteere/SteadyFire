-- ============================================================================
-- 5053 — A repeated notice is one line with a count            (schema v5.53)
-- Hand-written schema migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- A notice that says again what one still waiting on the Notifications card
-- says is counted on that line instead of adding another (user, 2026-12-23).
-- Notification.postAppNotification is the one writer.
--
-- seen_count  how many times it has arrived; 1 = once
-- first_at    when it first arrived; NULL until it repeats. sent_at is the
--             LATEST time, so a repeat moves the line to the top.

ALTER TABLE notification_log ADD COLUMN seen_count integer NOT NULL DEFAULT 1;
ALTER TABLE notification_log ADD COLUMN first_at text;
