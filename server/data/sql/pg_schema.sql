--
-- PostgreSQL database dump
--

\restrict 7efanWFEuShvLPkILCOq43S9PqwW77MZhndPwavhSu7oHm52ygd7n7OQfqfBiVB

-- Dumped from database version 17.9 (Debian 17.9-0+deb13u1)
-- Dumped by pg_dump version 17.9 (Debian 17.9-0+deb13u1)

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: action; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.action (
    owner_cid text NOT NULL,
    action_cid text NOT NULL,
    on_event text DEFAULT ''::text NOT NULL,
    execution_order integer NOT NULL,
    enabled integer DEFAULT 1 NOT NULL
);


--
-- Name: alert_; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.alert_ (
    alert_id text NOT NULL,
    name text NOT NULL,
    description text,
    priority text DEFAULT 'normal'::text NOT NULL,
    is_emergency integer DEFAULT 0 NOT NULL,
    is_active integer DEFAULT 1 NOT NULL,
    created_at text DEFAULT now() NOT NULL,
    message_template text,
    system_key text
);


--
-- Name: alert_action; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.alert_action (
    action_id text NOT NULL,
    alert_id text NOT NULL,
    action_type text NOT NULL,
    target_users text,
    user_id text,
    sound_type text,
    sound_id text,
    volume integer,
    is_active integer DEFAULT 1 NOT NULL,
    target_role text,
    audio_device_id text,
    subject_template text
);


--
-- Name: attribute_dict; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.attribute_dict (
    protocol text NOT NULL,
    cluster_id integer NOT NULL,
    attribute_id integer NOT NULL,
    name text NOT NULL,
    type text,
    access text,
    notes text,
    unit text,
    value_category text,
    multiplier real,
    "precision" integer,
    conversion_type text,
    define text,
    entry_type text,
    min_value text,
    max_value text,
    default_value text,
    is_writable integer DEFAULT 0 NOT NULL,
    is_optional integer DEFAULT 0 NOT NULL,
    is_nullable integer DEFAULT 0 NOT NULL,
    is_deprecated integer DEFAULT 0 NOT NULL,
    write_privilege text,
    suppress integer DEFAULT 0,
    suppress_display integer DEFAULT 0,
    suppress_trigger integer DEFAULT 0,
    log_changes integer DEFAULT 1 NOT NULL,
    suppress_routine integer DEFAULT 1,
    user_interactive integer DEFAULT 0,
    system_name text,
    include_with_primary boolean DEFAULT false NOT NULL,
    is_telemetry integer DEFAULT 0 NOT NULL,
    CONSTRAINT attribute_dict_conversion_type_check CHECK ((conversion_type = ANY (ARRAY['linear'::text, 'illuminance'::text, 'color_temp'::text, 'epoch'::text, 'custom'::text, 'level'::text]))),
    CONSTRAINT attribute_dict_value_category_check CHECK ((value_category = ANY (ARRAY['mapped'::text, 'numeric'::text, 'string'::text, 'custom'::text, 'ignore'::text, 'complex'::text])))
);


--
-- Name: cluster_adapter_dict; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cluster_adapter_dict (
    protocol text NOT NULL,
    cluster_id integer NOT NULL,
    attribute_id integer NOT NULL,
    internal_value text NOT NULL,
    inbound_value text NOT NULL,
    zdisplay_name text,
    endpoint_type_id integer DEFAULT 0 NOT NULL,
    endpoint_type_name text,
    hot_value integer DEFAULT 0
);


--
-- Name: cluster_bit_dict; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cluster_bit_dict (
    protocol text DEFAULT 'Matter'::text NOT NULL,
    cluster_id integer NOT NULL,
    bit_position integer NOT NULL,
    code text NOT NULL,
    name text NOT NULL,
    summary text,
    is_provisional integer DEFAULT 0 NOT NULL
);


--
-- Name: cluster_command_arg_dict; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cluster_command_arg_dict (
    protocol text DEFAULT 'Matter'::text NOT NULL,
    cluster_id integer NOT NULL,
    command_id integer NOT NULL,
    argument_id integer NOT NULL,
    name text NOT NULL,
    type text NOT NULL,
    min_value text,
    max_value text,
    is_optional integer DEFAULT 0 NOT NULL,
    is_nullable integer DEFAULT 0 NOT NULL,
    notes text
);


--
-- Name: cluster_command_dict; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cluster_command_dict (
    protocol text DEFAULT 'Matter'::text NOT NULL,
    cluster_id integer NOT NULL,
    command_id integer NOT NULL,
    name text NOT NULL,
    direction text NOT NULL,
    is_optional integer DEFAULT 0 NOT NULL,
    is_provisional integer DEFAULT 0 NOT NULL,
    description text,
    required_feature text,
    suppress_routine integer DEFAULT 0,
    result_attribute_id integer,
    result_type text,
    result_value text,
    system_name text,
    CONSTRAINT cluster_command_dict_direction_check CHECK ((direction = ANY (ARRAY['client'::text, 'server'::text]))),
    CONSTRAINT cluster_command_dict_result_type_check CHECK ((result_type = ANY (ARRAY['static'::text, 'inverted'::text, 'from_param'::text, 'any'::text])))
);


--
-- Name: cluster_dict; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cluster_dict (
    protocol text NOT NULL,
    cluster_id integer NOT NULL,
    revision integer NOT NULL,
    name text NOT NULL,
    description text,
    define text,
    domain text,
    is_deprecated integer DEFAULT 0 NOT NULL,
    system_name text,
    is_utility boolean DEFAULT false NOT NULL
);


--
-- Name: cluster_event_dict; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cluster_event_dict (
    protocol text DEFAULT 'Matter'::text NOT NULL,
    cluster_id integer NOT NULL,
    event_id integer NOT NULL,
    name text NOT NULL,
    priority text,
    is_optional integer DEFAULT 0 NOT NULL,
    is_provisional integer DEFAULT 0 NOT NULL,
    description text
);


--
-- Name: cluster_event_field_dict; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cluster_event_field_dict (
    protocol text DEFAULT 'Matter'::text NOT NULL,
    cluster_id integer NOT NULL,
    event_id integer NOT NULL,
    field_id integer NOT NULL,
    name text NOT NULL,
    type text NOT NULL,
    min_value text,
    max_value text,
    is_optional integer DEFAULT 0 NOT NULL,
    is_nullable integer DEFAULT 0 NOT NULL,
    notes text
);


--
-- Name: cluster_group; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cluster_group (
    cluster_group_cid text NOT NULL,
    name text
);


--
-- Name: cluster_group_member; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cluster_group_member (
    cluster_group_cid text NOT NULL,
    cluster_cid text NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL
);


--
-- Name: kit; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.kit (
    kit_cid text NOT NULL,
    name text
);


--
-- Name: kit_member; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.kit_member (
    kit_cid text NOT NULL,
    endpoint_cid text NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL
);


--
-- Name: cluster_type_def_dict; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cluster_type_def_dict (
    protocol text DEFAULT 'Matter'::text NOT NULL,
    cluster_id integer NOT NULL,
    type text NOT NULL,
    type_kind text NOT NULL,
    base_type text,
    CONSTRAINT cluster_type_dict_kind_check CHECK ((type_kind = ANY (ARRAY['enum'::text, 'bitmap'::text, 'struct'::text])))
);


--
-- Name: cluster_type_value_dict; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cluster_type_value_dict (
    protocol text DEFAULT 'Matter'::text NOT NULL,
    cluster_id integer NOT NULL,
    type text NOT NULL,
    item_id integer NOT NULL,
    name text NOT NULL,
    bit_position integer,
    item_type text,
    is_optional integer DEFAULT 0 NOT NULL,
    is_nullable integer DEFAULT 0 NOT NULL,
    notes text
);


--
-- Name: device; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.device (
    device_cid text,
    node_cid text,
    bridge_cid text,
    location_id text,
    is_bridge integer,
    serial_number text,
    name text
);


--
-- Name: device_service; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.device_service (
    device_cid text,
    endpoint_cid text,
    sort integer NOT NULL,
    name text,
    user_override_seconds integer,
    override_indicator_cid text,
    override_indicator_type text DEFAULT 'cluster'::text NOT NULL,
    override_held integer DEFAULT 0 NOT NULL,
    override_held_state text,
    override_held_since timestamp with time zone,
    level_curve text
);


--
-- Name: endpoint; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.endpoint (
    endpoint_cid text NOT NULL,
    endpoint_type_id integer NOT NULL,
    endpoint_type_revision integer NOT NULL,
    protocol text NOT NULL,
    fabric_id text,
    node_id text,
    endpoint_id integer
);


--
-- Name: endpoint_type_cluster_dict; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.endpoint_type_cluster_dict (
    protocol text NOT NULL,
    endpoint_type_id integer NOT NULL,
    cluster_id integer NOT NULL,
    is_required integer DEFAULT 0 NOT NULL,
    is_server integer DEFAULT 1 NOT NULL
);


--
-- Name: endpoint_type_dict; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.endpoint_type_dict (
    protocol text NOT NULL,
    endpoint_type_id integer NOT NULL,
    revision integer,
    name text NOT NULL,
    class text NOT NULL,
    description text,
    code_name text,
    scope text,
    superset text,
    system_name text,
    primary_cluster_id integer
);


--
-- Name: event_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.event_log (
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
    initiated_by text DEFAULT 'device'::text NOT NULL
);


--
-- Name: fabric; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fabric (
    fabric_cid text NOT NULL,
    protocol text NOT NULL,
    fabric_id text NOT NULL,
    name text,
    created_at text
);


--
-- Name: holiday_custom; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.holiday_custom (
    holiday_id text NOT NULL,
    name text NOT NULL,
    month integer NOT NULL,
    day integer NOT NULL,
    year integer,
    created_at text DEFAULT (now())::text
);


--
-- Name: invite_token; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invite_token (
    token_id text NOT NULL,
    user_id text NOT NULL,
    kind text NOT NULL,
    expires_at text NOT NULL,
    created_at text NOT NULL
);


--
-- Name: location; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.location (
    location_id text NOT NULL,
    name text NOT NULL,
    parent_id text,
    created_at text DEFAULT (now())::text
);


--
-- Name: mode; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mode (
    mode_cid text NOT NULL,
    name text NOT NULL,
    description text,
    is_active integer DEFAULT 0 NOT NULL,
    created_at text NOT NULL,
    sort integer
);


--
-- Name: node; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.node (
    node_cid text NOT NULL,
    date_commissioned text,
    last_seen text,
    status integer DEFAULT 1,
    is_bridge integer DEFAULT 0 NOT NULL,
    protocol text NOT NULL,
    fabric_id text,
    node_id text,
    vendor_id text,
    product_id text,
    offline_tier text DEFAULT 'non_critical'::text NOT NULL
);


--
-- Name: node_quirk; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.node_quirk (
    protocol text NOT NULL,
    vendor_id text NOT NULL,
    product_id text NOT NULL,
    endpoint_id integer NOT NULL,
    correct_type_id integer NOT NULL,
    notes text
);


--
-- Name: note; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.note (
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
    conflict integer DEFAULT 0 NOT NULL
);


--
-- Name: note_item; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.note_item (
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
    high_priority integer DEFAULT 0 NOT NULL
);


--
-- Name: note_message; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.note_message (
    message_id text NOT NULL,
    owner_user_id text NOT NULL,
    sender text NOT NULL,
    text text NOT NULL,
    created_at bigint NOT NULL,
    agent_label text,
    agent_model text
);


--
-- Name: notification_channel; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.notification_channel (
    user_id text NOT NULL,
    channel_type text NOT NULL,
    address text NOT NULL,
    is_active integer DEFAULT 1 NOT NULL,
    created_at text DEFAULT now() NOT NULL
);


--
-- Name: notification_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.notification_log (
    log_id text NOT NULL,
    user_id text,
    alert_id text,
    channel_type text NOT NULL,
    event_type text NOT NULL,
    title text NOT NULL,
    message text,
    priority text NOT NULL,
    status text NOT NULL,
    error_msg text,
    sent_at text DEFAULT now() NOT NULL,
    acked_at text,
    acked_by text
);


--
-- Name: notification_pref; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.notification_pref (
    user_id text NOT NULL,
    event_type text NOT NULL,
    channel_type text NOT NULL,
    min_priority text DEFAULT 'normal'::text NOT NULL,
    is_active integer NOT NULL
);


--
-- Name: retention_policy; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.retention_policy (
    policy_id text NOT NULL,
    log_table text NOT NULL,
    timestamp_column text,
    match_column text,
    match_value text,
    retain_days integer NOT NULL,
    priority integer DEFAULT 0 NOT NULL,
    is_active integer DEFAULT 1 NOT NULL,
    description text
);


--
-- Name: routine; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.routine (
    routine_cid text NOT NULL,
    name text NOT NULL,
    description text,
    enabled integer DEFAULT 1 NOT NULL,
    created_at text NOT NULL
);


--
-- Name: routine_action; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.routine_action (
    routine_cid text NOT NULL,
    execution_order integer NOT NULL,
    action_type text NOT NULL,
    target_cid text,
    command text,
    params text,
    delay_ms integer,
    is_broken integer DEFAULT 0 NOT NULL,
    broken_cid text,
    target_routine_cid text,
    on_error text DEFAULT 'continue'::text NOT NULL,
    enabled integer DEFAULT 1,
    created_at text
);


--
-- Name: schedule; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.schedule (
    schedule_cid text NOT NULL,
    name text NOT NULL,
    description text,
    created_at text DEFAULT (now())::text
);


--
-- Name: schedule_segment; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.schedule_segment (
    segment_id text NOT NULL,
    schedule_cid text NOT NULL,
    recurrence text NOT NULL,
    start_spec text,
    end_spec text,
    label text,
    created_at text DEFAULT (now())::text
);


--
-- Name: session_token; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.session_token (
    token_id text NOT NULL,
    user_id text NOT NULL,
    expires_at text NOT NULL,
    created_at text DEFAULT now() NOT NULL
);


--
-- Name: sound_library; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sound_library (
    sound_id text NOT NULL,
    name text NOT NULL,
    file_path text NOT NULL,
    category text NOT NULL,
    is_active integer DEFAULT 1 NOT NULL,
    created_at text DEFAULT now() NOT NULL
);


--
-- Name: system_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.system_log (
    "timestamp" text,
    level text,
    function text,
    message text,
    data text
);


--
-- Name: telemetry; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.telemetry (
    target_cid text NOT NULL,
    value real NOT NULL,
    recorded_at text NOT NULL
);


--
-- Name: telemetry_rollup; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.telemetry_rollup (
    target_cid text NOT NULL,
    granularity text NOT NULL,
    bucket text NOT NULL,
    min_value real NOT NULL,
    max_value real NOT NULL,
    avg_value real NOT NULL,
    sample_count integer NOT NULL
);


--
-- Name: timer; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.timer (
    timer_cid text NOT NULL,
    timer_type text NOT NULL,
    target_cid text NOT NULL,
    target_type text DEFAULT 'cluster'::text NOT NULL,
    action text NOT NULL,
    fire_at timestamp with time zone,
    status text DEFAULT 'active'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    fired_at timestamp with time zone,
    CONSTRAINT timer_status_check CHECK ((status = ANY (ARRAY['active'::text, 'fired'::text, 'cancelled'::text]))),
    CONSTRAINT timer_target_type_check CHECK ((target_type = ANY (ARRAY['cluster'::text, 'group'::text, 'endpoint'::text]))),
    CONSTRAINT timer_type_check CHECK ((timer_type = ANY (ARRAY['adhoc'::text, 'override'::text])))
);


--
-- Name: trigger; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.trigger (
    trigger_cid text NOT NULL,
    name text,
    enabled integer,
    created_at text,
    is_broken integer DEFAULT 0 NOT NULL,
    broken_cid text,
    description text,
    source_logic text DEFAULT 'or'::text NOT NULL
);
ALTER TABLE ONLY public.trigger ALTER COLUMN source_logic SET STORAGE PLAIN;


--
-- Name: trigger_mod; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.trigger_mod (
    trigger_cid text NOT NULL,
    modifier text NOT NULL,
    value text NOT NULL,
    created_at text
);


--
-- Name: trigger_source; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.trigger_source (
    trigger_cid text NOT NULL,
    target_cid text,
    target_type text,
    internal_value text,
    enabled integer DEFAULT 1,
    created_at text,
    evaluation_order integer,
    comparison_operator text DEFAULT 'eq'::text,
    threshold_value text,
    source_cid text NOT NULL,
    fire_mode text DEFAULT 'change'::text NOT NULL,
    hold_duration_seconds integer,
    recurring_interval_minutes integer,
    max_repeats integer,
    time_spec text
);


--
-- Name: user_account; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_account (
    user_id text NOT NULL,
    email text,
    password_hash text,
    display_name text,
    settings text DEFAULT '{"theme":"light","timezone":null,"time_format":"12h","date_format":"MDY","temperature":"C"}'::text NOT NULL,
    created_at text DEFAULT now() NOT NULL,
    last_seen_at text DEFAULT now() NOT NULL,
    role text DEFAULT 'user'::text NOT NULL,
    last_login_at text
);


--
-- Name: user_favorites; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_favorites (
    user_id text NOT NULL,
    cid text NOT NULL,
    created_at text DEFAULT now() NOT NULL,
    sort integer
);


--
-- Name: action action_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.action
    ADD CONSTRAINT action_pkey PRIMARY KEY (owner_cid, action_cid, on_event);


--
-- Name: alert_ alert__name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.alert_
    ADD CONSTRAINT alert__name_key UNIQUE (name);


--
-- Name: alert_ alert__system_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.alert_
    ADD CONSTRAINT alert__system_key_key UNIQUE (system_key);


--
-- Name: alert_ alert__pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.alert_
    ADD CONSTRAINT alert__pkey PRIMARY KEY (alert_id);


--
-- Name: alert_action alert_action_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.alert_action
    ADD CONSTRAINT alert_action_pkey PRIMARY KEY (action_id);


--
-- Name: attribute_dict attribute_dict_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.attribute_dict
    ADD CONSTRAINT attribute_dict_pkey PRIMARY KEY (protocol, cluster_id, attribute_id);


--
-- Name: routine_action automation_action_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.routine_action
    ADD CONSTRAINT automation_action_pkey PRIMARY KEY (routine_cid, execution_order);


--
-- Name: routine automation_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.routine
    ADD CONSTRAINT automation_pkey PRIMARY KEY (routine_cid);


--
-- Name: cluster_adapter_dict cluster_adapter_dict_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cluster_adapter_dict
    ADD CONSTRAINT cluster_adapter_dict_pkey PRIMARY KEY (protocol, cluster_id, attribute_id, inbound_value, endpoint_type_id);


--
-- Name: cluster_command_arg_dict cluster_command_arg_dict_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cluster_command_arg_dict
    ADD CONSTRAINT cluster_command_arg_dict_pkey PRIMARY KEY (protocol, cluster_id, command_id, argument_id);


--
-- Name: cluster_command_dict cluster_command_dict_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cluster_command_dict
    ADD CONSTRAINT cluster_command_dict_pkey PRIMARY KEY (protocol, cluster_id, command_id);


--
-- Name: cluster_dict cluster_dict_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cluster_dict
    ADD CONSTRAINT cluster_dict_pkey PRIMARY KEY (protocol, cluster_id);


--
-- Name: cluster_event_dict cluster_event_dict_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cluster_event_dict
    ADD CONSTRAINT cluster_event_dict_pkey PRIMARY KEY (protocol, cluster_id, event_id);


--
-- Name: cluster_event_field_dict cluster_event_field_dict_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cluster_event_field_dict
    ADD CONSTRAINT cluster_event_field_dict_pkey PRIMARY KEY (protocol, cluster_id, event_id, field_id);


--
-- Name: cluster_bit_dict cluster_feature_dict_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cluster_bit_dict
    ADD CONSTRAINT cluster_feature_dict_pkey PRIMARY KEY (protocol, cluster_id, bit_position);


--
-- Name: cluster_group_member cluster_group_member_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cluster_group_member
    ADD CONSTRAINT cluster_group_member_pkey PRIMARY KEY (cluster_group_cid, cluster_cid);


--
-- Name: cluster_group cluster_group_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cluster_group
    ADD CONSTRAINT cluster_group_pkey PRIMARY KEY (cluster_group_cid);


--
-- Name: kit kit_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kit
    ADD CONSTRAINT kit_pkey PRIMARY KEY (kit_cid);


--
-- Name: kit_member kit_member_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kit_member
    ADD CONSTRAINT kit_member_pkey PRIMARY KEY (kit_cid, endpoint_cid);


--
-- Name: cluster_type_def_dict cluster_type_dict_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cluster_type_def_dict
    ADD CONSTRAINT cluster_type_dict_pkey PRIMARY KEY (protocol, cluster_id, type);


--
-- Name: cluster_type_value_dict cluster_type_item_dict_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cluster_type_value_dict
    ADD CONSTRAINT cluster_type_item_dict_pkey PRIMARY KEY (protocol, cluster_id, type, item_id);


--
-- Name: device_service device_service_device_cid_endpoint_cid_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.device_service
    ADD CONSTRAINT device_service_device_cid_endpoint_cid_key UNIQUE (device_cid, endpoint_cid);


--
-- Name: endpoint endpoint_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.endpoint
    ADD CONSTRAINT endpoint_pkey PRIMARY KEY (endpoint_cid);


--
-- Name: endpoint_type_cluster_dict endpoint_type_cluster_dict_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.endpoint_type_cluster_dict
    ADD CONSTRAINT endpoint_type_cluster_dict_pkey PRIMARY KEY (protocol, endpoint_type_id, cluster_id);


--
-- Name: endpoint_type_dict endpoint_type_dict_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.endpoint_type_dict
    ADD CONSTRAINT endpoint_type_dict_pkey PRIMARY KEY (protocol, endpoint_type_id);


--
-- Name: event_log event_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_log
    ADD CONSTRAINT event_log_pkey PRIMARY KEY (event_id);


--
-- Name: fabric fabric_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fabric
    ADD CONSTRAINT fabric_pkey PRIMARY KEY (fabric_cid);


--
-- Name: holiday_custom holiday_custom_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.holiday_custom
    ADD CONSTRAINT holiday_custom_pkey PRIMARY KEY (holiday_id);


--
-- Name: invite_token invite_token_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invite_token
    ADD CONSTRAINT invite_token_pkey PRIMARY KEY (token_id);


--
-- Name: location location_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.location
    ADD CONSTRAINT location_pkey PRIMARY KEY (location_id);


--
-- Name: mode mode_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mode
    ADD CONSTRAINT mode_pkey PRIMARY KEY (mode_cid);


--
-- Name: node node_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.node
    ADD CONSTRAINT node_pkey PRIMARY KEY (node_cid);


--
-- Name: note_item note_item_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.note_item
    ADD CONSTRAINT note_item_pkey PRIMARY KEY (item_id);


--
-- Name: note_message note_message_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.note_message
    ADD CONSTRAINT note_message_pkey PRIMARY KEY (message_id);


--
-- Name: note note_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.note
    ADD CONSTRAINT note_pkey PRIMARY KEY (card_id);


--
-- Name: notification_channel notification_channel_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notification_channel
    ADD CONSTRAINT notification_channel_pkey PRIMARY KEY (user_id, channel_type);


--
-- Name: notification_log notification_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notification_log
    ADD CONSTRAINT notification_log_pkey PRIMARY KEY (log_id);


--
-- Name: notification_pref notification_pref_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notification_pref
    ADD CONSTRAINT notification_pref_pkey PRIMARY KEY (user_id, event_type, channel_type);


--
-- Name: retention_policy retention_policy_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.retention_policy
    ADD CONSTRAINT retention_policy_pkey PRIMARY KEY (policy_id);


--
-- Name: schedule schedule_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.schedule
    ADD CONSTRAINT schedule_pkey PRIMARY KEY (schedule_cid);


--
-- Name: schedule_segment schedule_segment_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.schedule_segment
    ADD CONSTRAINT schedule_segment_pkey PRIMARY KEY (segment_id);


--
-- Name: session_token session_token_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_token
    ADD CONSTRAINT session_token_pkey PRIMARY KEY (token_id);


--
-- Name: sound_library sound_library_filepath_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sound_library
    ADD CONSTRAINT sound_library_filepath_key UNIQUE (file_path);


--
-- Name: sound_library sound_library_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sound_library
    ADD CONSTRAINT sound_library_name_key UNIQUE (name);


--
-- Name: sound_library sound_library_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sound_library
    ADD CONSTRAINT sound_library_pkey PRIMARY KEY (sound_id);


--
-- Name: telemetry_rollup telemetry_rollup_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.telemetry_rollup
    ADD CONSTRAINT telemetry_rollup_pkey PRIMARY KEY (target_cid, granularity, bucket);


--
-- Name: timer timer_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.timer
    ADD CONSTRAINT timer_pkey PRIMARY KEY (timer_cid);


--
-- Name: trigger_mod trigger_mod_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trigger_mod
    ADD CONSTRAINT trigger_mod_pkey PRIMARY KEY (trigger_cid, modifier, value);


--
-- Name: trigger_source trigger_source_pk; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trigger_source
    ADD CONSTRAINT trigger_source_pk PRIMARY KEY (source_cid);


--
-- Name: trigger triggers_pk; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trigger
    ADD CONSTRAINT triggers_pk PRIMARY KEY (trigger_cid);


--
-- Name: user_account user_account_email_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_account
    ADD CONSTRAINT user_account_email_key UNIQUE (email);


--
-- Name: user_account user_account_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_account
    ADD CONSTRAINT user_account_pkey PRIMARY KEY (user_id);


--
-- Name: user_favorites user_favorites_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_favorites
    ADD CONSTRAINT user_favorites_pkey PRIMARY KEY (user_id, cid);


--
-- Name: idx_action_owner; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_action_owner ON public.action USING btree (owner_cid, on_event, execution_order);


--
-- Name: idx_event_log_target_time; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_event_log_target_time ON public.event_log USING btree (target_cid, "timestamp" DESC);


--
-- Name: idx_event_log_timestamp; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_event_log_timestamp ON public.event_log USING btree ("timestamp");


--
-- Name: idx_invite_token_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_invite_token_user ON public.invite_token USING btree (user_id);


--
-- Name: idx_note_archived; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_note_archived ON public.note USING btree (archived, archived_at);


--
-- Name: idx_note_flagged; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_note_flagged ON public.note USING btree (flagged);


--
-- Name: idx_note_item_archived; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_note_item_archived ON public.note_item USING btree (archived, archived_at);


--
-- Name: idx_note_item_card; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_note_item_card ON public.note_item USING btree (card_id);


--
-- Name: idx_note_message_owner; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_note_message_owner ON public.note_message USING btree (owner_user_id, created_at);


--
-- Name: idx_note_owner; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_note_owner ON public.note USING btree (owner_user_id);


--
-- Name: idx_notification_log_inbox; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_notification_log_inbox ON public.notification_log USING btree (channel_type, acked_at);


--
-- Name: idx_notification_log_sent_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_notification_log_sent_at ON public.notification_log USING btree (sent_at);


--
-- Name: idx_schedule_segment_cid; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_schedule_segment_cid ON public.schedule_segment USING btree (schedule_cid);


--
-- Name: idx_system_log_timestamp; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_system_log_timestamp ON public.system_log USING btree ("timestamp");


--
-- Name: idx_telemetry_recorded_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_telemetry_recorded_at ON public.telemetry USING btree (recorded_at);


--
-- Name: idx_telemetry_rollup_bucket; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_telemetry_rollup_bucket ON public.telemetry_rollup USING btree (bucket);


--
-- Name: idx_telemetry_target_time; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_telemetry_target_time ON public.telemetry USING btree (target_cid, recorded_at);


--
-- Name: idx_trigger_source_trigger; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_trigger_source_trigger ON public.trigger_source USING btree (trigger_cid);


--
-- Name: timer_one_active_adhoc_per_target; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX timer_one_active_adhoc_per_target ON public.timer USING btree (target_cid) WHERE ((timer_type = 'adhoc'::text) AND (status = 'active'::text));


--
-- Name: timer_one_active_override_per_target; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX timer_one_active_override_per_target ON public.timer USING btree (target_cid) WHERE ((timer_type = 'override'::text) AND (status = 'active'::text));


--
-- Name: alert_action alert_action_alert_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.alert_action
    ADD CONSTRAINT alert_action_alert_id_fkey FOREIGN KEY (alert_id) REFERENCES public.alert_(alert_id) ON DELETE CASCADE;


--
-- Name: alert_action alert_action_sound_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.alert_action
    ADD CONSTRAINT alert_action_sound_id_fkey FOREIGN KEY (sound_id) REFERENCES public.sound_library(sound_id) ON DELETE SET NULL;


--
-- Name: alert_action alert_action_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.alert_action
    ADD CONSTRAINT alert_action_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.user_account(user_id) ON DELETE SET NULL;


--
-- Name: invite_token invite_token_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invite_token
    ADD CONSTRAINT invite_token_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.user_account(user_id) ON DELETE CASCADE;


--
-- Name: notification_channel notification_channel_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notification_channel
    ADD CONSTRAINT notification_channel_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.user_account(user_id) ON DELETE CASCADE;


--
-- Name: notification_pref notification_pref_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notification_pref
    ADD CONSTRAINT notification_pref_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.user_account(user_id) ON DELETE CASCADE;


--
-- Name: session_token session_token_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_token
    ADD CONSTRAINT session_token_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.user_account(user_id) ON DELETE CASCADE;


--
-- Name: user_favorites user_favorites_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_favorites
    ADD CONSTRAINT user_favorites_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.user_account(user_id) ON DELETE CASCADE;


--
-- PostgreSQL database dump complete
--

\unrestrict 7efanWFEuShvLPkILCOq43S9PqwW77MZhndPwavhSu7oHm52ygd7n7OQfqfBiVB

