-- ============================================================================
-- 2017 — YoLink's FeatureMap is a declared attribute      (schema v2.17)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- Migration 2013 taught the YoLink adapter to synthesize a FeatureMap
-- (attribute 65532) so cluster 6 could gate a switch's commands apart from an
-- annunciator's. The attribute was emitted and never DECLARED, so every sync
-- logged, once per cluster-6 endpoint:
--
--   MISSING_DATA  ValueResolver.resolve
--                 attribute_dict: protocol=YoLink cluster_id=6 attribute_id=65532
--
-- Six lines per boot, and the feature gating worked anyway — which is the part
-- worth writing down. A resolver miss falls back to storing the RAW value, and
-- the raw value is exactly what Cluster.getFeatureMap() reads. Matter's
-- FeatureMap reaches that same fallback deliberately, by declaring
-- value_category 'ignore'; YoLink's reached it by luck. The two protocols were
-- doing the same thing for different reasons, one of which nobody chose.
--
-- ★ THE REAL COST WAS THE NOISE. MISSING_DATA is the one signal that says a
-- mapping is absent, and six false ones per boot are how a true one gets missed.
--
-- cluster_id = 0 is the universal-attribute SENTINEL: one row fanned out at load
-- time to every cluster the protocol has (see Dictionaries.loadDictionary).
-- That fan-out was hardcoded to Matter and is now per-protocol, which is what
-- makes this single row enough.
--
-- Every column matches Matter's own FeatureMap row, deliberately. This is the
-- same attribute meaning the same thing; a YoLink copy that differed in
-- suppress_watch or display_in_ui would be a second answer to a question that
-- has one. 'ignore' keeps the raw integer stored and unresolved, which is what
-- getFeatureMap needs — and it is now the DECLARED path rather than a fallback.

INSERT INTO attribute_dict
    (protocol, cluster_id, attribute_id, name, type, value_category,
     is_writable, is_optional, is_nullable, suppress_watch, log_changes,
     suppress_routine, user_interactive, is_telemetry, display_in_ui,
     coalesce_transitions)
VALUES
    ('YoLink', 0, 65532, 'FeatureMap', 'bitmap32', 'ignore',
     0, 0, 0, 1, 1, 0, 0, 0, 0, 0);
