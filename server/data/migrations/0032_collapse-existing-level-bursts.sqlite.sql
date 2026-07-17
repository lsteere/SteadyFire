-- ============================================================================
-- 0032 — collapse existing transition-burst noise in event_log  (SQLite)
-- ============================================================================
-- One-time cleanup companion to 0031: past dimmer ramps already left hundreds of
-- superseded CurrentLevel rows in event_log. Going forward EventLog coalesces
-- them at write time; this reclaims what was written BEFORE that existed, and
-- leaves each burst as a single row that reads as a RANGE (start → settled),
-- matching the live coalescer's output.
--
-- A "burst" is a maximal run of a target's attribute_change rows where each row
-- follows the previous within the settle window (2.0s). Two steps:
--   1. UPDATE the burst-ender's old_value to the burst's FIRST old_value, so the
--      surviving row spans the whole ramp (50 → 100), not the last step
--      (99 → 100).
--   2. DELETE every non-ender (a row whose next same-target change is within the
--      window), collapsing each burst to its settled value. Isolated changes
--      have no such successor and survive untouched.
--
-- Scope comes from 0031's flag: a row is eligible only when its target_cid ends
-- in the ".<cluster_id>.<attribute_id>" of a coalescing attribute — no
-- hardcoded ids here.
--
-- SQLite-only: julianday() gives the sub-second gap and window functions do the
-- burst grouping. A PostgreSQL variant can be added when that dialect is
-- exercised; the DB in service is SQLite.
-- ============================================================================

-- Step 1 — stamp each burst-ender's old_value with the burst's starting value.
WITH eligible AS (
    SELECT event_id, target_cid, timestamp, old_value, new_value
    FROM event_log
    WHERE event_type = 'attribute_change'
      AND EXISTS (
          SELECT 1 FROM attribute_dict d
          WHERE d.coalesce_transitions = 1
            AND event_log.target_cid LIKE '%.' || d.cluster_id || '.' || d.attribute_id
      )
),
seq AS (
    SELECT event_id, target_cid, timestamp, old_value,
        CASE WHEN (julianday(timestamp) - julianday(
            LAG(timestamp) OVER (PARTITION BY target_cid ORDER BY timestamp, event_id)
        )) * 86400.0 < 2.0 THEN 0 ELSE 1 END AS is_start
    FROM eligible
),
grp AS (
    SELECT event_id, target_cid, timestamp, old_value,
        SUM(is_start) OVER (PARTITION BY target_cid ORDER BY timestamp, event_id
                            ROWS UNBOUNDED PRECEDING) AS burst_id
    FROM seq
),
bounds AS (
    SELECT event_id,
        FIRST_VALUE(old_value) OVER (PARTITION BY target_cid, burst_id
            ORDER BY timestamp, event_id
            ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING) AS start_old,
        ROW_NUMBER() OVER (PARTITION BY target_cid, burst_id
            ORDER BY timestamp DESC, event_id DESC) AS rn_from_end,
        COUNT(*)    OVER (PARTITION BY target_cid, burst_id) AS burst_size
    FROM grp
)
UPDATE event_log
SET old_value = (SELECT start_old FROM bounds WHERE bounds.event_id = event_log.event_id)
WHERE event_id IN (SELECT event_id FROM bounds WHERE rn_from_end = 1 AND burst_size > 1);

-- Step 2 — delete the superseded (non-ender) rows of every burst.
DELETE FROM event_log
WHERE event_id IN (
    SELECT event_id FROM (
        SELECT
            event_id,
            (julianday(
                LEAD(timestamp) OVER (PARTITION BY target_cid ORDER BY timestamp, event_id)
            ) - julianday(timestamp)) * 86400.0 AS gap_s
        FROM event_log
        WHERE event_type = 'attribute_change'
          AND EXISTS (
              SELECT 1 FROM attribute_dict d
              WHERE d.coalesce_transitions = 1
                AND event_log.target_cid LIKE '%.' || d.cluster_id || '.' || d.attribute_id
          )
    )
    WHERE gap_s IS NOT NULL AND gap_s < 2.0
);
