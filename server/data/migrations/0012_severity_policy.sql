-- ---------------------------------------------------------------------------
-- 0012 — severity_policy (the severity matrix)
-- ---------------------------------------------------------------------------
-- One numeric severity scale for the whole product, replacing the parallel
-- vocabularies that each surface invented for itself (card tints, offline
-- tiers, subsystem states, alert priority).
--
--     severity(0-3) = severity_policy[ situation ][ importance ]
--
--   situation  — DYNAMIC. What is true right now, derived by the system and
--                never authored by a user. One vocabulary across every entity
--                type: a device, a watch, a routine and a subsystem all report
--                situations from this same list.
--   importance — DECLARATIVE. How much this thing matters, authored once by
--                the user on the physical device (node.importance) and
--                INHERITED by everything that references it. A watch is as
--                important as the most important device it touches, so nobody
--                ever hand-tunes a watch, routine or group.
--   level      — 0 nominal / 1 notice / 2 serious / 3 emergency. Numeric so it
--                is comparable: a parent's level is MAX() of its children,
--                which is what makes device -> location -> home rollup work.
--                Never stored on an entity; always derived through this table.
--   kind       — 'health'    the system cannot do its job (offline, blind,
--                            misconfigured). Muted palette + glyph.
--                'condition' the world is wrong (leak, fire, intrusion). Owns
--                            the only red in the product.
--                Functionally dependent on situation_key and deliberately
--                repeated across its three importance rows: it keeps
--                severityOf() a single lookup returning both level and kind
--                with no join. The editor does not expose it.
--
-- Level 3 is reserved for 'condition' situations. Nothing being offline,
-- misconfigured or unreachable is ever an emergency — that ceiling is the
-- point of the scale, not an omission. Condition situations arrive with their
-- detection rules in a later migration; seeding them here without a detector
-- would be a row that can never fire.
-- ---------------------------------------------------------------------------

CREATE TABLE severity_policy (
    situation_key text    NOT NULL,
    importance    text    NOT NULL,
    level         integer NOT NULL,
    kind          text    NOT NULL,
    CONSTRAINT severity_policy_pkey       PRIMARY KEY (situation_key, importance),
    CONSTRAINT severity_policy_level_ck   CHECK (level BETWEEN 0 AND 3),
    CONSTRAINT severity_policy_imp_ck     CHECK (importance IN ('benign', 'non_critical', 'critical')),
    CONSTRAINT severity_policy_kind_ck    CHECK (kind IN ('health', 'condition'))
);

-- Plain INSERT rather than the Bucket-3 INSERT OR IGNORE: the table is created
-- in this same migration, so there are no pre-existing user edits to preserve
-- and the statement stays dialect-neutral.

-- node.offline — the device is unreachable.
-- Benign is 0 by design: a bulb on a wall switch going dark is not an issue,
-- which is what 'benign' has always meant on this axis.
INSERT INTO severity_policy VALUES ('node.offline', 'benign',       0, 'health');
INSERT INTO severity_policy VALUES ('node.offline', 'non_critical', 1, 'health');
INSERT INTO severity_policy VALUES ('node.offline', 'critical',     2, 'health');

-- target.unavailable — a watch or routine references something that is offline.
-- The system is BLIND here, not merely degraded: readings it would otherwise
-- report are absent, so a 0 elsewhere cannot be trusted to mean "fine".
-- Importance is inherited from the referenced device, so a watch guarding a
-- critical valve is loud even when the sensor node itself is non-critical.
INSERT INTO severity_policy VALUES ('target.unavailable', 'benign',       0, 'health');
INSERT INTO severity_policy VALUES ('target.unavailable', 'non_critical', 1, 'health');
INSERT INTO severity_policy VALUES ('target.unavailable', 'critical',     2, 'health');

-- record.not_configured — structurally does nothing: a watch with no sources or
-- no routine, a routine with no actions. Self-heals the moment content is added.
-- Never 0: a half-built record should stay visible somewhere, just quietly.
INSERT INTO severity_policy VALUES ('record.not_configured', 'benign',       1, 'health');
INSERT INTO severity_policy VALUES ('record.not_configured', 'non_critical', 1, 'health');
INSERT INTO severity_policy VALUES ('record.not_configured', 'critical',     2, 'health');

-- record.inert — enabled and structurally complete, yet every source, run or
-- action was individually switched off. Reads as live while being as dead as
-- the structural case. A record disabled as a WHOLE is excluded: that is
-- deliberate and already shown.
INSERT INTO severity_policy VALUES ('record.inert', 'benign',       1, 'health');
INSERT INTO severity_policy VALUES ('record.inert', 'non_critical', 1, 'health');
INSERT INTO severity_policy VALUES ('record.inert', 'critical',     2, 'health');

-- record.dangling — points at something that was DELETED. Unlike
-- target.unavailable this never self-heals; it needs a human edit, so it
-- outranks the offline case at equal importance.
INSERT INTO severity_policy VALUES ('record.dangling', 'benign',       1, 'health');
INSERT INTO severity_policy VALUES ('record.dangling', 'non_critical', 2, 'health');
INSERT INTO severity_policy VALUES ('record.dangling', 'critical',     2, 'health');

-- subsystem.* — infrastructure (network, database, matter, border_router, ...).
-- Importance comes from the HealthMonitor registry rather than a node row.
-- These rows are what put infrastructure INTO the home rollup: without them a
-- dead border router leaves every Thread device dark while the home badge
-- still reads nominal.
INSERT INTO severity_policy VALUES ('subsystem.degraded', 'benign',       0, 'health');
INSERT INTO severity_policy VALUES ('subsystem.degraded', 'non_critical', 1, 'health');
INSERT INTO severity_policy VALUES ('subsystem.degraded', 'critical',     1, 'health');

INSERT INTO severity_policy VALUES ('subsystem.down', 'benign',       1, 'health');
INSERT INTO severity_policy VALUES ('subsystem.down', 'non_critical', 2, 'health');
INSERT INTO severity_policy VALUES ('subsystem.down', 'critical',     2, 'health');

-- Not applicable rather than wrong (e.g. no YoLink account configured).
-- Level 0 across the board; the strip still shows it as an N/A pip.
INSERT INTO severity_policy VALUES ('subsystem.not_configured', 'benign',       0, 'health');
INSERT INTO severity_policy VALUES ('subsystem.not_configured', 'non_critical', 0, 'health');
INSERT INTO severity_policy VALUES ('subsystem.not_configured', 'critical',     0, 'health');
