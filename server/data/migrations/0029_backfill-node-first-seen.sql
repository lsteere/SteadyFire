-- ============================================================================
-- 0029 — backfill node.date_commissioned as "first known to the system"
-- ============================================================================
-- date_commissioned now doubles as "first known to the system": the Matter
-- commission flow supplies the precise moment, and Node.syncToDatabase() stamps
-- first-insert time for protocols whose nodes simply appear (YoLink, and future
-- ones). That fallback only fires for nodes inserted from here on, so every
-- YoLink node already in the table has date_commissioned = NULL. The UI wants a
-- first-seen date to show beside a service whose primary attribute has no
-- recorded change yet ("Added <date>"), so backfill the existing gap.
--
-- Best available proxy, in descending accuracy (COALESCE picks the first
-- non-null): the node's earliest audited change, then its earliest telemetry
-- reading, then the fabric's creation date (when the protocol was first
-- connected), then now as a last resort. Each subquery is single-level
-- correlated and uses only generic SQL (|| concat, LIKE, CURRENT_TIMESTAMP), so
-- it runs unchanged on SQLite and PostgreSQL. '.' and the hex node ids carry no
-- LIKE wildcards, so the prefix match is exact.
-- ============================================================================

UPDATE node
SET date_commissioned = COALESCE(
    (SELECT MIN(timestamp)   FROM event_log WHERE target_cid LIKE node.node_cid || '.%'),
    (SELECT MIN(recorded_at) FROM telemetry WHERE target_cid LIKE node.node_cid || '.%'),
    (SELECT created_at FROM fabric
       WHERE fabric.protocol = node.protocol AND fabric.fabric_id = node.fabric_id),
    CURRENT_TIMESTAMP
)
WHERE date_commissioned IS NULL;
