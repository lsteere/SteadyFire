-- ============================================================================
-- 5006 — dates on the Organizer, and Coming Up on Home   (schema v5.6)
-- Hand-written schema migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- design/Dates_Design.md §3. A date is an organizer_entry of type 'date', so it
-- rides organizer.sync (offline, shared on its own, merged, archived) like any
-- other entry. Days and times are wall-clock text on the house clock.
-- A date stores its END, never a length (D19).

ALTER TABLE organizer_entry ADD COLUMN start_date     text;      -- 'YYYY-MM-DD'
ALTER TABLE organizer_entry ADD COLUMN start_time     text;      -- 'HH:MM'; NULL = all day
ALTER TABLE organizer_entry ADD COLUMN end_date       text;      -- NULL = the start's day
ALTER TABLE organizer_entry ADD COLUMN end_time       text;      -- timed dates only
ALTER TABLE organizer_entry ADD COLUMN notice_days    integer;   -- the creator's notice
ALTER TABLE organizer_entry ADD COLUMN repeats_yearly integer DEFAULT 0 NOT NULL;

-- A person's own notice for a date (§3.2). A row naming a special date is that
-- person CHOOSING to see it; a row naming a date entry shared with them
-- overrides the creator's notice for them alone.
CREATE TABLE organizer_date_notice (
    user_id     text    NOT NULL,
    subject_cid text    NOT NULL,
    notice_days integer NOT NULL,
    CONSTRAINT organizer_date_notice_pkey PRIMARY KEY (user_id, subject_cid),
    CONSTRAINT organizer_date_notice_user_id_fkey FOREIGN KEY (user_id) REFERENCES user_account(user_id) ON DELETE CASCADE
);

INSERT OR IGNORE INTO authz_command (command, capability) VALUES ('organizer.getDateNotices', 'organizer');
INSERT OR IGNORE INTO authz_command (command, capability) VALUES ('organizer.setDateNotice',  'organizer');
INSERT OR IGNORE INTO authz_command (command, capability) VALUES ('organizer.getDateOptions', 'organizer');
