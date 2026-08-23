-- ============================================================================
-- 2055 — an event fires a watch by what it carries            (schema v2.55)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- 2054 gave cluster events a way into event_log. This gives them a way into a
-- WATCH. The two are separate questions and stay separately answered: an event
-- may be worth firing on without being worth auditing, and Watch evaluation is
-- therefore reached BEFORE cluster_event_dict.log_changes is consulted.

-- ★ WHY A WATCH SOURCE CANNOT SAY THIS ON ITS OWN ROW.
-- A watch_source row is one condition: one target, one operator, one value.
-- That is enough for an attribute, which holds exactly one value at a time. An
-- event carries SEVERAL fields at once, and the thing being matched is a
-- combination of them. The driving case needs both halves of one LockOperation:
--     LockOperationType == Unlock   AND   OperationSource IN (Keypad, Biometric, Remote)
-- An AND of an OR. `watch.source_logic` is a single per-watch flag and cannot
-- express that; worse, it already answers a different question (how separate
-- SOURCES combine), and an event source would have made it mean two things.
--
-- ★ THE GROUPING IS THE LOGIC — the same shape watch_mod already uses.
-- Rows sharing a field_id are an OR-set; different field_ids are ANDed. A user
-- who understands "three mode rows means any of these three modes" already
-- understands "three OperationSource rows means any of these three ways in".
-- Nothing new to learn, and one implementation of the idea, not two.

CREATE TABLE watch_source_field (
    source_cid          text    NOT NULL,
    field_id            integer NOT NULL,
    comparison_operator text    NOT NULL DEFAULT 'eq',
    internal_value      text    NOT NULL,
    threshold_value     text,
    created_at          text,
    CONSTRAINT watch_source_field_pkey PRIMARY KEY (source_cid, field_id, internal_value)
);

-- ★ NO `enabled` COLUMN, DELIBERATELY. Every other watch record has one, so its
-- absence is a decision, not an oversight: a field condition is part of what the
-- source MEANS, not a record a user toggles. Disabling the row that reads
-- `OperationSource != Manual` would not narrow the watch, it would widen it —
-- silently turning the thumbturn back into a way to disarm the house. A
-- condition you can switch off is a condition that stops being a guarantee.
-- (It also keeps the table out of the Disableable registry, which has to give
-- every toggleable row a level word and a place in the UI. It has neither.)

-- ★ field_id, NOT the field's NAME. The same reason watch_source targets an
-- attribute_id: the catalog is keyed by id, ids survive a spelling change, and
-- names in this catalog demonstrably need one (`FrontEsceutcheonRemoved`).

-- ★ HOW AN EVENT SOURCE IS ADDRESSED — no new cid depth.
-- watch_source.target_type = 'event' and target_cid = '<cluster_cid>:<event_id>',
-- reusing the colon suffix a GROUP source already uses ("<group_cid>:<attr_id>",
-- see splitAttrSuffix). It must not become a sixth cid segment: parseId() reads
-- parts[5] as attribute_id AND event_id both, so 'Matter....257.2' is equally
-- DoorLock's ActuatorEnabled attribute and its LockOperation event. The colon
-- cannot collide with a dotted attribute cid, and baseCid() already strips it,
-- so the CidReferences sweep resolves such a target to its endpoint unchanged.
