-- ============================================================================
-- 5054 — Dismiss a line on Coming Up                           (schema v5.54)
-- Hand-written schema migration (SQLite).
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- A snooze with no time to come back is a dismissal (user, 2026-12-24): the line
-- is off this person's Coming Up for good. Everything else is a snooze's own —
-- one person's, and of ONE start (starts_at), so a reminder that is moved, and a
-- repeating one's next time, is back.
--
-- until_at    may be NULL now: dismissed.

-- SQLite cannot drop a NOT NULL, so the table is rebuilt.

CREATE TABLE organizer_snooze_new (
    user_id     text NOT NULL,
    subject_cid text NOT NULL,
    until_at    text,
    starts_at   text NOT NULL,
    CONSTRAINT organizer_snooze_pkey PRIMARY KEY (user_id, subject_cid),
    CONSTRAINT organizer_snooze_user_id_fkey FOREIGN KEY (user_id) REFERENCES user_account(user_id) ON DELETE CASCADE
);
INSERT INTO organizer_snooze_new (user_id, subject_cid, until_at, starts_at)
SELECT user_id, subject_cid, until_at, starts_at FROM organizer_snooze;
DROP TABLE organizer_snooze;
ALTER TABLE organizer_snooze_new RENAME TO organizer_snooze;
