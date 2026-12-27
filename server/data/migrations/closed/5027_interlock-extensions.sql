-- ============================================================================
-- 5027 — Safety interlock extensions                              (schema v5.27)
-- Hand-written schema + data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- Spec: design/Interlock_Extensions_Design.md.
--
-- 1. A rule can guard only SOME values (§B). Three columns on the guarded
--    side, the same three-column condition the target side uses. A NULL
--    guard_operator guards EVERY value, which is what every existing rule did,
--    so nothing that is here today changes. Without them a rule on a
--    thermostat's mode refused Off as well as Heat.
--
-- 2. A Door + Lock kit has a built-in interlock (§A): LockDoor on the lock
--    needs the door's contact to read Closed. The kit TYPE declares it, here;
--    no service_interlock row is written. Interlocks._kitRules builds the rule
--    from the kit's members when it is asked, so it lives and dies with the
--    kit and cannot be deleted, switched off or left pointing at a contact
--    that is no longer this door's. It names roles, never clusters or cids.
--
-- 3. Every hand-made rule the built-in one now covers is deleted — an EXACT
--    match only, joined through the declaration rather than spelled with
--    cluster numbers. Anything that differs in any part is kept. A matching
--    row that was switched off goes too: that door becomes guarded, which is
--    what "never lock an open door" asks.
--
-- §C (a rule may read the guarded device's other readings) and §D (a group
-- target, every member) need no schema: target_type was already a column.

ALTER TABLE service_interlock ADD COLUMN guard_operator text
    CHECK (guard_operator IS NULL OR guard_operator IN
        ('eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'between', 'outside'));
ALTER TABLE service_interlock ADD COLUMN guard_value     text;
ALTER TABLE service_interlock ADD COLUMN guard_threshold text;

CREATE TABLE kit_type_interlock_dict (
    endpoint_type_id    integer NOT NULL,
    -- Report order only: rules are AND-ed, so this decides which refusal is
    -- named when more than one would block, never whether a command is.
    sort                integer NOT NULL,
    -- The role whose cluster (kit_type_role_cluster_dict) is guarded.
    -- Always a COMMAND: guarding an attribute write would need its id, and no
    -- kit type does yet. Add the column the day one needs it.
    guard_role          text    NOT NULL,
    command_name        text    NOT NULL,
    -- The role whose reading must hold, and the attribute on its cluster.
    target_role         text    NOT NULL,
    target_attribute_id integer NOT NULL,
    comparison_operator text    NOT NULL DEFAULT 'eq',
    internal_value      text,
    CONSTRAINT kit_type_interlock_dict_pkey PRIMARY KEY (endpoint_type_id, sort),
    CONSTRAINT kit_type_interlock_dict_comparison_operator_check
        CHECK (comparison_operator IN
            ('eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'between', 'outside'))
);

-- Door + Lock (type 3): the lock does not lock while the door is open.
INSERT INTO kit_type_interlock_dict
    (endpoint_type_id, sort, guard_role, command_name,
     target_role, target_attribute_id, comparison_operator, internal_value)
VALUES (3, 1, 'lock', 'LockDoor', 'door', 0, 'eq', 'Closed');

DELETE FROM service_interlock
 WHERE interlock_cid IN (
   SELECT si.interlock_cid
     FROM service_interlock si
     CROSS JOIN kit k
     JOIN kit_type_interlock_dict d    ON d.endpoint_type_id = k.endpoint_type_id
     JOIN kit_type_role_cluster_dict g ON g.endpoint_type_id = d.endpoint_type_id
                                      AND g.role = d.guard_role
     JOIN kit_member lm                ON lm.kit_cid = k.kit_cid
                                      AND si.cluster_cid = lm.endpoint_cid || '.' || g.cluster_id
     JOIN kit_type_role_cluster_dict r ON r.endpoint_type_id = d.endpoint_type_id
                                      AND r.role = d.target_role
     JOIN kit_member dm                ON dm.kit_cid = k.kit_cid
                                      AND si.target_cid = dm.endpoint_cid || '.' || r.cluster_id
                                                          || '.' || d.target_attribute_id
    WHERE si.guard_kind          = 'command'
      AND si.command_name        = d.command_name
      AND si.target_type         = 'cluster'
      AND si.comparison_operator = d.comparison_operator
      AND si.internal_value      = d.internal_value
      AND si.guard_operator IS NULL);
