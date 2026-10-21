-- ============================================================================
-- 3050 — time in state: a duration is a reading; time Ranges go   (schema v3.50)
-- design/Time_In_State_Design.md
--
-- How long a state has lasted is a reading of its own — a DURATION, named by
-- its reading plus the state: "<attribute_cid>~Open", or a group's
-- "Group.<uuid>:0~Open" (shared/cid.js durationCid). Its value is the seconds
-- since the service entered that state, and a Range on it is an ordinary one
-- that measures 'duration' in seconds. The second kind of Range — range_.kind
-- 'time', timing range_.timed_value on the reading itself — is retired.
--
-- Every time Range is carried over, nothing re-pointed by hand: it becomes a
-- duration Range with the same bands; each reading wearing it now wears it on
-- that state's duration; each band When on it names that duration. Measured
-- 2026-10-20: this box has one ("Door Left Open" on All Door Sensors, one
-- watch); the remote Pi has never run 3044.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

UPDATE range_attach
   SET value_cid = value_cid || '~' || (SELECT timed_value FROM range_ r WHERE r.range_cid = range_attach.range_cid)
 WHERE range_cid IN (SELECT range_cid FROM range_ WHERE kind = 'time' AND timed_value IS NOT NULL);

UPDATE watch_source
   SET target_cid = target_cid || '~' || (SELECT timed_value FROM range_ r WHERE r.range_cid = watch_source.range_cid)
 WHERE target_type = 'band'
   AND range_cid IN (SELECT range_cid FROM range_ WHERE kind = 'time' AND timed_value IS NOT NULL);

UPDATE range_ SET measures = 'duration', unit = 's', settle = 0 WHERE kind = 'time';

-- SQLite cannot drop a column a CHECK names, so range_ is rebuilt.
CREATE TABLE range_new (
    range_cid        text NOT NULL,
    name             text NOT NULL,
    measures         text NOT NULL,
    unit             text,
    settle           real NOT NULL DEFAULT 0,
    description      text,
    created_at       text NOT NULL,
    CONSTRAINT range_pkey PRIMARY KEY (range_cid)
);

INSERT INTO range_new (range_cid, name, measures, unit, settle, description, created_at)
SELECT range_cid, name, measures, unit, settle, description, created_at FROM range_;

DROP TABLE range_;
ALTER TABLE range_new RENAME TO range_;
