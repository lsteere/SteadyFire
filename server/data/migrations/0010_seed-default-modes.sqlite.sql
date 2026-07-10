-- ============================================================================
-- 0010 — Seed system default modes (Home / Away / Sleep) + mode.icon column
-- ============================================================================
-- Two fresh-install gaps closed here:
--
-- 1. mode.icon column. Mode.createMode() has always INSERTed an `icon` value,
--    but the baseline (0001) mode table has no such column — it was only ever
--    added by hand on the developer DB. A fresh install therefore threw on the
--    very first mode a user created. The column ships here so every install
--    has it.
--
-- 2. Default modes. A new home needs a starting set of mutually-exclusive
--    modes to hang watches and routines on. Home / Away / Sleep are the
--    canonical three. They are seeded with the same fixed cids the developer
--    DB already carries, so INSERT OR IGNORE is a no-op on any box that already
--    has them and only populates a truly empty mode table.
--
-- is_active: a fresh install boots into Home (exactly one active mode). This
-- intentionally differs from the developer DB's live runtime state (Sleep) —
-- is_active is runtime state, not a shipped default.
-- ============================================================================

ALTER TABLE mode ADD COLUMN icon text;

INSERT OR IGNORE INTO mode (mode_cid, name, description, is_active, created_at, sort, icon)
VALUES
    ('Mode.019dd211-9620-778b-b9c1-b609d20f7b91', 'Home',  NULL, 1, '2026-04-28T03:11:01.152Z', 1, 'house'),
    ('Mode.019dd211-b2d4-7640-a28d-542351460c1b', 'Away',  NULL, 0, '2026-04-28T03:11:08.500Z', 2, 'car'),
    ('Mode.019dd211-d047-79ee-9155-63ee078fa00c', 'Sleep', NULL, 0, '2026-04-28T03:11:16.039Z', 3, NULL);
