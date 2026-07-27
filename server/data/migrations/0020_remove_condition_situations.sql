-- ---------------------------------------------------------------------------
-- 0020 — remove condition detection
-- ---------------------------------------------------------------------------
-- Reverses migration 0016. The four `condition.*` situations (leak, smoke, CO,
-- freeze), the `condition_rule` table that detected them, their policy rows and
-- their system alerts are all removed.
--
-- WHY, since 0016 argued the opposite case and the reasoning matters more than
-- the diff:
--
-- A condition was "a device reports that the world is wrong". That is exactly
-- what a WATCH already expresses, and a watch expresses it BETTER:
--
--   * A watch can ACT. The condition path could only announce. A leak watch
--     closes the water main AND fires an alert; the condition path fired an
--     alert and let the house flood. The two ran side by side on the same 14
--     sensors, reading the same 'Leak Detected' value, neither aware of the
--     other — duplicate logic in the precise sense the project forbids.
--   * A watch is VISIBLE. `condition_rule` had no UI and never got one, so the
--     link between a sensor and the alarm it could raise existed nowhere a user
--     could see it. The alert showed a padlock and the word "System"; the sensor
--     showed nothing at all.
--   * A watch is CHOSEN. A condition armed itself off the device type, which is
--     a VENDOR'S CLAIM about what a device is, resolved through a shipped
--     mapping file the user never sees. Reported types are not consistent
--     between brands — that is why service images are user-overridable — so
--     safety behaviour must not be inferred from one. Worse in the silent
--     direction: a leak or smoke detector whose type has no shipped definition
--     never synced at all, and nothing said so.
--
-- What is NOT removed, and why:
--
--   * `event_log` rows with event_type='condition' stay. They are history — a
--     record that something happened — and history is not invalidated by
--     changing how the system works today. Retention purges them on schedule.
--   * The comparison vocabulary in shared/Severity.js (matchesCondition,
--     COMPARISON_OPERATORS) stays. Watch sources compare with it, and it is the
--     reason a user meets one comparison language rather than two.
--   * LEVEL.EMERGENCY (3) stays on the scale. It is now UNREACHABLE — every
--     remaining situation is `health`, and the level-3 guard admits only
--     `condition` — but the routing table, the rollup and the chip styling are
--     all written against a 0-3 scale, and a future situation that genuinely
--     warrants the rung should not have to re-widen the scale to exist.
--   * KIND.CONDITION stays as a declared value for the same reason: it is what
--     the level-3 guard tests against, and the CHECK constraint still admits it.
--
-- ⚠ Anyone relying on the built-in leak/smoke/CO/freeze alerts must replace them
-- with a watch before this is applied. A watch is strictly more capable, but it
-- is not automatic — the replacement is an authoring step, not a migration step.
-- ---------------------------------------------------------------------------

-- Action rows first. alert_action cascades on alert_ delete in both dialects,
-- but doing it explicitly means the migration reads as what it does rather than
-- relying on a constraint to finish the job.
DELETE FROM alert_action
 WHERE alert_id IN (SELECT alert_id FROM alert_ WHERE system_key LIKE 'condition.%');

-- Matched on system_key rather than the seeded ids: an install that re-seeded or
-- re-keyed these still gets them removed.
DELETE FROM alert_ WHERE system_key LIKE 'condition.%';

-- 12 rows (4 situations x 3 importances). auditPolicy() only checks that
-- DECLARED situations have rows, so extra rows would never fail a boot — but
-- they would keep rendering as four dead columns in the policy editor.
DELETE FROM severity_policy WHERE situation_key LIKE 'condition.%';

-- Detection itself. The index created alongside it in 0016 goes with the table.
DROP TABLE IF EXISTS condition_rule;
