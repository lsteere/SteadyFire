-- ============================================================================
-- 6004 — Each person's own category colours                    (schema v6.4)
-- Hand-written schema migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- The categories stay one list for the whole server, names included; the colour
-- a category wears is each person's choice (user, 2026-12-27). A row here is a
-- choice someone made. With none they see organizer_category.color, the colour
-- the category was made with, which nothing changes afterwards.
--
-- color   one of shared/Categories.js CATEGORY_COLORS, by name

CREATE TABLE organizer_category_color (
    user_id      text NOT NULL,
    category_cid text NOT NULL,
    color        text NOT NULL,
    CONSTRAINT organizer_category_color_pkey PRIMARY KEY (user_id, category_cid),
    CONSTRAINT organizer_category_color_user_id_fkey FOREIGN KEY (user_id) REFERENCES user_account(user_id) ON DELETE CASCADE
);
