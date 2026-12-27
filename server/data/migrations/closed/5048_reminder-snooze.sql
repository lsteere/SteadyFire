-- ============================================================================
-- 5048 — Snooze a reminder on Coming Up                        (schema v5.48)
-- Hand-written schema migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- One person putting a line on Coming Up away until later (user, 2026-12-22):
-- a reminder, a holiday or special date, or a to-do item with a due date. Only
-- Coming Up reads it — the date, its notice and its place on the Calendar are
-- untouched, and nobody it is shared with is affected.
--
-- subject_cid  the reminder ('Entry.…'), special date ('Hol.…') or to-do item
--              ('Item.…')
-- until_at     when it comes back: 'YYYY-MM-DD HH:MM' on the server clock
-- starts_at    the start it was snoozed at: 'YYYY-MM-DD', or with ' HH:MM' when
--              timed. A snooze is of ONE time at ONE start: a reminder moved to
--              another day or time, and next year's birthday, is not snoozed.
--
-- Not columns on organizer_date_notice: a row there IS a choice of notice, and
-- your own reminder and a to-do item never have one.

CREATE TABLE organizer_snooze (
    user_id     text NOT NULL,
    subject_cid text NOT NULL,
    until_at    text NOT NULL,
    starts_at   text NOT NULL,
    CONSTRAINT organizer_snooze_pkey PRIMARY KEY (user_id, subject_cid),
    CONSTRAINT organizer_snooze_user_id_fkey FOREIGN KEY (user_id) REFERENCES user_account(user_id) ON DELETE CASCADE
);

INSERT INTO authz_command (command, capability) VALUES ('organizer.setSnooze', 'organizer') ON CONFLICT DO NOTHING;
