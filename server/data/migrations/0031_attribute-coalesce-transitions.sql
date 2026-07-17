-- ============================================================================
-- 0031 — attribute_dict.coalesce_transitions
-- ============================================================================
-- A dimmer slide (physical or curve-driven) walks CurrentLevel one step at a
-- time — a change every ~200ms–1.4s — and each intermediate step was written to
-- event_log as its own discrete audit row. One gesture produced hundreds of
-- rows; only the value it SETTLED on carries audit meaning.
--
-- This flag marks an attribute whose changes arrive as transition bursts. The
-- audit writer (EventLog) collapses such a burst to a single settled row —
-- old_value = pre-burst value, new_value = final value — written after the
-- value stops moving. A mid-burst value that trips a Watch is still anchored
-- separately (an action-causing change must stay auditable).
--
-- Data-driven per the "no hardcoded values" rule: which attributes coalesce is
-- a dict property, flippable per-attribute in the catalog editor. Seeded on
-- CurrentLevel (cluster 8, attr 0) for every protocol; color ramp attributes
-- (ColorTemperature/Hue/Saturation) can be enabled the same way later.
--
-- ADD COLUMN ... INTEGER NOT NULL DEFAULT 0 is valid on both SQLite (>= 3.35)
-- and PostgreSQL. Default 0 = OFF preserves current behaviour for every other
-- attribute.
-- ============================================================================

ALTER TABLE attribute_dict ADD COLUMN coalesce_transitions INTEGER NOT NULL DEFAULT 0;

UPDATE attribute_dict SET coalesce_transitions = 1 WHERE cluster_id = 8 AND attribute_id = 0;
