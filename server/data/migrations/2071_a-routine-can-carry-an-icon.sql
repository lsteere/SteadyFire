-- ============================================================================
-- 2071 — a routine can carry an icon                       (schema v2.71)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- A favourited routine is now rendered on the Home page as a tile — the same
-- tile a mode gets — and a tile is an icon over a name. `mode` has carried an
-- `icon` column since the baseline for exactly this; the routine tile needs the
-- same field, holding the same thing: a bare name from the curated user icon
-- set (client/images/icons/user/*.svg), resolved to a URL at render time.
--
-- NULL means "no icon chosen", not "broken": the tile falls back to the generic
-- run glyph. It is deliberately NOT defaulted to a name-match the way a mode's
-- is (getIconUrl(mode.icon || mode.name)). Mode names are one word — "Away"
-- matches away.svg — while routine names are sentences ("Porch on at dusk"),
-- so a name-match would miss almost always and surprise when it hit.

ALTER TABLE routine ADD COLUMN icon text;
