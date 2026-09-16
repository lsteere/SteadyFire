-- 3001_baseline.sqlite.sql
-- Full schema for a fresh SQLite install.
--
-- Schema v3.1. Generated 2026-09-16T19:29:10.182Z by
-- server/tools/consolidate-migrations.mjs from the v2.96 migration
-- stream — NOT from any live database, so it carries no user data.
--
-- @supersedes 2096
--
-- The line above is read by Migrator: a database already at or past
-- v2.96 records this file without executing it. A database short of
-- v2.96 is refused, and told to install the last epoch-2 release first.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.

-- 55 table(s), 23 index(s).
-- The schema_migrations ledger is owned by Migrator.js and is NOT defined here.


-- ========================================================================
-- TABLES
-- ========================================================================

CREATE TABLE action (
    owner_cid text NOT NULL,
    action_cid text NOT NULL,
    on_event text DEFAULT '' NOT NULL,
    execution_order integer NOT NULL,
    enabled integer DEFAULT 1 NOT NULL, params text,
    CONSTRAINT action_pkey PRIMARY KEY (owner_cid, action_cid, on_event)
);
CREATE TABLE attribute_dict (
    protocol text NOT NULL,
    cluster_id integer NOT NULL,
    attribute_id integer NOT NULL,
    name text NOT NULL,
    type text,
    unit text,
    value_category text,
    multiplier real,
    "precision" integer,
    conversion_type text,
    min_value text,
    max_value text,
    is_writable integer DEFAULT 0 NOT NULL,
    is_optional integer DEFAULT 0 NOT NULL,
    is_nullable integer DEFAULT 0 NOT NULL,
    suppress_watch integer DEFAULT 0,
    log_changes integer DEFAULT 1 NOT NULL,
    suppress_routine integer DEFAULT 1,
    user_interactive integer DEFAULT 0,
    is_telemetry integer DEFAULT 0 NOT NULL, display_in_ui INTEGER NOT NULL DEFAULT 0, coalesce_transitions INTEGER NOT NULL DEFAULT 0, earns_control integer NOT NULL DEFAULT 0,
    CONSTRAINT attribute_dict_conversion_type_check CHECK ((conversion_type IN ('linear', 'illuminance', 'color_temp', 'epoch', 'custom', 'level'))),
    CONSTRAINT attribute_dict_value_category_check CHECK ((value_category IN ('mapped', 'numeric', 'string', 'custom', 'ignore', 'complex'))),
    CONSTRAINT attribute_dict_pkey PRIMARY KEY (protocol, cluster_id, attribute_id)
);
CREATE TABLE cluster_bit_dict (
    protocol text DEFAULT 'Matter' NOT NULL,
    cluster_id integer NOT NULL,
    bit_position integer NOT NULL,
    code text NOT NULL,
    name text NOT NULL,
    summary text,
    is_provisional integer DEFAULT 0 NOT NULL,
    CONSTRAINT cluster_feature_dict_pkey PRIMARY KEY (protocol, cluster_id, bit_position)
);
CREATE TABLE cluster_dict (
    protocol text NOT NULL,
    cluster_id integer NOT NULL,
    revision integer NOT NULL,
    name text NOT NULL,
    description text,
    define text,
    domain text,
    is_deprecated integer DEFAULT 0 NOT NULL,
    is_utility INTEGER DEFAULT 0 NOT NULL, is_common INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT cluster_dict_pkey PRIMARY KEY (protocol, cluster_id)
);
CREATE TABLE cluster_event_dict (
    protocol text DEFAULT 'Matter' NOT NULL,
    cluster_id integer NOT NULL,
    event_id integer NOT NULL,
    name text NOT NULL,
    priority text,
    is_optional integer DEFAULT 0 NOT NULL,
    is_provisional integer DEFAULT 0 NOT NULL,
    description text, log_changes integer NOT NULL DEFAULT 0,
    CONSTRAINT cluster_event_dict_pkey PRIMARY KEY (protocol, cluster_id, event_id)
);
CREATE TABLE cluster_event_field_dict (
    protocol text DEFAULT 'Matter' NOT NULL,
    cluster_id integer NOT NULL,
    event_id integer NOT NULL,
    field_id integer NOT NULL,
    name text NOT NULL,
    type text NOT NULL,
    min_value text,
    max_value text,
    is_optional integer DEFAULT 0 NOT NULL,
    is_nullable integer DEFAULT 0 NOT NULL,
    notes text,
    CONSTRAINT cluster_event_field_dict_pkey PRIMARY KEY (protocol, cluster_id, event_id, field_id)
);
CREATE TABLE cluster_group (
    cluster_group_cid text NOT NULL,
    name text,
    CONSTRAINT cluster_group_pkey PRIMARY KEY (cluster_group_cid)
);
CREATE TABLE cluster_group_member (
    cluster_group_cid text NOT NULL,
    cluster_cid text NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    CONSTRAINT cluster_group_member_pkey PRIMARY KEY (cluster_group_cid, cluster_cid)
);
CREATE TABLE cluster_type_def_dict (
    protocol text DEFAULT 'Matter' NOT NULL,
    cluster_id integer NOT NULL,
    type text NOT NULL,
    type_kind text NOT NULL,
    base_type text,
    CONSTRAINT cluster_type_dict_kind_check CHECK ((type_kind IN ('enum', 'bitmap', 'struct'))),
    CONSTRAINT cluster_type_dict_pkey PRIMARY KEY (protocol, cluster_id, type)
);
CREATE TABLE cluster_type_value_dict (
    protocol text DEFAULT 'Matter' NOT NULL,
    cluster_id integer NOT NULL,
    type text NOT NULL,
    item_id integer NOT NULL,
    name text NOT NULL,
    bit_position integer,
    item_type text,
    is_optional integer DEFAULT 0 NOT NULL,
    is_nullable integer DEFAULT 0 NOT NULL,
    notes text,
    CONSTRAINT cluster_type_item_dict_pkey PRIMARY KEY (protocol, cluster_id, type, item_id)
);
CREATE TABLE device (
    device_cid text,
    node_cid text,
    bridge_cid text,
    location_id text,
    is_bridge integer,
    serial_number text
, name text);
CREATE TABLE device_service (
    device_cid text,
    endpoint_cid text,
    sort integer NOT NULL,
    name text, service_image text, endpoint_type_id integer, endpoint_type_revision integer,
    CONSTRAINT device_service_device_cid_endpoint_cid_key UNIQUE (device_cid, endpoint_cid)
);
CREATE TABLE endpoint_type_cluster_dict (
    protocol text NOT NULL,
    endpoint_type_id integer NOT NULL,
    cluster_id integer NOT NULL,
    is_required integer DEFAULT 0 NOT NULL,
    is_server integer DEFAULT 1 NOT NULL,
    CONSTRAINT endpoint_type_cluster_dict_pkey PRIMARY KEY (protocol, endpoint_type_id, cluster_id)
);
CREATE TABLE endpoint_type_dict (
    protocol text NOT NULL,
    endpoint_type_id integer NOT NULL,
    name text NOT NULL,
    class text NOT NULL,
    scope text,
    superset text,
    primary_cluster_id integer, service_image text, icon_always_hot INTEGER NOT NULL DEFAULT 0, primary_attribute_id  INTEGER NOT NULL DEFAULT 0, identity_attribute_id INTEGER NOT NULL DEFAULT 0, is_annunciator integer NOT NULL DEFAULT 0, is_overridable integer NOT NULL DEFAULT 0,
    CONSTRAINT endpoint_type_dict_pkey PRIMARY KEY (protocol, endpoint_type_id)
);
CREATE TABLE event_log (
    event_id text NOT NULL,
    parent_event_id text,
    event_type text NOT NULL,
    source text NOT NULL,
    target_cid text,
    old_value text,
    new_value text,
    session_id text,
    ip_address text,
    "timestamp" text NOT NULL,
    metadata text,
    initiated_by text DEFAULT 'device' NOT NULL,
    CONSTRAINT event_log_pkey PRIMARY KEY (event_id)
);
CREATE TABLE fabric (
    fabric_cid text NOT NULL,
    protocol text NOT NULL,
    fabric_id text NOT NULL,
    name text,
    created_at text,
    CONSTRAINT fabric_pkey PRIMARY KEY (fabric_cid)
);
CREATE TABLE holiday_custom (
    holiday_id text NOT NULL,
    name text NOT NULL,
    month integer NOT NULL,
    day integer NOT NULL,
    year integer,
    created_at text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    CONSTRAINT holiday_custom_pkey PRIMARY KEY (holiday_id)
);
CREATE TABLE invite_token (
    token_id text NOT NULL,
    user_id text NOT NULL,
    kind text NOT NULL,
    expires_at text NOT NULL,
    created_at text NOT NULL,
    CONSTRAINT invite_token_pkey PRIMARY KEY (token_id),
    CONSTRAINT invite_token_user_id_fkey FOREIGN KEY (user_id) REFERENCES user_account(user_id) ON DELETE CASCADE
);
CREATE TABLE location (
    location_id text NOT NULL,
    name text NOT NULL,
    parent_id text,
    created_at text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    CONSTRAINT location_pkey PRIMARY KEY (location_id)
);
CREATE TABLE mode (
    mode_cid text NOT NULL,
    name text NOT NULL,
    description text,
    is_active integer DEFAULT 0 NOT NULL,
    created_at text NOT NULL,
    sort integer, icon TEXT,
    CONSTRAINT mode_pkey PRIMARY KEY (mode_cid)
);
CREATE TABLE node_quirk (
    protocol text NOT NULL,
    vendor_id text NOT NULL,
    product_id text NOT NULL,
    endpoint_id integer NOT NULL,
    correct_type_id integer NOT NULL,
    notes text
);
CREATE TABLE note (
    card_id text NOT NULL,
    owner_user_id text NOT NULL,
    type text NOT NULL,
    title text,
    body text,
    shared_with text,
    sort integer DEFAULT 0 NOT NULL,
    updated_at text NOT NULL,
    deleted integer DEFAULT 0 NOT NULL,
    flagged integer DEFAULT 0 NOT NULL,
    status text,
    status_at bigint,
    reply text,
    archived integer DEFAULT 0 NOT NULL,
    archived_at bigint,
    archived_by text,
    edited_by text,
    conflict integer DEFAULT 0 NOT NULL,
    CONSTRAINT note_pkey PRIMARY KEY (card_id)
);
CREATE TABLE note_item (
    item_id text NOT NULL,
    card_id text NOT NULL,
    text text,
    done integer DEFAULT 0 NOT NULL,
    done_at bigint,
    flagged integer DEFAULT 0 NOT NULL,
    sort integer DEFAULT 0 NOT NULL,
    updated_at bigint NOT NULL,
    edited_by text,
    archived integer DEFAULT 0 NOT NULL,
    archived_at bigint,
    archived_by text,
    card_title text,
    conflict integer DEFAULT 0 NOT NULL,
    conflict_group text,
    high_priority integer DEFAULT 0 NOT NULL,
    CONSTRAINT note_item_pkey PRIMARY KEY (item_id)
);
CREATE TABLE note_message (
    message_id text NOT NULL,
    owner_user_id text NOT NULL,
    sender text NOT NULL,
    text text NOT NULL,
    created_at bigint NOT NULL,
    agent_label text,
    agent_model text,
    CONSTRAINT note_message_pkey PRIMARY KEY (message_id)
);
CREATE TABLE notification_log (
    log_id text NOT NULL,
    user_id text,
    source_cid text,
    channel_type text NOT NULL,
    event_type text NOT NULL,
    title text NOT NULL,
    message text,
    status text NOT NULL,
    error_msg text,
    sent_at text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
    acked_at text,
    acked_by text, target_cid text, level integer,
    CONSTRAINT notification_log_pkey PRIMARY KEY (log_id)
);
CREATE TABLE notification_pref (
    user_id text NOT NULL,
    event_type text NOT NULL,
    channel_type text NOT NULL,
    is_active integer NOT NULL,
    CONSTRAINT notification_pref_pkey PRIMARY KEY (user_id, event_type, channel_type),
    CONSTRAINT notification_pref_user_id_fkey FOREIGN KEY (user_id) REFERENCES user_account(user_id) ON DELETE CASCADE
);
CREATE TABLE retention_policy (
    policy_id text NOT NULL,
    log_table text NOT NULL,
    timestamp_column text,
    match_column text,
    match_value text,
    retain_days integer NOT NULL,
    priority integer DEFAULT 0 NOT NULL,
    is_active integer DEFAULT 1 NOT NULL,
    description text,
    CONSTRAINT retention_policy_pkey PRIMARY KEY (policy_id)
);
CREATE TABLE routine (
    routine_cid text NOT NULL,
    name text NOT NULL,
    description text,
    enabled integer DEFAULT 1 NOT NULL,
    created_at text NOT NULL, system_key text, icon text,
    CONSTRAINT routine_pkey PRIMARY KEY (routine_cid)
);
CREATE TABLE routine_action (
    routine_cid text NOT NULL,
    execution_order integer NOT NULL,
    action_type text NOT NULL,
    target_cid text,
    command text,
    params text,
    delay_ms integer,
    is_dangling integer DEFAULT 0 NOT NULL,
    dangling_cid text,
    target_routine_cid text,
    on_error text DEFAULT 'continue' NOT NULL,
    enabled integer DEFAULT 1,
    created_at text, is_parallel integer NOT NULL DEFAULT 0, repeat_ms integer,
    CONSTRAINT routine_action_pkey PRIMARY KEY (routine_cid, execution_order)
);
CREATE TABLE "schedule_allow" (
    schedule_allow_cid text NOT NULL,
    name text NOT NULL,
    description text,
    created_at text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    CONSTRAINT schedule_pkey PRIMARY KEY (schedule_allow_cid)
);
CREATE TABLE "schedule_allow_segment" (
    segment_id text NOT NULL,
    schedule_allow_cid text NOT NULL,
    recurrence text NOT NULL,
    start_spec text,
    end_spec text,
    label text,
    created_at text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), "enabled" integer NOT NULL DEFAULT 1,
    CONSTRAINT schedule_segment_pkey PRIMARY KEY (segment_id)
);
CREATE TABLE session_token (
    token_id text NOT NULL,
    user_id text NOT NULL,
    expires_at text NOT NULL,
    created_at text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
    CONSTRAINT session_token_pkey PRIMARY KEY (token_id),
    CONSTRAINT session_token_user_id_fkey FOREIGN KEY (user_id) REFERENCES user_account(user_id) ON DELETE CASCADE
);
CREATE TABLE system_log (
    "timestamp" text,
    level text,
    function text,
    message text,
    data text
);
CREATE TABLE telemetry (
    target_cid text NOT NULL,
    value real NOT NULL,
    recorded_at text NOT NULL
);
CREATE TABLE telemetry_rollup (
    target_cid text NOT NULL,
    granularity text NOT NULL,
    bucket text NOT NULL,
    min_value real NOT NULL,
    max_value real NOT NULL,
    avg_value real NOT NULL,
    sample_count integer NOT NULL,
    CONSTRAINT telemetry_rollup_pkey PRIMARY KEY (target_cid, granularity, bucket)
);
CREATE TABLE timer (
    timer_cid text NOT NULL,
    timer_type text NOT NULL,
    target_cid text NOT NULL,
    target_type text DEFAULT 'cluster' NOT NULL,
    action text NOT NULL,
    fire_at TEXT,
    status text DEFAULT 'active' NOT NULL,
    created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
    fired_at TEXT,
    CONSTRAINT timer_status_check CHECK ((status IN ('active', 'fired', 'cancelled'))),
    CONSTRAINT timer_target_type_check CHECK ((target_type IN ('cluster', 'group', 'endpoint'))),
    CONSTRAINT timer_type_check CHECK ((timer_type IN ('adhoc', 'override'))),
    CONSTRAINT timer_pkey PRIMARY KEY (timer_cid)
);
CREATE TABLE user_account (
    user_id text NOT NULL,
    email text,
    password_hash text,
    display_name text,
    settings text DEFAULT '{"theme":"light","timezone":null,"time_format":"12h","date_format":"MDY","temperature":"C"}' NOT NULL,
    created_at text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
    last_seen_at text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
    role text DEFAULT 'user' NOT NULL,
    last_login_at text, disclaimer_accepted_at text, disclaimer_version text,
    CONSTRAINT user_account_email_key UNIQUE (email),
    CONSTRAINT user_account_pkey PRIMARY KEY (user_id)
);
CREATE TABLE user_favorites (
    user_id text NOT NULL,
    cid text NOT NULL,
    created_at text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
    sort integer,
    CONSTRAINT user_favorites_pkey PRIMARY KEY (user_id, cid),
    CONSTRAINT user_favorites_user_id_fkey FOREIGN KEY (user_id) REFERENCES user_account(user_id) ON DELETE CASCADE
);
CREATE TABLE service_settings (
    endpoint_cid            text PRIMARY KEY,
    user_override_seconds   integer,
    override_indicator_cid  text,
    override_indicator_type text DEFAULT 'cluster' NOT NULL,
    override_held           integer DEFAULT 0 NOT NULL,
    override_held_state     text,
    override_held_since     text,
    level_curve_cid text, state_verification INTEGER NOT NULL DEFAULT 0, enabled integer NOT NULL DEFAULT 1);
CREATE TABLE curve (
    curve_cid  text PRIMARY KEY,
    name       text NOT NULL,
    value_type text DEFAULT 'level_percent' NOT NULL,
    rows       text NOT NULL,   -- JSON: [{ from: <TimeSpec>, value: 0-100 }]
    created_at text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at text
, "description" TEXT);
CREATE TABLE kit (
    kit_cid text NOT NULL,
    name text,
    CONSTRAINT kit_pkey PRIMARY KEY (kit_cid)
);
CREATE TABLE kit_member (
    kit_cid text NOT NULL,
    endpoint_cid text NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    CONSTRAINT kit_member_pkey PRIMARY KEY (kit_cid, endpoint_cid)
);
CREATE TABLE "node" (
    node_cid text NOT NULL,
    date_commissioned text,
    status integer DEFAULT 1,
    is_bridge integer DEFAULT 0 NOT NULL,
    protocol text NOT NULL,
    fabric_id text,
    node_id text,
    vendor_id text,
    product_id text,
    importance text DEFAULT 'non_critical' NOT NULL, last_wifi_rssi integer, offline_acked_since text, commission_acked_at text, enabled integer NOT NULL DEFAULT 1, serial_number text, unique_id     text, hardware_id   text,
    CONSTRAINT node_pkey PRIMARY KEY (node_cid)
);
CREATE TABLE "cluster_adapter_dict" (
	"protocol"	text NOT NULL,
	"cluster_id"	integer NOT NULL,
	"attribute_id"	integer NOT NULL,
	"internal_value"	text NOT NULL,
	"inbound_value"	text NOT NULL,
	"endpoint_type_id"	integer NOT NULL DEFAULT 0,
	"endpoint_type_name"	text,
	"hot_value"	integer DEFAULT 0,
	CONSTRAINT "cluster_adapter_dict_pkey" PRIMARY KEY("protocol","cluster_id","attribute_id","inbound_value","endpoint_type_id")
);
CREATE TABLE authz_role (
    role_name     text PRIMARY KEY,
    extends_role  text,
    is_assignable integer DEFAULT 1 NOT NULL,
    tier    integer DEFAULT 0 NOT NULL
);
CREATE TABLE authz_role_grant (
    role_name  text NOT NULL,
    capability text NOT NULL,
    PRIMARY KEY (role_name, capability)
);
CREATE TABLE authz_command (
    command    text PRIMARY KEY,
    capability text NOT NULL
);
CREATE TABLE watch (
    watch_cid text NOT NULL,
    name text,
    enabled integer,
    created_at text,
    is_dangling integer DEFAULT 0 NOT NULL,
    dangling_cid text,
    description text,
    source_logic text DEFAULT 'or' NOT NULL,
    CONSTRAINT watch_pk PRIMARY KEY (watch_cid)
);
CREATE TABLE watch_mod (
    watch_cid text NOT NULL,
    modifier text NOT NULL,
    ref_cid text NOT NULL,
    created_at text, enabled integer NOT NULL DEFAULT 1,
    CONSTRAINT watch_mod_pkey PRIMARY KEY (watch_cid, modifier, ref_cid)
);
CREATE TABLE watch_source (
    watch_cid text NOT NULL,
    target_cid text,
    target_type text,
    internal_value text,
    enabled integer DEFAULT 1,
    created_at text,
    evaluation_order integer,
    comparison_operator text DEFAULT 'eq',
    threshold_value text,
    source_cid text NOT NULL,
    fire_mode text DEFAULT 'change' NOT NULL,
    hold_duration_seconds integer,
    recurring_interval_minutes integer,
    max_repeats integer,
    time_spec text,
    CONSTRAINT watch_source_pk PRIMARY KEY (source_cid)
);

-- ========================================================================
-- INDEXS
-- ========================================================================

CREATE INDEX idx_action_owner ON action (owner_cid, on_event, execution_order);
CREATE INDEX idx_event_log_target_time ON event_log (target_cid, "timestamp" DESC);
CREATE INDEX idx_event_log_timestamp ON event_log ("timestamp");
CREATE INDEX idx_invite_token_user ON invite_token (user_id);
CREATE INDEX idx_note_archived ON note (archived, archived_at);
CREATE INDEX idx_note_flagged ON note (flagged);
CREATE INDEX idx_note_item_archived ON note_item (archived, archived_at);
CREATE INDEX idx_note_item_card ON note_item (card_id);
CREATE INDEX idx_note_message_owner ON note_message (owner_user_id, created_at);
CREATE INDEX idx_note_owner ON note (owner_user_id);
CREATE INDEX idx_notification_log_inbox ON notification_log (channel_type, acked_at);
CREATE INDEX idx_notification_log_sent_at ON notification_log (sent_at);
CREATE INDEX idx_system_log_timestamp ON system_log ("timestamp");
CREATE INDEX idx_telemetry_recorded_at ON telemetry (recorded_at);
CREATE INDEX idx_telemetry_rollup_bucket ON telemetry_rollup (bucket);
CREATE INDEX idx_telemetry_target_time ON telemetry (target_cid, recorded_at);
CREATE UNIQUE INDEX timer_one_active_adhoc_per_target ON timer (target_cid) WHERE ((timer_type = 'adhoc') AND (status = 'active'));
CREATE UNIQUE INDEX timer_one_active_override_per_target ON timer (target_cid) WHERE ((timer_type = 'override') AND (status = 'active'));
CREATE INDEX idx_watch_source_watch ON watch_source (watch_cid);
CREATE INDEX idx_schedule_allow_segment_cid
    ON schedule_allow_segment (schedule_allow_cid);
CREATE UNIQUE INDEX routine_system_key_key ON routine (system_key);

-- ========================================================================
-- TABLES
-- ========================================================================

CREATE TABLE service_interlock (
    interlock_cid       text NOT NULL,
    -- What is guarded. The PRE-swap cluster_cid, matching where the gate sits:
    -- Adapter.resolveCommand can retarget a command to a sibling cluster (On →
    -- MoveToLevelWithOnOff on LevelControl), so a rule keyed on the resolved
    -- cluster would be slipped past by exactly the commands that get rewritten.
    -- The override guard is keyed the same way for the same reason.
    cluster_cid         text NOT NULL,
    command_name        text NOT NULL,

    -- What must hold. Same three columns a watch source uses, evaluated by the
    -- same matchesCondition() in shared/Severity.js, so a user who has learned
    -- what `gte` means on a watch never meets a second comparison language.
    target_cid          text NOT NULL,
    target_type         text DEFAULT 'cluster' NOT NULL,
    comparison_operator text DEFAULT 'eq' NOT NULL,
    internal_value      text,
    threshold_value     text,

    enabled             integer DEFAULT 1 NOT NULL,
    evaluation_order    integer,
    created_at          text, guard_kind text DEFAULT 'command' NOT NULL, attribute_id integer,

    CONSTRAINT service_interlock_pkey PRIMARY KEY (interlock_cid),
    CONSTRAINT service_interlock_comparison_operator_check
        CHECK ((comparison_operator IN
            ('eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'between', 'outside')))
);

-- ========================================================================
-- INDEXS
-- ========================================================================

CREATE INDEX service_interlock_cluster_idx
    ON service_interlock (cluster_cid, command_name);

-- ========================================================================
-- TABLES
-- ========================================================================

CREATE TABLE watch_source_field (
    source_cid          text    NOT NULL,
    field_id            integer NOT NULL,
    comparison_operator text    NOT NULL DEFAULT 'eq',
    internal_value      text    NOT NULL,
    threshold_value     text,
    created_at          text,
    CONSTRAINT watch_source_field_pkey PRIMARY KEY (source_cid, field_id, internal_value)
);

-- ========================================================================
-- INDEXS
-- ========================================================================

CREATE INDEX idx_event_log_parent
    ON event_log (parent_event_id)
    WHERE parent_event_id IS NOT NULL;

-- ========================================================================
-- TABLES
-- ========================================================================

CREATE TABLE "cluster_command_arg_dict" (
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
CREATE TABLE "cluster_command_dict" (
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
    is_repeatable       integer DEFAULT 0 NOT NULL, response_command_id integer,
    CONSTRAINT cluster_command_dict_direction_check
        CHECK ((direction IN ('client', 'server'))),
    CONSTRAINT cluster_command_dict_result_type_check
        CHECK ((result_type IN ('static', 'inverted', 'from_param', 'any'))),
    CONSTRAINT cluster_command_dict_pkey
        PRIMARY KEY (protocol, cluster_id, command_id, direction)
);
CREATE TABLE routine_mod (
    routine_cid text NOT NULL,
    modifier    text NOT NULL,
    ref_cid     text NOT NULL,
    created_at  text, "enabled" integer NOT NULL DEFAULT 1,
    CONSTRAINT routine_mod_pkey PRIMARY KEY (routine_cid, modifier, ref_cid)
);
