-- Give the schedule vocabulary one word per kind, all the way down to the data.
-- See the .sqlite.sql variant for the full rationale; this file differs only in
-- the mechanics PostgreSQL does better: it can rename an index and a constraint
-- in place, where SQLite has to drop and recreate the index.

-- ── The Allow entity: tables, column, index, constraints ─────────────────────
ALTER TABLE schedule RENAME TO schedule_allow;
ALTER TABLE schedule_allow RENAME COLUMN schedule_cid TO schedule_allow_cid;
ALTER TABLE schedule_allow RENAME CONSTRAINT schedule_pkey TO schedule_allow_pkey;

ALTER TABLE schedule_segment RENAME TO schedule_allow_segment;
ALTER TABLE schedule_allow_segment RENAME COLUMN schedule_cid TO schedule_allow_cid;
ALTER TABLE schedule_allow_segment
    RENAME CONSTRAINT schedule_segment_pkey TO schedule_allow_segment_pkey;

ALTER INDEX idx_schedule_segment_cid RENAME TO idx_schedule_allow_segment_cid;

-- ── The cid prefix: Sch -> SchAllow ──────────────────────────────────────────
UPDATE schedule_allow
   SET schedule_allow_cid = 'SchAllow.' || substr(schedule_allow_cid, 5)
 WHERE schedule_allow_cid LIKE 'Sch.%';

UPDATE schedule_allow_segment
   SET schedule_allow_cid = 'SchAllow.' || substr(schedule_allow_cid, 5)
 WHERE schedule_allow_cid LIKE 'Sch.%';

UPDATE watch_mod
   SET ref_cid = 'SchAllow.' || substr(ref_cid, 5)
 WHERE ref_cid LIKE 'Sch.%';

-- ── The value renames ────────────────────────────────────────────────────────
UPDATE watch_mod    SET modifier     = 'schedule_allow' WHERE modifier     = 'schedule';
UPDATE watch_source SET fire_mode    = 'schedule_do'    WHERE fire_mode    = 'schedule';
UPDATE event_log    SET initiated_by = 'schedule_do'    WHERE initiated_by = 'schedule';

-- ── Authorization rows follow the command names ──────────────────────────────
-- authz_command is keyed by the wire command string; a command with no row FAILS
-- CLOSED, so these must move with the rename or the Allow page denies everyone.
UPDATE authz_command SET command = 'schedule_allow.getAll' WHERE command = 'schedule.getAll';
UPDATE authz_command SET command = 'schedule_allow.get'    WHERE command = 'schedule.get';
UPDATE authz_command SET command = 'schedule_allow.create' WHERE command = 'schedule.create';
UPDATE authz_command SET command = 'schedule_allow.update' WHERE command = 'schedule.update';
UPDATE authz_command SET command = 'schedule_allow.delete' WHERE command = 'schedule.delete';
UPDATE authz_command SET command = 'schedule_allow.status' WHERE command = 'schedule.status';
