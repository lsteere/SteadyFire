-- ============================================================================
-- 3031 — a device type chooses whether its headline is printed under its
-- picture   (schema v3.31)
-- 'auto' is the rule cards have always followed: a measurement is captioned
-- unless the type's image rules pick its picture. 'always' captions even then —
-- for a scale the picture can only suggest, like an air-quality rating's six
-- steps — and 'never' leaves the picture alone. Every type starts at 'auto', so
-- nothing changes until someone picks otherwise in the Device Catalog.
-- The rule itself is shared/ImageStates.js showsHeadlineCaption.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

ALTER TABLE endpoint_type_dict ADD COLUMN headline_caption text NOT NULL DEFAULT 'auto';
