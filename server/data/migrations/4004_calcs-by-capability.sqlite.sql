-- ============================================================================
-- 4004 — calculated attributes by capability   (schema v4.4)
-- Hand-written data/schema migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- Every service and kit that has a temperature and a humidity now makes dew
-- point and dew point gap by itself (shared/Calc.js calcsFrom), the way a
-- control is earned by what a service can do. A person hides one they do not
-- want rather than adding one they do.
--
--   kit_type_calc_dict — a kit TYPE's list of the kinds it made. A kit now
--                        follows its members' capability, like a service.
--   calc.create / calc.delete — no sender is left: nothing is added by hand,
--                        and nothing deleted that the next sync would make
--                        again. Without these rows auditPolicy() reports
--                        stale policy every boot.
--
-- Existing readings are untouched: a service or kit that already hosts a kind
-- keeps the one it has, with its name, its Ranges and its history.

DROP TABLE kit_type_calc_dict;

DELETE FROM authz_command WHERE command IN ('calc.create', 'calc.delete');
