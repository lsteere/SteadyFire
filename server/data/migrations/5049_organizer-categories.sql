-- ============================================================================
-- 5049 — Categories that colour the Calendar                   (schema v5.49)
-- Hand-written schema + data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- A reminder can be in a category ("Medical", "Bills"), whose colour fills its
-- bar on the Calendar and whose name is on its row (user, 2026-12-22). ONE list
-- for the whole server, so a shared reminder looks the same to everyone; its
-- names are therefore everyone's to see.
--
-- name    NULL on the three rows with a `kind`, which the app names itself
-- color   one of shared/Categories.js CATEGORY_COLORS, by name
-- kind    'holiday' | 'special' | 'todo': the colour every date of that kind
--         wears. Always there; only the colour can be changed. NULL = a
--         category someone made.

CREATE TABLE organizer_category (
    category_cid text NOT NULL,
    name         text,
    color        text NOT NULL,
    kind         text,
    CONSTRAINT organizer_category_pkey PRIMARY KEY (category_cid)
);

INSERT INTO organizer_category (category_cid, name, color, kind) VALUES ('Cat.5a6c1f0e-3c1b-4c55-9d5e-0b7f1a2c4901', NULL, 'teal',   'holiday') ON CONFLICT DO NOTHING;
INSERT INTO organizer_category (category_cid, name, color, kind) VALUES ('Cat.5a6c1f0e-3c1b-4c55-9d5e-0b7f1a2c4902', NULL, 'purple', 'special') ON CONFLICT DO NOTHING;
INSERT INTO organizer_category (category_cid, name, color, kind) VALUES ('Cat.5a6c1f0e-3c1b-4c55-9d5e-0b7f1a2c4903', NULL, 'sky',    'todo')    ON CONFLICT DO NOTHING;

-- The reminder's category; NULL = none. Emptied when the category is deleted.
ALTER TABLE organizer_entry ADD COLUMN category_cid text;

INSERT INTO authz_command (command, capability) VALUES ('organizer.saveCategory',   'organizer') ON CONFLICT DO NOTHING;
INSERT INTO authz_command (command, capability) VALUES ('organizer.deleteCategory', 'organizer') ON CONFLICT DO NOTHING;
