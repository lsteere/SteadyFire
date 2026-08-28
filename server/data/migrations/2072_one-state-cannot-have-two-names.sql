-- ============================================================================
-- 2072 — one state cannot have two names                   (schema v2.72)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- cluster_adapter_dict is the adapter table: `inbound_value` is THE PROTOCOL'S
-- word for a state, `internal_value` is OURS. The protocol half is expected to
-- vary — that is the whole job. The internal half is not: it is the name the
-- resolver stores as new_value, the name a watch source holds, and the name the
-- editor offers. One concept, one name, whoever reported it.
--
-- Nothing enforced that. The primary key is
-- (protocol, cluster_id, attribute_id, inbound_value, endpoint_type_id), so
-- protocol sits on BOTH halves and each adapter was free to invent its own
-- internal vocabulary for an attribute another adapter had already named.
-- Three had drifted:
--
--     1030/0  Occupancy             Matter 'Occupied'      YoLink 'Motion'
--     128/7   SensorFault           Matter 'GeneralFault'  YoLink 'Sensor Fault'
--     47/15   BatReplacementNeeded  Matter 'On'            YoLink 'Battery Low'
--
-- ★ THE FAILURE IS SILENT AND IT LANDS ON GROUPS. Watch._checkCondition
-- compares strings. A group holding a Meross occupancy sensor and a YoLink
-- motion sensor offers ONE value list — built from members[0] — so a watch
-- authored on it says 'Occupied', and every YoLink member reports 'Motion' and
-- never matches. No error, no warning: half the group is simply deaf, and the
-- half that works is whichever protocol happened to sort first.
--
-- The sensor-specific wording wins in all three, which is YoLink's every time:
-- 'Occupied' is Matter's spec word for artwork this product already calls
-- MotionSensor for BOTH protocols (endpoint_type_dict.service_image);
-- 'GeneralFault'/'None' are spec identifiers, not something to show a person;
-- and "Battery is On" is not a sentence.
--
-- ⚠ hot_value had drifted with it. Matter's 'Battery Low' and 'GeneralFault'
-- were hot_value = 0, so on a Matter device a dead battery and a faulted sensor
-- lit nothing while the identical YoLink state went hot. Same rows, same fix.
--
-- Memory-only state (DeviceService's resolved new_value) is not touched here
-- and does not need to be: migrations run in initializeDatabase() before any
-- adapter connects, so the boot sync re-resolves every live value through the
-- rows below. event_log is deliberately left alone — it is a record of what was
-- reported and displayed at the time, not a set of live references.

-- ── The dictionary ──────────────────────────────────────────────────────────
-- Scoped to Matter, and to the exact attribute, in every statement. 'On'/'Off'
-- is the most common pair in this table (every cluster-6 boolean); an update
-- matching on the value alone would have renamed the entire fleet's switches.

UPDATE cluster_adapter_dict SET internal_value = 'Motion'
 WHERE protocol = 'Matter' AND cluster_id = 1030 AND attribute_id = 0
   AND inbound_value = '1';          -- both the generic row and type 263's override

UPDATE cluster_adapter_dict SET internal_value = 'Sensor Fault', hot_value = 1
 WHERE protocol = 'Matter' AND cluster_id = 128 AND attribute_id = 7
   AND inbound_value = '1';
UPDATE cluster_adapter_dict SET internal_value = 'Sensor OK'
 WHERE protocol = 'Matter' AND cluster_id = 128 AND attribute_id = 7
   AND inbound_value = '0';

UPDATE cluster_adapter_dict SET internal_value = 'Battery Low', hot_value = 1
 WHERE protocol = 'Matter' AND cluster_id = 47 AND attribute_id = 15
   AND inbound_value = 'true';
UPDATE cluster_adapter_dict SET internal_value = 'Battery OK'
 WHERE protocol = 'Matter' AND cluster_id = 47 AND attribute_id = 15
   AND inbound_value = 'false';

-- ── The rows that reference them ────────────────────────────────────────────
-- A migration that changes what a value MEANS rewrites the stored rows, not the
-- call sites. Two shapes hold a state name against a target:
--
--   cluster source — target_cid is the depth-6 attribute cid, so the attribute
--                    is the last two segments: '...<cluster_id>.<attribute_id>'
--   group source   — target_cid is '<group_cid>:<attribute_id>', which names the
--                    attribute but not the cluster; the cluster comes from the
--                    group's members, whose cluster_cid ends in '.<cluster_id>'
--
-- threshold_value carries the upper bound of between/outside and is never set on
-- a mapped attribute today, but it is the same vocabulary in the same row and is
-- rewritten under the same predicate rather than left as a second truth.

UPDATE watch_source
   SET internal_value  = CASE internal_value  WHEN 'Occupied' THEN 'Motion' ELSE internal_value  END,
       threshold_value = CASE threshold_value WHEN 'Occupied' THEN 'Motion' ELSE threshold_value END
 WHERE target_type = 'cluster' AND target_cid LIKE 'Matter.%.1030.0';

UPDATE watch_source
   SET internal_value  = CASE internal_value  WHEN 'GeneralFault' THEN 'Sensor Fault' WHEN 'None' THEN 'Sensor OK' ELSE internal_value  END,
       threshold_value = CASE threshold_value WHEN 'GeneralFault' THEN 'Sensor Fault' WHEN 'None' THEN 'Sensor OK' ELSE threshold_value END
 WHERE target_type = 'cluster' AND target_cid LIKE 'Matter.%.128.7';

UPDATE watch_source
   SET internal_value  = CASE internal_value  WHEN 'On' THEN 'Battery Low' WHEN 'Off' THEN 'Battery OK' ELSE internal_value  END,
       threshold_value = CASE threshold_value WHEN 'On' THEN 'Battery Low' WHEN 'Off' THEN 'Battery OK' ELSE threshold_value END
 WHERE target_type = 'cluster' AND target_cid LIKE 'Matter.%.47.15';

-- Group sources. A group is single-cluster by construction, so one member
-- ending in '.<cluster_id>' identifies the whole group's cluster.
UPDATE watch_source
   SET internal_value  = CASE internal_value  WHEN 'Occupied' THEN 'Motion' ELSE internal_value  END,
       threshold_value = CASE threshold_value WHEN 'Occupied' THEN 'Motion' ELSE threshold_value END
 WHERE target_type = 'group' AND target_cid LIKE '%:0'
   AND substr(target_cid, 1, length(target_cid) - 2) IN
       (SELECT cluster_group_cid FROM cluster_group_member WHERE cluster_cid LIKE '%.1030');

UPDATE watch_source
   SET internal_value  = CASE internal_value  WHEN 'GeneralFault' THEN 'Sensor Fault' WHEN 'None' THEN 'Sensor OK' ELSE internal_value  END,
       threshold_value = CASE threshold_value WHEN 'GeneralFault' THEN 'Sensor Fault' WHEN 'None' THEN 'Sensor OK' ELSE threshold_value END
 WHERE target_type = 'group' AND target_cid LIKE '%:7'
   AND substr(target_cid, 1, length(target_cid) - 2) IN
       (SELECT cluster_group_cid FROM cluster_group_member WHERE cluster_cid LIKE '%.128');

UPDATE watch_source
   SET internal_value  = CASE internal_value  WHEN 'On' THEN 'Battery Low' WHEN 'Off' THEN 'Battery OK' ELSE internal_value  END,
       threshold_value = CASE threshold_value WHEN 'On' THEN 'Battery Low' WHEN 'Off' THEN 'Battery OK' ELSE threshold_value END
 WHERE target_type = 'group' AND target_cid LIKE '%:15'
   AND substr(target_cid, 1, length(target_cid) - 3) IN
       (SELECT cluster_group_cid FROM cluster_group_member WHERE cluster_cid LIKE '%.47');

-- service_interlock states its condition in the same four columns and is
-- evaluated by the same matchesCondition(), so it is rewritten the same way.
UPDATE service_interlock
   SET internal_value  = CASE internal_value  WHEN 'Occupied' THEN 'Motion' ELSE internal_value  END,
       threshold_value = CASE threshold_value WHEN 'Occupied' THEN 'Motion' ELSE threshold_value END
 WHERE target_type = 'cluster' AND target_cid LIKE 'Matter.%.1030.0';

UPDATE service_interlock
   SET internal_value  = CASE internal_value  WHEN 'GeneralFault' THEN 'Sensor Fault' WHEN 'None' THEN 'Sensor OK' ELSE internal_value  END,
       threshold_value = CASE threshold_value WHEN 'GeneralFault' THEN 'Sensor Fault' WHEN 'None' THEN 'Sensor OK' ELSE threshold_value END
 WHERE target_type = 'cluster' AND target_cid LIKE 'Matter.%.128.7';

UPDATE service_interlock
   SET internal_value  = CASE internal_value  WHEN 'On' THEN 'Battery Low' WHEN 'Off' THEN 'Battery OK' ELSE internal_value  END,
       threshold_value = CASE threshold_value WHEN 'On' THEN 'Battery Low' WHEN 'Off' THEN 'Battery OK' ELSE threshold_value END
 WHERE target_type = 'cluster' AND target_cid LIKE 'Matter.%.47.15';
