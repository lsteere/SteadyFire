-- ============================================================================
-- 2044 — a command can be refused                          (schema v2.44)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- Until now nothing in this system could say "don't do that YET". Every
-- condition belongs to the Watch — the thing that FIRES — and a routine can
-- only do, never ask: _executeAction dispatches command, write_attribute,
-- delay, run_routine, set_mode, clear_mode, all imperatives. So a rule like
-- "never lock a door that is not closed" had nowhere to live except restated on
-- every watch that can reach the lock, which is the duplicate-logic trap in its
-- purest form: the copy you forget is the one that snaps the bolt.
--
-- ⚠ AND NO AMOUNT OF WATCH-SIDE CARE COVERS A MANUAL TAP. That is the case that
-- decided where this goes. A watch guards the paths that go through a watch; a
-- card tap, a PWA button and an MCP command do not. The one place all of them
-- meet is DeviceService.processClusterCommand, whose own comment already made
-- the argument: "every path that reaches a device passes through this method".
-- So the guard is a fourth gate there, beside suppressed_disabled and
-- suppressed_override, and unlike the override guard it does NOT exempt manual
-- input — that exemption is the entire thing this rules out.

-- ── The rule ────────────────────────────────────────────────────────────────
-- ⚠ NOTHING HERE KNOWS WHAT A LOCK IS, and that is deliberate. A door was the
-- example that motivated it, not the shape. Both sides are plain cids: the
-- GUARDED side is (cluster_cid, command_name), the CONDITION side is any
-- target_cid in the house. Unrelated node, protocol and room are all fine, and
-- because the operators include ranges the condition is not limited to binary
-- sensors — a valve interlocked on a leak sensor reading Dry, a charger on a
-- panel draw below 40, an attic fan on outdoor being cooler than indoor.
--
-- ⚠ ROWS ARE AND-ed: every enabled row for one (cluster_cid, command_name) must
-- pass. There is no OR and no operator column to spell one. If OR is ever
-- needed it arrives the way watch_mod's did — a grouping column, where the
-- grouping IS the operator — rather than a second boolean shape in this table.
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
    created_at          text,

    CONSTRAINT service_interlock_pkey PRIMARY KEY (interlock_cid),
    CONSTRAINT service_interlock_comparison_operator_check
        CHECK ((comparison_operator IN
            ('eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'between', 'outside')))
);

-- The guard runs on every command to every device, so the lookup that answers
-- "is anything guarding this?" is on the hot path and must not scan.
CREATE INDEX service_interlock_cluster_idx
    ON service_interlock (cluster_cid, command_name);

-- ── What this table deliberately does NOT have ──────────────────────────────
--
-- ★★ NO is_dangling / dangling_cid. This is the decision most likely to look
-- like an omission, so it is on record here.
--
-- Every other user-authored rule in the schema carries a dangling flag, set by
-- the CidReferences sweep when the cid it points at is deleted, and read by the
-- engine as "skip this". An interlock cannot use that pattern, because for a
-- SAFETY guard "skip it" is the one outcome that must never follow from losing
-- track of the sensor. A rule whose contact sensor was deleted has to keep
-- refusing.
--
-- The first draft therefore stored a flag meaning "still loaded, always refuse"
-- — the exact INVERSE of what is_dangling means in routine/Watch.js, which
-- loads only is_dangling = 0. Anyone copying that loader would have silently
-- freed every lock whose sensor had been removed, and the only defence would
-- have been a comment.
--
-- The column is gone instead, because it turned out to have nothing to do. The
-- guard is phrased as "permit only when the condition MATCHES", and
-- matchesCondition answers false for a null value — so a sensor that is
-- offline, disabled, never-reported, or DELETED all collapse to one path and
-- one refusal, with no flag, no sweep and no second concept. A deleted sensor
-- is just a permanent case of "can't read it".
--
-- What is given up, knowingly: nothing proactively warns that a rule points at
-- a device that no longer exists. It surfaces when the command is refused, and
-- on the interlock card, which derives "target missing" at render time rather
-- than trusting a stored flag. Refusing is the safe outcome, so discovering it
-- late is a nuisance and never a hazard. Its CID_REFERENCES entry is therefore
-- `keep` — and unusually for a `keep`, its "handled elsewhere" note is one the
-- test suite actually verifies rather than merely asserts.
--
-- ★ NO on_unknown COLUMN (fail-open, per rule). Fail-closed is the only
-- behaviour today. Worth knowing that it does not generalise cleanly — a
-- charger interlocked on a panel meter would rather charge than brick itself
-- when the meter drops off — but adding the column later is purely additive and
-- its default preserves exactly what this migration ships, so it costs nothing
-- to wait for a rule that actually wants it.
--
-- ★ NO mode / time conditions. target_type is the seam if they ever come, but
-- gating a command on the clock is a lockout rather than a safety interlock,
-- and gating it on mode at this layer would rebuild the watch-modifier system
-- in a second place.
