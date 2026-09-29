-- ============================================================================
-- 3016 — Retention moves to config.json                      (schema v3.16)
--
-- retention_policy was a rules engine for seven rows no screen could edit.
-- It carried two things: WHICH tables are aged out and which column dates
-- them (schema knowledge, now _LOG_TABLES in Maintenance.js, including the
-- rule that a pending timer is never purged), and HOW MANY DAYS each keeps
-- (now config.retention_days, edited on Server Config > Data Retention).
--
-- Dropped without carrying values across: every shipped install still holds
-- the seeded days, which are exactly the defaults in RETENTION_DAYS_DEFAULT.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

DROP TABLE retention_policy;
