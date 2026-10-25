-- ============================================================================
-- 3073 — a Tell Someone step's settings are columns and rows  (schema v3.73)
-- A Tell Someone step kept its sentence, its channels and its email audience
-- inside params JSON. The audience names PEOPLE ("user:User.…"), so deleting
-- an account left steps addressed to nobody with nothing to clean them, and
-- the database could not answer "which steps send email" without parsing
-- every row.
--
--   routine_action.message       the sentence ("?" when the caller supplies it)
--   routine_action_channel       one row per channel (the watch_mod shape)
--   routine_action_audience      one row per audience entry, in the order
--                                picked: kind all / role / user, user_cid a
--                                registered reference
--
-- params keeps the Play arguments only (Sound, Volume, Repeat, Duration) until
-- phase 3. Phase 2 of design/Json_Params_Removal_Design.md.
-- Measured 2026-10-25: 34 notify steps here, 35 on the remote Pi.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

ALTER TABLE routine_action ADD COLUMN message text;

CREATE TABLE routine_action_channel (
    routine_cid      text    NOT NULL,
    execution_order  integer NOT NULL,
    channel          text    NOT NULL,
    CONSTRAINT routine_action_channel_pkey PRIMARY KEY (routine_cid, execution_order, channel)
);

CREATE TABLE routine_action_audience (
    routine_cid      text    NOT NULL,
    execution_order  integer NOT NULL,
    seq              integer NOT NULL,
    kind             text    NOT NULL,
    role             text,
    user_cid         text,
    CONSTRAINT routine_action_audience_pkey PRIMARY KEY (routine_cid, execution_order, seq),
    CONSTRAINT routine_action_audience_kind_check CHECK (kind IN ('all', 'role', 'user'))
);

-- ---- Channels ----------------------------------------------------------------

INSERT INTO routine_action_channel (routine_cid, execution_order, channel)
SELECT DISTINCT ra.routine_cid, ra.execution_order, j.value #>> '{}'
  FROM routine_action ra
 CROSS JOIN LATERAL jsonb_array_elements(COALESCE(
        CASE WHEN ra.params LIKE '{%'
             THEN CASE WHEN jsonb_typeof(ra.params::jsonb -> 'channels') = 'array'
                       THEN ra.params::jsonb -> 'channels' END
        END, '[]'::jsonb)) AS j(value)
 WHERE ra.action_type = 'notify'
   AND jsonb_typeof(j.value) = 'string';

-- ---- Audience ----------------------------------------------------------------

INSERT INTO routine_action_audience (routine_cid, execution_order, seq, kind, role, user_cid)
SELECT ra.routine_cid, ra.execution_order, j.n,
       CASE WHEN j.value #>> '{}' = 'all' THEN 'all'
            WHEN j.value #>> '{}' LIKE 'role:%' THEN 'role' ELSE 'user' END,
       CASE WHEN j.value #>> '{}' LIKE 'role:%' THEN substr(j.value #>> '{}', 6) END,
       CASE WHEN j.value #>> '{}' LIKE 'user:%' THEN substr(j.value #>> '{}', 6) END
  FROM routine_action ra
 CROSS JOIN LATERAL jsonb_array_elements(COALESCE(
        CASE WHEN ra.params LIKE '{%'
             THEN CASE WHEN jsonb_typeof(ra.params::jsonb -> 'audience') = 'array'
                       THEN ra.params::jsonb -> 'audience' END
        END, '[]'::jsonb)) WITH ORDINALITY AS j(value, n)
 WHERE ra.action_type = 'notify'
   AND jsonb_typeof(j.value) = 'string'
   AND (j.value #>> '{}' = 'all' OR j.value #>> '{}' LIKE 'role:%' OR j.value #>> '{}' LIKE 'user:%');

-- ---- The sentence, and what params keeps --------------------------------------

UPDATE routine_action
   SET message = CASE WHEN jsonb_typeof(params::jsonb -> 'message') = 'string'
                      THEN params::jsonb ->> 'message' END,
       params  = NULLIF((params::jsonb - 'message' - 'channels' - 'audience')::text, '{}')
 WHERE action_type = 'notify'
   AND params LIKE '{%';
