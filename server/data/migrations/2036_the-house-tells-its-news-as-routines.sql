-- ============================================================================
-- 2036 — the house tells its news as routines             (schema v2.36)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- Phase 4 of alerts-into-routines: the DATA. Every alert becomes a routine,
-- every alert action becomes a routine action, and everything that pointed at
-- an alert now points at the routine that replaced it.
--
-- ⚠ THE TABLES ARE NOT DROPPED HERE. alert_ and alert_action survive this
-- migration untouched, inert. Phase 5 removes them. Splitting it that way means
-- this migration can be inspected against its own source afterwards, and a
-- mistake found next week is still recoverable from rows that still exist.
--
-- ★ NOTHING FIRES TWICE. fireSystem — the single funnel every system situation
-- passes through — is re-pointed at routine.system_key in the same commit, so
-- the moment this lands the alert rows stop being reached at all.
--
-- ★★ ONE GENERIC FILE, NO DIALECT SPLIT, and one statement below is written
-- oddly to keep it that way. See the run_routine rewrite.

-- ── 1. Every alert becomes a routine ────────────────────────────────────────
-- The cid is DERIVED, not minted: 'Alert.' and 'Rout.' are both 6 characters
-- before the uuid (ENTITY.ALERT='Alert', ROUTINE='Rout'), so substr(...,7)
-- keeps the uuid and only the prefix changes. Deterministic, unique because the
-- uuid was, and reversible by eye — which matters when the next three
-- statements have to find the routine that replaced a given alert.
--
-- Verified against the live database before writing: no derived cid collides
-- with an existing routine, and no alert name collides with an existing
-- routine name.
--
-- ⚠ created_at is CARRIED, not stamped with now(). It is the honest answer to
-- "when was this set up", and it dodges the one expression that would have
-- forced a dialect split at the very first statement (datetime('now') vs now()).
--
-- ⚠ level is NOT carried — the column no longer exists (migration 2035). The
-- five EMERGENCY alerts therefore stop bypassing the per-user email switch:
-- they now respect a channel somebody deliberately turned off. That is the
-- intended reading of that switch, and it is recorded here because it is a real
-- change in behaviour on the loudest five things the house says.
INSERT INTO routine (routine_cid, name, description, message_template,
                     system_key, enabled, created_at)
SELECT 'Rout.' || substr(alert_id, 7),
       name, description, message_template, system_key, enabled, created_at
  FROM alert_;

-- ── 2. app_notification + email become ONE notify action ────────────────────
-- ★ THE MERGE IS LOSSLESS HERE, and that is a fact about this data rather than
-- a hope. Where an alert's two rows disagree on audience — "Border Router
-- Restored" posts to all and emails role=admin — the merged action takes the
-- EMAIL's audience, and the app notification goes to the whole house anyway
-- because that is the only thing an app notification can do. Both rows keep
-- exactly the reach they had.
--
-- Only ENABLED source rows contribute a channel. A disabled email row is
-- dropped rather than carried, because one action has one enabled flag and
-- per-channel enablement stopped being expressible when the two merged. All 40
-- live rows are enabled, so nothing is actually lost today.
--
-- execution_order 1 and is_parallel 1: telling people does not hold up the
-- sounding that follows it.
INSERT INTO routine_action (routine_cid, execution_order, action_type, params,
                            on_error, enabled, is_parallel, created_at)
SELECT 'Rout.' || substr(a.alert_id, 7),
       1,
       'notify',
       '{"channels":['
       || CASE
            WHEN app.n > 0 AND em.n > 0 THEN '"app_notification","email"'
            WHEN app.n > 0              THEN '"app_notification"'
            ELSE                             '"email"'
          END
       || ']'
       -- The audience is the EMAIL's alone; an app-only row stores none,
       -- because the inbox is one shared board with nobody to address.
       || CASE WHEN em.n > 0 THEN
            ',"target_users":"' || COALESCE(em.target_users, 'all') || '"'
            || CASE WHEN em.target_users = 'role' AND em.target_role IS NOT NULL
                    THEN ',"target_role":"' || em.target_role || '"' ELSE '' END
            || CASE WHEN em.target_users = 'specific' AND em.user_id IS NOT NULL
                    THEN ',"user_id":"' || em.user_id || '"' ELSE '' END
          ELSE '' END
       || '}',
       'continue', 1, 1, a.created_at
  FROM alert_ a
  -- ⚠ JOINED TO AGGREGATES, NOT TO THE ROWS. A second email row on one alert
  -- would otherwise multiply the output and blow the (routine_cid,
  -- execution_order) primary key. GROUP BY alert_id cannot produce two rows per
  -- alert, so the count is one by construction rather than by luck.
  LEFT JOIN (
        SELECT alert_id, COUNT(*) AS n
          FROM alert_action WHERE action_type = 'app_notification' AND enabled = 1
         GROUP BY alert_id
       ) app ON app.alert_id = a.alert_id
  LEFT JOIN (
        SELECT alert_id, COUNT(*) AS n,
               MIN(target_users) AS target_users,
               MIN(target_role)  AS target_role,
               MIN(user_id)      AS user_id
          FROM alert_action WHERE action_type = 'email' AND enabled = 1
         GROUP BY alert_id
       ) em ON em.alert_id = a.alert_id
 WHERE COALESCE(app.n, 0) > 0 OR COALESCE(em.n, 0) > 0;

-- ── 3. Each audio action becomes a Play command ─────────────────────────────
-- ★ '@speaker' IS WHY THIS IS EXPRESSIBLE AT ALL. Five of the eight audio rows
-- carry target_cid NULL, meaning "the default speaker at fire time". A command
-- action needs a target and the derivation is a hash inside the Local adapter
-- that no SQL expression reproduces — migration 2031 hit this same wall and
-- answered it with a boot-time reconcile that was deleted a release later as a
-- decoy. The sentinel resolves at execution time instead (commit b001bed), so
-- a routine follows a changed default speaker exactly as NULL used to.
--
-- The three rows that name a real target — two on Local.host.server.5787.6 and
-- one on a Group — convert literally.
--
-- Sequential (is_parallel 0): one output has one queue, and migration 2033's
-- executor refuses the flag on a noisemaker anyway.
--
-- ⚠ execution_order starts at 2, leaving no gap only because every live alert
-- also has a notify row. An audio-only alert would produce a routine whose
-- first step is numbered 2 — harmless (the executor sorts, it does not count)
-- and not worth a second pass to renumber.
INSERT INTO routine_action (routine_cid, execution_order, action_type,
                            target_cid, command, params,
                            on_error, enabled, is_parallel, created_at)
SELECT 'Rout.' || substr(aa.alert_id, 7),
       1 + ROW_NUMBER() OVER (PARTITION BY aa.alert_id ORDER BY aa.action_id),
       'command',
       COALESCE(aa.target_cid, '@speaker'),
       'Play',
       '{'
       || CASE WHEN aa.sound_type = 'file' AND aa.sound_id IS NOT NULL
               THEN '"Sound":"' || aa.sound_id || '"'
               -- tts, or a file row with no file: say the routine's message.
               -- {message} is the token migration 2034 introduced, resolved
               -- once per run, so this speaks the same sentence the email sends.
               ELSE '"Message":"{message}"' END
       || CASE WHEN aa.volume IS NOT NULL
               THEN ',"Volume":' || aa.volume ELSE '' END
       || '}',
       'continue', aa.enabled, 0, a.created_at
  FROM alert_action aa
  JOIN alert_ a ON a.alert_id = aa.alert_id
 WHERE aa.action_type = 'audio';

-- ── 4. Watches that ran an alert now run its routine ────────────────────────
-- Three action rows across three watches, naming two alerts. The primary key is
-- (owner_cid, action_cid, on_event) and each row has a distinct owner, so
-- rewriting the cid in place cannot collide.
UPDATE action
   SET action_cid = 'Rout.' || substr(action_cid, 7)
 WHERE action_cid LIKE 'Alert.%';

-- ── 5. The `alert` routine action becomes `run_routine` ─────────────────────
-- ★★ WRITTEN AS A LIKE-JOIN ON PURPOSE, AND THIS IS THE ONE ODD STATEMENT IN
-- THE FILE. The alert_id sits inside a params JSON blob, and reading it out
-- needs json_extract on SQLite and ->> on PostgreSQL — no portable spelling.
-- Splitting this migration in two to serve one statement would duplicate ninety
-- lines of conversion logic, and the two copies would be free to drift on
-- everything else. Matching the blob against the alert table instead keeps one
-- file. It is unambiguous because alert_id is a uuid: no other alert's id is a
-- substring of this row's params.
UPDATE routine_action
   SET action_type        = 'run_routine',
       target_routine_cid = (SELECT 'Rout.' || substr(a.alert_id, 7)
                               FROM alert_ a
                              WHERE routine_action.params LIKE '%' || a.alert_id || '%'),
       params             = NULL
 WHERE action_type = 'alert'
   AND EXISTS (SELECT 1 FROM alert_ a
                WHERE routine_action.params LIKE '%' || a.alert_id || '%');

-- ── 6. History ──────────────────────────────────────────────────────────────
-- notification_log rows carry alert_id values that will name nothing once
-- Phase 5 drops the tables, and event_log rows carrying the 'alert' ORIGIN name
-- a constant that is about to stop existing. Clearing them is what lets Phase 5
-- remove ORIGIN.ALERT and ENTITY.ALERT cleanly instead of keeping both alive
-- forever to render history nobody is reading. The user's call, single-user
-- alpha.
--
-- ⚠ THE ORIGIN COLUMN IS CALLED initiated_by. There is no `origin` column on
-- event_log; ORIGIN is the shared/Shared.js constant whose VALUES that column
-- holds. Written here because the plan said "origin='alert'" and the first
-- draft of this migration failed on exactly that.
--
-- `source` is a different column with its own vocabulary that also spells one
-- value 'alert'. On the live database its 20 rows are a strict subset of the 40
-- carrying initiated_by='alert', but they are independent columns, so both are
-- named rather than assuming the subset holds on every install.
--
-- ⚠ notification_pref is deliberately NOT cleared, against the original plan.
-- It holds no alert reference — the columns are (user_id, event_type,
-- channel_type, is_active) — so it orphans nothing, and after migration 2035
-- its on/off switch is the only notification preference a user actually has.
-- Truncating it would silently opt four rows back into everything.
DELETE FROM notification_log;
DELETE FROM event_log WHERE initiated_by = 'alert' OR source = 'alert';
