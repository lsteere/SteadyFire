-- ============================================================================
-- YoLink catalog + mapping schema
-- ============================================================================
-- Replaces the hardcoded _DEVICE_MAP in YoLink.js with database-driven device
-- definitions, mirroring how Matter's full cluster/attribute surface lives in
-- the *_dict tables while the adapter implements a subset.
--
-- TWO layers, deliberately separated by OWNERSHIP:
--
--   1. CATALOG dicts  (yolink_*_dict)  — MACHINE-OWNED REFERENCE.
--      A faithful capture of YoLink's PUBLISHED API (doc.yosmart.com), one row
--      per documented state field / method / device type. Generated wholesale by
--      the importer (server/data/yolink/import_catalog.mjs) — never hand-edited —
--      exactly as Matter's *_dict tables are generated from the spec. The server
--      loads them at startup (see _loadCatalog) as reference: validating that a
--      map's source_field exists, the unknown-field detector, and UI. `_dict`
--      (vs `_map`) marks them reference data; loaded at init, not re-queried.
--
--   2. MAP tables  (yolink_*_map)  — HUMAN-OWNED, OPERATIONAL.
--      The implemented subset: which native field -> which canonical Matter
--      cluster/attribute + transform, and which canonical command -> which
--      native method. The interpreter in YoLink.js joins these at connect() to
--      build the in-memory model that drove _DEVICE_MAP before. Never touched
--      by the importer, so re-imports can't clobber mappings.
--
-- No `protocol` column: the yolink_ prefix already scopes these to YoLink
-- (unlike the shared *_dict tables that hold multiple protocols).
-- Generic SQL — runs on both SQLite and PostgreSQL. Idempotent, hand-run.
-- ============================================================================

BEGIN;

-- ── CATALOG: device types ────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS yolink_type_dict (
    yolink_type text NOT NULL,
    system_name text,
    description text,
    CONSTRAINT yolink_type_dict_pkey PRIMARY KEY (yolink_type)
);

-- ── CATALOG: native state fields (attributes) per type ───────────────────────
-- field is the documented dotted path minus the `data.` envelope
-- (e.g. 'state.alarm.lowBattery', 'state.temperature', 'loraInfo.signal').
CREATE TABLE IF NOT EXISTS yolink_attribute_dict (
    yolink_type text NOT NULL,
    field text NOT NULL,
    data_type text,                       -- normalized: bool|int|float|string|date|array|object
    is_required integer DEFAULT 0 NOT NULL,
    enum_values text,                     -- JSON array of tokens, or NULL
    description text,
    CONSTRAINT yolink_attribute_dict_pkey PRIMARY KEY (yolink_type, field)
);

-- ── CATALOG: native methods (functions) + their params, one row per param ────
-- Mirrors how cluster_command_arg_dict models Matter command args. A param-less
-- method is a single row with param_name '' (empty sentinel keeps the PK clean).
CREATE TABLE IF NOT EXISTS yolink_function_dict (
    yolink_type text NOT NULL,
    method text NOT NULL,
    param_name text DEFAULT '' NOT NULL,
    param_type text,
    is_required integer DEFAULT 0 NOT NULL,
    description text,
    CONSTRAINT yolink_function_dict_pkey PRIMARY KEY (yolink_type, method, param_name)
);

-- ── MAP: type -> synthesized endpoints (services) ───────────────────────────
-- endpoint_id ordering implies the lead service; "primary" is decided downstream
-- (device_service.sort), so no is_primary flag here.
CREATE TABLE IF NOT EXISTS yolink_endpoint_map (
    yolink_type text NOT NULL,
    endpoint_id integer NOT NULL,
    endpoint_type_id integer NOT NULL,    -- -> endpoint_type_dict (protocol='YoLink')
    CONSTRAINT yolink_endpoint_map_pkey PRIMARY KEY (yolink_type, endpoint_id)
);

-- ── MAP: native field -> canonical cluster/attribute + transform ────────────
-- source_field references a yolink_attribute_dict.field (validated at load).
-- transform names a function in YoLink._TRANSFORMS; transform_arg is JSON
-- (e.g. {"true":"open"} for bool_token) or NULL.
CREATE TABLE IF NOT EXISTS yolink_attribute_map (
    yolink_type text NOT NULL,
    endpoint_id integer NOT NULL,
    source_field text NOT NULL,
    cluster_id integer NOT NULL,
    attribute_id integer NOT NULL,
    transform text NOT NULL,
    transform_arg text,
    CONSTRAINT yolink_attribute_map_pkey PRIMARY KEY (yolink_type, endpoint_id, cluster_id, attribute_id)
);

-- ── MAP: canonical command -> native YoLink method ──────────────────────────
-- method is the bare YoLink action (e.g. 'setState', 'toggle'); the interpreter
-- prefixes the device type at runtime ('<yolink_type>.<method>'), since a
-- device's commands are always namespaced by its own type. params_template +
-- echo are JSON (or NULL). echo carries an optimistic result for momentary
-- devices that report no state (e.g. the garage controller).
CREATE TABLE IF NOT EXISTS yolink_command_map (
    yolink_type text NOT NULL,
    cluster_id integer NOT NULL,
    command_name text NOT NULL,
    method text NOT NULL,
    params_template text,                 -- static JSON params, or NULL when computed
    param_transform text,                 -- names a param-builder in YoLink._PARAM_BUILDERS
                                          -- (e.g. 'level_params' for MoveToLevel); overrides params_template
    echo text,                            -- optimistic result JSON for state-less devices (garage)
    CONSTRAINT yolink_command_map_pkey PRIMARY KEY (yolink_type, cluster_id, command_name)
);

COMMIT;
