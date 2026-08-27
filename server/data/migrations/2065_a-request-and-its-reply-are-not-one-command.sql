-- ============================================================================
-- 2065 — a request and its reply are not one command      (schema v2.65)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- `direction` joins the primary key of both command tables.
--
-- Matter numbers a cluster's REQUESTS and its REPLIES in two separate spaces,
-- so `GetWeekDaySchedule` and `GetWeekDayScheduleResponse` are both command 12
-- on DoorLock. The key here was (protocol, cluster_id, command_id) with
-- direction merely a column, which makes those two the SAME ROW — and the
-- importer's ON CONFLICT then quietly overwrote the request with the reply.
-- 43 client commands are absent from the live catalog for this reason, across
-- Groups, Scenes, Thermostat and DoorLock among others; the lock accepts all
-- three schedule reads it cannot be asked for.
--
-- ⚠ This migration does NOT restore the lost rows. It stops the table from
-- being unable to hold them, which has to come first — re-importing into the
-- old key would destroy them a second time.
--
-- `cluster_command_arg_dict` carried the same defect one level down: its key
-- ended at argument_id, so a reply's fields overwrote the request's arguments.
-- It has no direction column at all, so it gains one, backfilled from the
-- command it belongs to. Every arg row surviving today belongs to whichever
-- command won its collision, which is exactly what that join returns.
--
-- Both tables are rebuilt rather than ALTERed: SQLite cannot redefine a primary
-- key in place, and a rebuild is one statement sequence that both dialects run.

-- ── args first: the backfill join needs cluster_command_dict intact ─────────
CREATE TABLE cluster_command_arg_dict_new (
    protocol      text DEFAULT 'Matter' NOT NULL,
    cluster_id    integer NOT NULL,
    command_id    integer NOT NULL,
    direction     text NOT NULL,
    argument_id   integer NOT NULL,
    name          text NOT NULL,
    type          text NOT NULL,
    min_value     text,
    max_value     text,
    is_optional   integer DEFAULT 0 NOT NULL,
    is_nullable   integer DEFAULT 0 NOT NULL,
    notes         text,
    default_value text,
    is_secret     integer DEFAULT 0 NOT NULL,
    CONSTRAINT cluster_command_arg_dict_direction_check
        CHECK ((direction IN ('client', 'server'))),
    CONSTRAINT cluster_command_arg_dict_pkey
        PRIMARY KEY (protocol, cluster_id, command_id, direction, argument_id)
);

INSERT INTO cluster_command_arg_dict_new
    (protocol, cluster_id, command_id, direction, argument_id, name, type,
     min_value, max_value, is_optional, is_nullable, notes, default_value, is_secret)
SELECT Arg.protocol, Arg.cluster_id, Arg.command_id,
       COALESCE(Cmd.direction, 'client'),
       Arg.argument_id, Arg.name, Arg.type,
       Arg.min_value, Arg.max_value, Arg.is_optional, Arg.is_nullable,
       Arg.notes, Arg.default_value, Arg.is_secret
  FROM cluster_command_arg_dict Arg
  LEFT JOIN cluster_command_dict Cmd
         ON Cmd.protocol   = Arg.protocol
        AND Cmd.cluster_id = Arg.cluster_id
        AND Cmd.command_id = Arg.command_id;

DROP TABLE cluster_command_arg_dict;
ALTER TABLE cluster_command_arg_dict_new RENAME TO cluster_command_arg_dict;

-- ── then the commands themselves ───────────────────────────────────────────
CREATE TABLE cluster_command_dict_new (
    protocol            text DEFAULT 'Matter' NOT NULL,
    cluster_id          integer NOT NULL,
    command_id          integer NOT NULL,
    direction           text NOT NULL,
    name                text NOT NULL,
    is_provisional      integer DEFAULT 0 NOT NULL,
    description         text,
    required_feature    text,
    suppress_routine    integer DEFAULT 0,
    result_attribute_id integer,
    result_type         text,
    result_value        text,
    is_repeatable       integer DEFAULT 0 NOT NULL,
    CONSTRAINT cluster_command_dict_direction_check
        CHECK ((direction IN ('client', 'server'))),
    CONSTRAINT cluster_command_dict_result_type_check
        CHECK ((result_type IN ('static', 'inverted', 'from_param', 'any'))),
    CONSTRAINT cluster_command_dict_pkey
        PRIMARY KEY (protocol, cluster_id, command_id, direction)
);

INSERT INTO cluster_command_dict_new
    (protocol, cluster_id, command_id, direction, name, is_provisional,
     description, required_feature, suppress_routine, result_attribute_id,
     result_type, result_value, is_repeatable)
SELECT protocol, cluster_id, command_id, direction, name, is_provisional,
       description, required_feature, suppress_routine, result_attribute_id,
       result_type, result_value, is_repeatable
  FROM cluster_command_dict;

DROP TABLE cluster_command_dict;
ALTER TABLE cluster_command_dict_new RENAME TO cluster_command_dict;
