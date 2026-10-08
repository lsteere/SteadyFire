-- ============================================================================
-- 3042 — a kit member has no label of its own   (schema v3.42)
-- design/Ranges_Design.md §5.5
--
-- Reverses 3040's kit_member.label (user decision 2026-10-08). A label was a
-- second name for a service that already has one, and the service's own name
-- is renamed on its device page and shown through the kit everywhere. The one
-- case it served — two members carrying the same reading — is answered without
-- a setting: those readings are named by their member's service name.
-- No live kit had a label set.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

ALTER TABLE kit_member DROP COLUMN label;
