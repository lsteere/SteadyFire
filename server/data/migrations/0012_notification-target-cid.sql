-- ============================================================================
-- 0012 — Notification deep-link target
-- ============================================================================
-- Adds notification_log.target_cid: the composite ID of whatever the
-- notification is about (a service/device node, a group, or a routine). The
-- in-app inbox uses it to make each notification tappable, navigating straight
-- to that subject's page. NULL = no navigable target (row stays non-clickable).
--
-- Plain ADD COLUMN is valid on both SQLite and PostgreSQL, so this is a generic
-- migration. Existing rows keep target_cid NULL.
-- ============================================================================

ALTER TABLE notification_log ADD COLUMN target_cid text;
