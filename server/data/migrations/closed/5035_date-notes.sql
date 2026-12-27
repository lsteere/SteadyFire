-- ============================================================================
-- 5035 — A note on one year of a holiday or special date      (schema v5.35)
-- Hand-written migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- A holiday or special date opens the reminder sheet, and what is typed in its
-- Details is kept for THAT YEAR as an ordinary reminder (organizer_entry, type
-- 'date', on the day it fell) tied to the date by this column (user,
-- 2026-12-09). Sharing, offline capture, sync and the sheet are the reminder's.
--
-- special_date_cid   the date the reminder is a note on; NULL for every other
--                    reminder. KEPT when the date is deleted (CidReferences):
--                    the note then stands alone as a one-time reminder on its
--                    day, under the date's name.

ALTER TABLE organizer_entry ADD COLUMN special_date_cid text;
