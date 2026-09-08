-- ============================================================================
-- 2090 — a button press is a thing that happened          (schema v2.90)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- The YoLink SmartRemoter — a four-key fob, press and long-press on each key.
-- With server/data/yolink/types/SmartRemoter.json and the event path in
-- YoLink.js, this is the whole of the support.
--
-- ★★ A PRESS IS AN EVENT, NOT AN ATTRIBUTE, and that is the entire design. A
-- button has no value to read back, and two presses of one key are byte-
-- identical — which is exactly what the attribute path's change-detection
-- exists to suppress (YoLink resends full state on every report, so the
-- adapter diffs). The note left when this device was first scoped said the fob
-- would need a "_LAST_VALUES dedup bypass"; it needs no such thing. Cluster
-- events (migrations 2054/2055) arrived afterwards and are the right
-- substrate: the adapter names the event and its fields from the catalog, and
-- Watch matches on the PAYLOAD FIELDS the same way a lock's unlock method is
-- matched.
--
-- ★★ ONE ENDPOINT, THE KEY IS THE POSITION. Matter models a multi-button
-- remote as one endpoint per button. That cannot be expressed here:
-- `SmartRemoter` is the type string of every model YoLink sells and keyMask
-- covers eight keys, so a static definition would have to declare all eight
-- and mint four phantom services on a four-key fob — and battery and signal
-- would have to pick a button to live on. One Switch cluster whose NewPosition
-- names the key says the same thing for any key count.

-- The Switch cluster, protocol-scoped as every YoLink cluster is. Same id and
-- name as Matter's (locked decision: reuse Matter's canonical ids), with a
-- description of what it is HERE — YoLink has no feature flags to distinguish
-- a latching switch from a momentary one.
INSERT INTO cluster_dict
    (protocol, cluster_id, revision, name, description, define, domain,
     is_deprecated, is_utility, is_common)
VALUES
    ('YoLink', 59, 1, 'Switch',
     'A remote control''s keypad. Each key press arrives as an event naming the '
     || 'key that was pressed and whether it was held; there is no state to read '
     || 'back between presses.',
     'SWITCH_CLUSTER', 'General', 0, 0, 0);

-- The two press events. Matter''s own ids and names (InitialPress 1, LongPress
-- 2) rather than YoLink's "Press"/"LongPress" tokens, so a Matter fob and a
-- YoLink fob read identically in the watch picker; the definition file maps the
-- native token to the id.
--
-- ShortRelease (3) is arguably the truer mapping for a completed click, but a
-- device that only ever reports releases and never presses reads worse than one
-- that reports the press and stays quiet about the release. Both events did
-- genuinely happen; we simply do not send the ones we are never told about.
--
-- log_changes 1 — a press belongs in the event log. It is the only record that
-- a fob did anything, it is what gives the service a "last changed", and unlike
-- an attribute report there is no value written elsewhere that would say it.
INSERT INTO cluster_event_dict
    (protocol, cluster_id, event_id, name, priority, is_optional, is_provisional,
     description, log_changes)
VALUES
    ('YoLink', 59, 1, 'InitialPress', 'info', 0, 0,
     'A key on the remote was pressed.', 1),
    ('YoLink', 59, 2, 'LongPress', 'info', 0, 0,
     'A key on the remote was pressed and held.', 1);

-- WHICH key, as the event's one payload field. Matter names this field
-- NewPosition and types it int8u; here it is typed by a vocabulary instead,
-- because _buildWatchEvents offers a condition ONLY on a field whose type
-- resolves to enum values — a bare number has no control to pick it with. That
-- vocabulary is what lets a watch say "Button 3, held".
INSERT INTO cluster_event_field_dict
    (protocol, cluster_id, event_id, field_id, name, type,
     min_value, max_value, is_optional, is_nullable, notes)
VALUES
    ('YoLink', 59, 1, 0, 'NewPosition', 'SwitchPositionEnum',
     '1', '4', 0, 0, 'Which key was pressed.'),
    ('YoLink', 59, 2, 0, 'NewPosition', 'SwitchPositionEnum',
     '1', '4', 0, 0, 'Which key was held.');

-- Four keys, because the fob has four. keyMask carries eight, and an eight-key
-- model would extend this vocabulary and the definition's key_count together —
-- seeding eight now would put four conditions in the picker that no device in
-- the house can ever satisfy.
INSERT INTO cluster_type_def_dict
    (protocol, cluster_id, type, type_kind, base_type)
VALUES
    ('YoLink', 59, 'SwitchPositionEnum', 'enum', 'int8u');

INSERT INTO cluster_type_value_dict
    (protocol, cluster_id, type, item_id, name, bit_position, item_type,
     is_optional, is_nullable, notes)
VALUES
    ('YoLink', 59, 'SwitchPositionEnum', 1, 'Button1', NULL, NULL, 0, 0, NULL),
    ('YoLink', 59, 'SwitchPositionEnum', 2, 'Button2', NULL, NULL, 0, 0, NULL),
    ('YoLink', 59, 'SwitchPositionEnum', 3, 'Button3', NULL, NULL, 0, 0, NULL),
    ('YoLink', 59, 'SwitchPositionEnum', 4, 'Button4', NULL, NULL, 0, 0, NULL);

-- The service type. GenericSwitch/15 is Matter's own id for exactly this thing.
--
-- ★ THE HEADLINE IS THE BATTERY, and it has to be something. A fob holds no
-- state between presses, so its Switch cluster carries no attribute at all and
-- the card would otherwise fall through to the first non-utility reading it
-- finds — BatPercentRemaining, printed as a bare "100" under the picture.
-- Pointing the headline at BatReplacementNeeded instead gives the one fact
-- about a fob that is continuously true and worth knowing, in words
-- ("Battery OK" / "Battery Low") rather than a naked number.
--
-- icon_always_hot 1 — the artwork must not follow that value, or a healthy fob
-- would draw cold and a dying one hot, which is backwards. Online/offline is
-- the only axis a fob's picture should answer to.
--
-- service_image GarageRemote — a keyfob, and a complete image pair that until
-- now no device could reach (see the ★ in Icons.serviceImageKey: four pairs are
-- orphaned because artwork was never spelled like a type name).
INSERT INTO endpoint_type_dict
    (protocol, endpoint_type_id, name, class, scope, superset,
     primary_cluster_id, service_image, icon_always_hot,
     primary_attribute_id, identity_attribute_id)
VALUES
    ('YoLink', 15, 'GenericSwitch', 'Simple', 'Endpoint', NULL,
     47, 'GarageRemote', 1,
     15, 15);

-- Switch is required — it is what the presses happen on, and the adapter
-- indexes it from the declared EVENT topology even though it holds no
-- attribute. Battery and signal are opportunistic, as on every other YoLink
-- type: signal rides MQTT reports only.
INSERT INTO endpoint_type_cluster_dict
    (protocol, endpoint_type_id, cluster_id, is_required, is_server)
VALUES
    ('YoLink', 15, 59, 1, 1),
    ('YoLink', 15, 47, 0, 1),
    ('YoLink', 15, 54, 0, 1);
