-- ============================================================================
-- 2096 — a copy is made where the record lives            (schema v2.96)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- Duplicating a record was done by the CARD: read the whole thing back, re-state
-- the create payload field by field, send it. That is a third statement of what
-- each record is made of, after the editor's save and the create handler — and
-- the only one nothing else exercises, so it is the one that goes stale.
--
-- It had gone stale four times, each silently:
--   · a duplicated routine lost its ALLOW GATE, so the copy ran at times the
--     original never would — persisted, because an Allow is a restriction
--   · and its icon, so the copy read as a different kind of thing
--   · a duplicated watch lost its event sources outright (a source that states
--     no conditions is refused), after an earlier version that WIDENED them
--   · a duplicated schedule re-enabled the time-frames the user had held
-- A copied curve also lost its description, which nobody had noticed.
--
-- The four commands below make the copy where the record already is: the source
-- is the projection `get` maintains, the writer is `create` itself. A field
-- added to a record is carried by its copy with nobody remembering to.
--
-- Each takes the capability its own create already has, because "may copy this"
-- and "may make one" are the same permission. Without these rows every one of
-- them would resolve to system.admin — Authz.requiredCap fails closed — and
-- auditPolicy() would report the gap at every boot (see 2089, 2092, 2093).
INSERT OR IGNORE INTO "authz_command" ("command", "capability")
VALUES ('routine.duplicate', 'routine.author');

INSERT OR IGNORE INTO "authz_command" ("command", "capability")
VALUES ('watch.duplicate', 'watch.author');

INSERT OR IGNORE INTO "authz_command" ("command", "capability")
VALUES ('schedule_allow.duplicate', 'watch.author');

INSERT OR IGNORE INTO "authz_command" ("command", "capability")
VALUES ('curve.duplicate', 'watch.author');
