-- ---------------------------------------------------------------------------
-- 0016 — condition rules: make level 3 reachable
-- ---------------------------------------------------------------------------
-- Until now every seeded situation was `health` — the SYSTEM is struggling —
-- and the whole scale topped out at 2. Level 3 existed in the code, was
-- enforced as condition-only by the editor and the update command, and could
-- never actually happen: there was no path from "a sensor says the world is
-- wrong" to a severity at all.
--
-- This adds that path as DATA rather than code. A condition is "this attribute,
-- on this kind of device, currently reads this way", and which readings count
-- lives in `condition_rule`.
--
-- KEYED BY endpoint_type_id, and that is not incidental. A water leak detector
-- (type 67) and a contact sensor (type 21) both report cluster 69 / attribute 0
-- — the identical attribute on the identical cluster. A rule keyed only on
-- (cluster_id, attribute_id, value) would raise a flood emergency every time a
-- door opened. The device TYPE is what separates them, so it is part of the key.
--
-- Nothing here stores "is in alarm". The situation is true for exactly as long
-- as the attribute reads that way, so a sensor that clears clears the situation
-- with it, and a restart re-derives the same answer from the same state — the
-- same rule migration 0015 applied to target availability.
--
-- Only situations that can actually be DETECTED are declared. Each key added to
-- SITUATIONS in shared/Severity.js ships with its rule below; intrusion is
-- deliberately absent — "an open door means a break-in" is a policy choice a
-- user makes, not a fact a device reports, and there is no authoring UI for it
-- yet. The mode_cid column is here so that rule is expressible the day there is.
-- ---------------------------------------------------------------------------

CREATE TABLE condition_rule (
    condition_rule_id   integer PRIMARY KEY,
    protocol            text,              -- NULL = any protocol
    endpoint_type_id    integer NOT NULL,
    cluster_id          integer NOT NULL,
    attribute_id        integer NOT NULL,
    -- Same operator vocabulary and column names as watch_source, so the shared
    -- comparison serves both and a user meets one comparison language, not two.
    comparison_operator text    NOT NULL DEFAULT 'eq',
    internal_value      text,
    threshold_value     text,
    situation_key       text    NOT NULL,
    mode_cid            text,              -- NULL = applies in every mode
    enabled             integer NOT NULL DEFAULT 1,
    CONSTRAINT condition_rule_op_ck CHECK (comparison_operator IN
        ('eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'between', 'outside'))
);

CREATE INDEX idx_condition_rule_type ON condition_rule (endpoint_type_id);

-- ---------------------------------------------------------------------------
-- Seeded rules (Bucket 3 — system defaults on fixed ids, user edits survive)
-- ---------------------------------------------------------------------------
-- Values are INTERNAL values (the resolved strings the rest of the system
-- compares against), not raw wire values — matching what watch_source stores.

-- Water leak. Both adapters resolve type 67 / cluster 69 / attr 0 to the same
-- internal vocabulary, so the rule is written once per protocol against it.
INSERT OR IGNORE INTO condition_rule
    (condition_rule_id, protocol, endpoint_type_id, cluster_id, attribute_id,
     comparison_operator, internal_value, situation_key)
VALUES
    (1, 'Matter', 67, 69, 0, 'eq', 'Leak Detected', 'condition.leak'),
    (2, 'YoLink', 67, 69, 0, 'eq', 'Leak Detected', 'condition.leak');

-- Smoke and CO. AlarmStateEnum resolves to Normal / Warning / Critical, so
-- "anything but Normal" is one rule per alarm rather than one per level — and
-- a Warning from a smoke alarm is not something to stay quiet about.
INSERT OR IGNORE INTO condition_rule
    (condition_rule_id, protocol, endpoint_type_id, cluster_id, attribute_id,
     comparison_operator, internal_value, situation_key)
VALUES
    (3, 'Matter', 118, 92, 1, 'ne', 'Normal', 'condition.smoke'),
    (4, 'Matter', 118, 92, 2, 'ne', 'Normal', 'condition.co');

-- Freeze. A frozen pipe is the world going wrong, not the system failing, so it
-- is a condition and not a health situation.
INSERT OR IGNORE INTO condition_rule
    (condition_rule_id, protocol, endpoint_type_id, cluster_id, attribute_id,
     comparison_operator, internal_value, situation_key)
VALUES
    (5, 'Matter', 65, 69, 0, 'eq', 'Frozen', 'condition.freeze');

-- ---------------------------------------------------------------------------
-- Policy rows for the new situations
-- ---------------------------------------------------------------------------
-- Every declared situation needs a row per importance or auditPolicy() fails at
-- boot. kind = 'condition' is what unlocks level 3 for these keys and keeps it
-- shut for every health situation.
--
-- benign sits at 2 rather than 3 on purpose: importance still means something
-- for conditions, so a sensor a user has marked unimportant stays serious
-- instead of screaming. It does NOT drop to 1 — a leak is a leak, and the
-- importance dial should not be able to silence one.
INSERT OR IGNORE INTO severity_policy (situation_key, importance, level, kind) VALUES
    ('condition.leak',   'benign',       2, 'condition'),
    ('condition.leak',   'non_critical', 3, 'condition'),
    ('condition.leak',   'critical',     3, 'condition'),

    ('condition.smoke',  'benign',       2, 'condition'),
    ('condition.smoke',  'non_critical', 3, 'condition'),
    ('condition.smoke',  'critical',     3, 'condition'),

    ('condition.co',     'benign',       2, 'condition'),
    ('condition.co',     'non_critical', 3, 'condition'),
    ('condition.co',     'critical',     3, 'condition'),

    ('condition.freeze', 'benign',       2, 'condition'),
    ('condition.freeze', 'non_critical', 3, 'condition'),
    ('condition.freeze', 'critical',     3, 'condition');

-- ---------------------------------------------------------------------------
-- System alerts, one per condition (Bucket 3)
-- ---------------------------------------------------------------------------
-- system_key is deliberately IDENTICAL to situation_key, so raising a condition
-- and alerting on it need no lookup table between them — Notification.fireSystem
-- takes the situation key directly. One alert per condition rather than a shared
-- one with a token for the kind: the templates then use only the canonical
-- {source_device_name} token, and each reads like something a person wrote.
INSERT OR IGNORE INTO alert_
    (alert_id, system_key, name, description, priority, is_emergency, is_active, message_template)
VALUES
    ('Alert.c0nd0001-0000-4000-8000-000000000001', 'condition.leak',   'Water Leak Detected',
     'A leak detector reported water.', 'urgent', 1, 1,
     'EMERGENCY: Water leak detected at {source_device_name}'),
    ('Alert.c0nd0002-0000-4000-8000-000000000002', 'condition.smoke',  'Smoke Detected',
     'A smoke alarm reported smoke.', 'urgent', 1, 1,
     'EMERGENCY: Smoke detected at {source_device_name}'),
    ('Alert.c0nd0003-0000-4000-8000-000000000003', 'condition.co',     'Carbon Monoxide Detected',
     'A CO alarm reported carbon monoxide.', 'urgent', 1, 1,
     'EMERGENCY: Carbon monoxide detected at {source_device_name}'),
    ('Alert.c0nd0004-0000-4000-8000-000000000004', 'condition.freeze', 'Freezing Detected',
     'A freeze detector reported freezing conditions.', 'urgent', 1, 1,
     'EMERGENCY: Freezing conditions at {source_device_name}');

-- An alert with no action rows logs "has no active actions" and fires nothing,
-- so every one above gets the full set. Which of them actually fire is decided
-- per level at fire time from config.severity_routing — these rows say what is
-- POSSIBLE, the routing says what is chosen.
INSERT OR IGNORE INTO alert_action
    (action_id, alert_id, action_type, target_users, target_role, sound_type, volume, is_active)
VALUES
    ('Action.c0nd0001-0000-4000-8000-000000000011', 'Alert.c0nd0001-0000-4000-8000-000000000001', 'app_notification', 'all',  NULL,    'chime', 80, 1),
    ('Action.c0nd0001-0000-4000-8000-000000000012', 'Alert.c0nd0001-0000-4000-8000-000000000001', 'audio',            'all',  NULL,    'tts',   80, 1),
    ('Action.c0nd0001-0000-4000-8000-000000000013', 'Alert.c0nd0001-0000-4000-8000-000000000001', 'email',            'role', 'admin', NULL,  NULL, 1),

    ('Action.c0nd0002-0000-4000-8000-000000000021', 'Alert.c0nd0002-0000-4000-8000-000000000002', 'app_notification', 'all',  NULL,    'chime', 80, 1),
    ('Action.c0nd0002-0000-4000-8000-000000000022', 'Alert.c0nd0002-0000-4000-8000-000000000002', 'audio',            'all',  NULL,    'tts',   80, 1),
    ('Action.c0nd0002-0000-4000-8000-000000000023', 'Alert.c0nd0002-0000-4000-8000-000000000002', 'email',            'role', 'admin', NULL,  NULL, 1),

    ('Action.c0nd0003-0000-4000-8000-000000000031', 'Alert.c0nd0003-0000-4000-8000-000000000003', 'app_notification', 'all',  NULL,    'chime', 80, 1),
    ('Action.c0nd0003-0000-4000-8000-000000000032', 'Alert.c0nd0003-0000-4000-8000-000000000003', 'audio',            'all',  NULL,    'tts',   80, 1),
    ('Action.c0nd0003-0000-4000-8000-000000000033', 'Alert.c0nd0003-0000-4000-8000-000000000003', 'email',            'role', 'admin', NULL,  NULL, 1),

    ('Action.c0nd0004-0000-4000-8000-000000000041', 'Alert.c0nd0004-0000-4000-8000-000000000004', 'app_notification', 'all',  NULL,    'chime', 80, 1),
    ('Action.c0nd0004-0000-4000-8000-000000000042', 'Alert.c0nd0004-0000-4000-8000-000000000004', 'audio',            'all',  NULL,    'tts',   80, 1),
    ('Action.c0nd0004-0000-4000-8000-000000000043', 'Alert.c0nd0004-0000-4000-8000-000000000004', 'email',            'role', 'admin', NULL,  NULL, 1);
