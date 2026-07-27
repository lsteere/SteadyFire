-- ---------------------------------------------------------------------------
-- 0017 — system fault: make telling a person a deliberate act
-- ---------------------------------------------------------------------------
-- Until now shared/Utils.js raised a user alert from inside log(), for every
-- ERROR-level line. Two unrelated axes were wired together: a log level says
-- how loud a line is in the DEVELOPER's log, severity says how urgent
-- something is for a PERSON. There is no threshold on the first that answers
-- the second — a flaky cloud reconnect is a legitimate ERROR to log and a
-- non-event to a human — so the fix is severance, not tuning.
--
-- What that cost, measured on this box over 14 days: 274 ERROR rows, each one
-- emailing every admin and chiming every user at 80%. 177 of them (65%) were a
-- single YoLink cloud link reconnecting.
--
-- Logging now writes to the console and system_log and stops there. Three
-- explicit calls tell a person, and all of them resolve severity from the
-- matrix and gate channels through config.severity_routing:
--
--   fireOffline    a device went offline / came back      (existing)
--   fireCondition  a sensor says the world is wrong       (existing)
--   fireSubsystem  a subsystem transitioned               (this migration)
--   fireFault      the server hit something unrecoverable (this migration)
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- Policy rows for system.fault
-- ---------------------------------------------------------------------------
-- Every declared situation needs a row per importance or auditPolicy() fails at
-- boot. kind = 'health' — the SYSTEM is struggling, not the world — which caps
-- it at 2. A crashed server is serious and wants a human soon; it is not the
-- same class of event as a house filling with smoke, and the scale should keep
-- saying so.
--
-- Importance here is declared by the CALLER (a fault has no node row to inherit
-- one from), exactly as HealthMonitor declares one per subsystem. benign sits
-- at 0 so a caller can name a fault that is worth recording and not worth
-- interrupting anyone for.
INSERT OR IGNORE INTO severity_policy (situation_key, importance, level, kind) VALUES
    ('system.fault', 'benign',       0, 'health'),
    ('system.fault', 'non_critical', 1, 'health'),
    ('system.fault', 'critical',     2, 'health');

-- ---------------------------------------------------------------------------
-- Re-key the System Error alert to system.fault
-- ---------------------------------------------------------------------------
-- Re-keyed rather than replaced: this row carries whatever actions the owner
-- configured on it, and those still express the right intent (tell the admins).
-- Seeding a fresh row would orphan their edits and leave a dead system.error
-- row behind that nothing fires.
--
-- The name changes with the meaning. "System Error" described a log level;
-- "System Fault" describes what is actually being reported now — something the
-- server cannot retry its way out of.
UPDATE alert_
   SET system_key       = 'system.fault',
       name             = 'System Fault',
       description      = 'The server hit a failure it cannot recover from on its own.',
       message_template = 'System fault in {category}: {message}'
 WHERE system_key = 'system.error';

-- A system fault is an operator concern, not a house-wide one. The email action
-- already targets admins; the in-app notice was still going to every user with
-- a chime, which is how a stack trace ended up interrupting the whole household.
UPDATE alert_action
   SET target_users = 'role',
       target_role  = 'admin'
 WHERE action_type = 'app_notification'
   AND alert_id IN (SELECT alert_id FROM alert_ WHERE system_key = 'system.fault');

-- ---------------------------------------------------------------------------
-- Subsystem alerts for matter and yolink (Bucket 3)
-- ---------------------------------------------------------------------------
-- These two subsystems were registered in HealthMonitor as status-only, so the
-- debounced, importance-weighted path that should have announced their outages
-- was muted while the raw retry loops behind them alerted on every failed
-- attempt. Un-muting them needs the alert rows those transitions fire.
--
-- network and border_router already have theirs (seeded in 0002); this brings
-- the other two alerting subsystems up to the same shape, matching the naming
-- of the pair that exists ("... Unreachable" / "... Restored").
INSERT OR IGNORE INTO alert_
    (alert_id, system_key, name, description, priority, is_emergency, is_active, message_template)
VALUES
    ('Alert.5ub50001-0000-4000-8000-000000000001', 'matter.unreachable', 'Matter Server Unreachable',
     'The connection to matterjs-server is down. Matter devices cannot be controlled.', 'normal', 0, 1,
     'Matter server is unreachable. Matter devices are offline.'),
    ('Alert.5ub50002-0000-4000-8000-000000000002', 'matter.reachable',   'Matter Server Restored',
     NULL, 'normal', 0, 1,
     'Matter server is back online.'),
    ('Alert.5ub50003-0000-4000-8000-000000000003', 'yolink.unreachable', 'YoLink Cloud Unreachable',
     'The YoLink cloud link is down. YoLink devices cannot be controlled.', 'normal', 0, 1,
     'YoLink cloud is unreachable. YoLink devices are offline.'),
    ('Alert.5ub50004-0000-4000-8000-000000000004', 'yolink.reachable',   'YoLink Cloud Restored',
     NULL, 'normal', 0, 1,
     'YoLink cloud is back online.');

-- An alert with no action rows logs "has no active actions" and fires nothing,
-- so every one above gets the full set. Which of them actually fire is decided
-- per level at fire time from config.severity_routing — these rows say what is
-- POSSIBLE, the routing says what is chosen. Both subsystems are declared
-- non_critical, so subsystem.down resolves to level 2 today.
INSERT OR IGNORE INTO alert_action
    (action_id, alert_id, action_type, target_users, target_role, sound_type, volume, is_active)
VALUES
    ('Action.5ub50001-0000-4000-8000-000000000011', 'Alert.5ub50001-0000-4000-8000-000000000001', 'app_notification', 'all',  NULL,    'chime', 80, 1),
    ('Action.5ub50001-0000-4000-8000-000000000012', 'Alert.5ub50001-0000-4000-8000-000000000001', 'audio',            'all',  NULL,    'tts',   80, 1),
    ('Action.5ub50001-0000-4000-8000-000000000013', 'Alert.5ub50001-0000-4000-8000-000000000001', 'email',            'role', 'admin', NULL,  NULL, 1),

    ('Action.5ub50002-0000-4000-8000-000000000021', 'Alert.5ub50002-0000-4000-8000-000000000002', 'app_notification', 'all',  NULL,    'chime', 80, 1),
    ('Action.5ub50002-0000-4000-8000-000000000022', 'Alert.5ub50002-0000-4000-8000-000000000002', 'email',            'role', 'admin', NULL,  NULL, 1),

    ('Action.5ub50003-0000-4000-8000-000000000031', 'Alert.5ub50003-0000-4000-8000-000000000003', 'app_notification', 'all',  NULL,    'chime', 80, 1),
    ('Action.5ub50003-0000-4000-8000-000000000032', 'Alert.5ub50003-0000-4000-8000-000000000003', 'audio',            'all',  NULL,    'tts',   80, 1),
    ('Action.5ub50003-0000-4000-8000-000000000033', 'Alert.5ub50003-0000-4000-8000-000000000003', 'email',            'role', 'admin', NULL,  NULL, 1),

    ('Action.5ub50004-0000-4000-8000-000000000041', 'Alert.5ub50004-0000-4000-8000-000000000004', 'app_notification', 'all',  NULL,    'chime', 80, 1),
    ('Action.5ub50004-0000-4000-8000-000000000042', 'Alert.5ub50004-0000-4000-8000-000000000004', 'email',            'role', 'admin', NULL,  NULL, 1);
