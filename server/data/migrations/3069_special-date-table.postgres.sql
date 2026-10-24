-- ============================================================================
-- 3069 — every special date is a row with a cid   (schema v3.69)
-- A schedule named its date BY NAME, inside JSON: a Do moment's
-- watch_source.time_spec carried special_date {name, offset_days}, an Allow
-- segment's recurrence carried {type:'holiday', name, offset_days}. Rename,
-- delete, or switch off the set a date came from, and the name matched nothing
-- — the schedule never fired, and nothing said so: the cid registry cannot see
-- a reference inside JSON.
--
-- Now:
--   holiday_set    the sets a house can opt into (which are ON stays
--                  config.holiday_sets)
--   special_date   EVERY date — the sets' (seeded, with fixed cids, so
--                  Thanksgiving is the same cid on every install) and the
--                  user's own (moved from holiday_custom, cids kept). A set
--                  date's rule is columns: fixed, nth_weekday, last_weekday,
--                  easter.
--   watch_source.special_date_cid / special_offset_days
--                  a Do moment's date, out of time_spec (the rest of the time
--                  spec refers to nothing and stays JSON)
--   schedule_allow_segment recurrence → columns, its special_date_cid among
--                  them
--
-- A stored name is matched to its date case-insensitively, a set's date
-- before a user's, as the old resolver did. A name matching nothing gets a
-- cid that names nothing, so the watch reports dangling instead of losing its
-- anchor (a moment with no date and no days fires EVERY day). Measured
-- 2026-10-24: this box has one Do on "Independence Day" and no holiday Allow
-- segment.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

CREATE TABLE holiday_set (
    set_code text    NOT NULL,
    label    text    NOT NULL,
    sort     integer NOT NULL,
    CONSTRAINT holiday_set_pkey PRIMARY KEY (set_code)
);

INSERT INTO holiday_set (set_code, label, sort) VALUES
    ('US_FEDERAL',  'US Federal',  1),
    ('US_CULTURAL', 'US Cultural', 2);

CREATE TABLE special_date (
    special_date_cid text    NOT NULL,
    name             text    NOT NULL,
    -- NULL: one of the user's own dates.
    set_code         text,
    -- fixed (month, day) · nth_weekday (month, weekday 0=Sun, nth) ·
    -- last_weekday (month, weekday) · easter
    rule             text    NOT NULL,
    month            integer,
    day              integer,
    weekday          integer,
    nth              integer,
    -- A user's one-off date; NULL recurs every year.
    year             integer,
    sort             integer NOT NULL DEFAULT 0,
    created_at       text    NOT NULL,
    CONSTRAINT special_date_pkey PRIMARY KEY (special_date_cid)
);

INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, sort, created_at) VALUES
    ('Hol.01a16cba-67f1-74aa-9939-2e6b79f39150', 'New Year''s Day',             'US_FEDERAL',  'fixed',         1,  1,    NULL, NULL,  1, '2026-10-24T00:00:00.000Z'),
    ('Hol.01a16cba-67fd-765e-8785-ef6cdc19851d', 'Martin Luther King Jr. Day',  'US_FEDERAL',  'nth_weekday',   1,  NULL, 1,    3,     2, '2026-10-24T00:00:00.000Z'),
    ('Hol.01a16cba-67ff-73ab-a29d-ee3884dd033d', 'Presidents'' Day',            'US_FEDERAL',  'nth_weekday',   2,  NULL, 1,    3,     3, '2026-10-24T00:00:00.000Z'),
    ('Hol.01a16cba-6802-7c87-80d5-14f7543c4fc8', 'Memorial Day',                'US_FEDERAL',  'last_weekday',  5,  NULL, 1,    NULL,  4, '2026-10-24T00:00:00.000Z'),
    ('Hol.01a16cba-6804-7454-a671-019b711a9e9f', 'Juneteenth',                  'US_FEDERAL',  'fixed',         6,  19,   NULL, NULL,  5, '2026-10-24T00:00:00.000Z'),
    ('Hol.01a16cba-6806-7a5f-ae01-751132fcdafd', 'Independence Day',            'US_FEDERAL',  'fixed',         7,  4,    NULL, NULL,  6, '2026-10-24T00:00:00.000Z'),
    ('Hol.01a16cba-6808-7081-973b-6c8c55aecf6e', 'Labor Day',                   'US_FEDERAL',  'nth_weekday',   9,  NULL, 1,    1,     7, '2026-10-24T00:00:00.000Z'),
    ('Hol.01a16cba-680b-7760-9667-1e0321ae9ac1', 'Columbus Day',                'US_FEDERAL',  'nth_weekday',   10, NULL, 1,    2,     8, '2026-10-24T00:00:00.000Z'),
    ('Hol.01a16cba-680d-7eac-9dcb-83cd52d6a9f5', 'Veterans Day',                'US_FEDERAL',  'fixed',         11, 11,   NULL, NULL,  9, '2026-10-24T00:00:00.000Z'),
    ('Hol.01a16cba-680f-79e3-9dd5-90acd6404d7f', 'Thanksgiving',                'US_FEDERAL',  'nth_weekday',   11, NULL, 4,    4,    10, '2026-10-24T00:00:00.000Z'),
    ('Hol.01a16cba-6811-7e0f-baa1-e98a90443a81', 'Christmas',                   'US_FEDERAL',  'fixed',         12, 25,   NULL, NULL, 11, '2026-10-24T00:00:00.000Z'),
    ('Hol.01a16cba-6814-79ff-84f4-74667aed3795', 'Valentine''s Day',            'US_CULTURAL', 'fixed',         2,  14,   NULL, NULL,  1, '2026-10-24T00:00:00.000Z'),
    ('Hol.01a16cba-6816-75c0-87a9-bca4f5c8cddd', 'St. Patrick''s Day',          'US_CULTURAL', 'fixed',         3,  17,   NULL, NULL,  2, '2026-10-24T00:00:00.000Z'),
    ('Hol.01a16cba-6818-7008-bb41-4617ed333644', 'Easter',                      'US_CULTURAL', 'easter',        NULL, NULL, NULL, NULL, 3, '2026-10-24T00:00:00.000Z'),
    ('Hol.01a16cba-681a-7eb6-b3e1-5581bf9f1943', 'Mother''s Day',               'US_CULTURAL', 'nth_weekday',   5,  NULL, 0,    2,     4, '2026-10-24T00:00:00.000Z'),
    ('Hol.01a16cba-681c-7d88-89ab-f3643f166d7b', 'Father''s Day',               'US_CULTURAL', 'nth_weekday',   6,  NULL, 0,    3,     5, '2026-10-24T00:00:00.000Z'),
    ('Hol.01a16cba-681e-7f17-ab85-8447ff1a699d', 'Halloween',                   'US_CULTURAL', 'fixed',         10, 31,   NULL, NULL,  6, '2026-10-24T00:00:00.000Z'),
    ('Hol.01a16cba-6820-78c3-bf8d-6cf254d6b3e9', 'Christmas Eve',               'US_CULTURAL', 'fixed',         12, 24,   NULL, NULL,  7, '2026-10-24T00:00:00.000Z'),
    ('Hol.01a16cba-6823-75ac-a767-8591021eccbc', 'New Year''s Eve',             'US_CULTURAL', 'fixed',         12, 31,   NULL, NULL,  8, '2026-10-24T00:00:00.000Z');

INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, year, created_at)
SELECT holiday_id, name, NULL, 'fixed', month, day, year,
       COALESCE(created_at, '2026-10-24T00:00:00.000Z')
  FROM holiday_custom;

DROP TABLE holiday_custom;

-- ---- A Do moment's date ----------------------------------------------------

ALTER TABLE watch_source ADD COLUMN special_date_cid text;
ALTER TABLE watch_source ADD COLUMN special_offset_days integer;

UPDATE watch_source
   SET special_date_cid = (
           SELECT d.special_date_cid FROM special_date d
            WHERE lower(d.name) = lower(watch_source.time_spec::jsonb #>> '{special_date,name}')
            ORDER BY CASE WHEN d.set_code IS NULL THEN 1 ELSE 0 END, d.sort
            LIMIT 1),
       special_offset_days = COALESCE((time_spec::jsonb #>> '{special_date,offset_days}')::integer, 0)
 WHERE (CASE WHEN time_spec LIKE '{%' THEN time_spec::jsonb #>> '{special_date,name}' END) IS NOT NULL;

UPDATE watch_source
   SET special_date_cid = 'Hol.00000000-0000-7000-8000-' || substr(md5(random()::text), 1, 12)
 WHERE special_date_cid IS NULL
   AND (CASE WHEN time_spec LIKE '{%' THEN time_spec::jsonb #>> '{special_date,name}' END) IS NOT NULL;

UPDATE watch_source
   SET time_spec = (time_spec::jsonb - 'special_date')::text
 WHERE (CASE WHEN time_spec LIKE '{%' THEN time_spec::jsonb -> 'special_date' END) IS NOT NULL;

-- ---- An Allow segment's recurrence -----------------------------------------

ALTER TABLE schedule_allow_segment ADD COLUMN recurrence_type text;
ALTER TABLE schedule_allow_segment ADD COLUMN days_mask integer;
ALTER TABLE schedule_allow_segment ADD COLUMN holiday_rule text;
ALTER TABLE schedule_allow_segment ADD COLUMN month integer;
ALTER TABLE schedule_allow_segment ADD COLUMN day integer;
ALTER TABLE schedule_allow_segment ADD COLUMN year integer;
ALTER TABLE schedule_allow_segment ADD COLUMN special_date_cid text;
ALTER TABLE schedule_allow_segment ADD COLUMN offset_days integer;

UPDATE schedule_allow_segment
   SET recurrence_type = recurrence::jsonb ->> 'type',
       days_mask       = (recurrence::jsonb ->> 'days')::integer,
       holiday_rule    = recurrence::jsonb ->> 'holidays',
       month           = (recurrence::jsonb ->> 'month')::integer,
       day             = (recurrence::jsonb ->> 'day')::integer,
       year            = (recurrence::jsonb ->> 'year')::integer,
       offset_days     = (recurrence::jsonb ->> 'offset_days')::integer,
       special_date_cid = (
           SELECT d.special_date_cid FROM special_date d
            WHERE lower(d.name) = lower(schedule_allow_segment.recurrence::jsonb ->> 'name')
            ORDER BY CASE WHEN d.set_code IS NULL THEN 1 ELSE 0 END, d.sort
            LIMIT 1)
 WHERE recurrence LIKE '{%';

UPDATE schedule_allow_segment
   SET special_date_cid = 'Hol.00000000-0000-7000-8000-' || substr(md5(random()::text), 1, 12)
 WHERE recurrence_type = 'holiday' AND special_date_cid IS NULL;

-- An unreadable recurrence was skipped at every load, so it never did anything.
DELETE FROM schedule_allow_segment WHERE recurrence_type IS NULL;

ALTER TABLE schedule_allow_segment DROP COLUMN recurrence;

-- ---- What uses a date ------------------------------------------------------
-- Asked by the Scheduling card before a Save that removes some of the user's
-- dates, so its confirm can name them. Filed with calendar.setCustom, under
-- the page that sends it.

INSERT INTO authz_command (command, capability)
SELECT 'calendar.getUses', 'system.admin'
 WHERE NOT EXISTS (SELECT 1 FROM authz_command WHERE command = 'calendar.getUses');
