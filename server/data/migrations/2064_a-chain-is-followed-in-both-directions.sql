-- ============================================================================
-- 2064 — a chain is followed in both directions          (schema v2.64)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- An index on event_log.parent_event_id.
--
-- The causal chain has always been read UPWARD — resolveCauseChains() looks up
-- ancestors by `event_id IN (…)`, which the primary key already serves. Reading
-- it DOWNWARD asks the opposite question, "which rows name THIS one as their
-- parent", and nothing indexed that: measured on the live log, the plan for
-- `WHERE parent_event_id = ?` is `SCAN event_log` over 12,372 rows, once per
-- level of the walk.
--
-- ★ PARTIAL, because the answer for most rows is "nothing". A device reporting
-- its own state has no parent, and those rows are the bulk of the table — well
-- over half of it. Indexing only the rows that ARE part of a chain keeps the
-- index proportional to the thing being searched rather than to the log.
--
-- ⚠ The predicate is what makes it usable: a query for a parent id can never
-- match a NULL, so the planner is free to use a NOT NULL index for it. Both
-- SQLite and PostgreSQL support partial indexes, so this needs no dialect split.

CREATE INDEX IF NOT EXISTS idx_event_log_parent
    ON event_log (parent_event_id)
    WHERE parent_event_id IS NOT NULL;
