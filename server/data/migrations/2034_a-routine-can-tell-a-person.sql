-- ============================================================================
-- 2034 — a routine can tell a person                       (schema v2.34)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- Third migration of the alerts-into-routines work, and the one that closes the
-- actual gap. 2032 and 2033 were groundwork; this gives a routine the two things
-- an alert had that it did not: a way to address a PERSON, and one statement of
-- what happened that every channel reads.
--
-- Nothing is converted here — the 18 alerts move in 2035. This migration only
-- makes them expressible.

-- ── What this routine is ABOUT ──────────────────────────────────────────────
-- ★ ONE MESSAGE, EVERY CHANNEL — the property being preserved from alerts.
-- alert_.message_template was written once and used by the app notification,
-- the email body and the spoken TTS alike, so the three could not drift. Split
-- across three routine actions, a person would type the same sentence three
-- times and the copies would diverge on the first edit.
--
-- It lives on the ROUTINE rather than on an action for the same reason `level`
-- does, below: both answer "what is this routine ABOUT" — the situation. Which
-- speaker, which channel, what order are the mechanism, and belong to actions.
ALTER TABLE routine ADD COLUMN message_template text;

-- ── How urgent this is ──────────────────────────────────────────────────────
-- A LEVEL from shared/Severity.js (Nominal 0 / Notice 1 / Serious 2 /
-- Emergency 3), the product's own ladder — the same column alert_.level became
-- in migration 2030.
--
-- ⚠ DEFAULT 0, NOT 2. alert_.level defaults to SERIOUS, which was right when
-- every row was an alert. Carried onto the twelve existing routines it would
-- label "turn the porch lights on at sunset" as Serious, which is a lie the UI
-- would then repeat.
--
-- ★★ 0 THEREFORE MEANS "NO URGENCY STATED", AND MUST NOT BE SENT AS ONE.
-- `Urgency` is injected into an annunciator's Play params from this column, and
-- Number(null) === 0 has already cost this codebase one bug of exactly this
-- shape (playLevel special-casing null so a JSON null did not become NOMINAL,
-- the QUIETEST sound, instead of SERIOUS). Today a routine's Play sends no
-- Urgency at all and lands on the adapter default. So the rule is: inject only
-- at level >= 1. A routine at 0 keeps sending nothing, and the live
-- mode-announcement routines ("Welcome Home!") sound exactly as they do now.
ALTER TABLE routine ADD COLUMN level integer NOT NULL DEFAULT 0;

-- ── The stable key the SERVER fires it by ───────────────────────────────────
-- The twin of alert_.system_key, and it moves for the same reason: HealthMonitor,
-- SyncService and the fault handler name a situation ('node.offline',
-- 'matter.unreachable'), never a row id. Fourteen of the eighteen alerts are
-- reached only this way and have no watch and no routine behind them.
--
-- Nullable — a routine a person wrote has no system key, which is also exactly
-- what tells the two apart in the User Created / System tabs.
ALTER TABLE routine ADD COLUMN system_key text;

-- UNIQUE as an INDEX, not a column constraint: SQLite cannot add a UNIQUE
-- column with ALTER TABLE ADD COLUMN. Both dialects treat NULLs as distinct in
-- a unique index, so any number of user routines coexist while a system key can
-- only ever name one routine — which is what makes "fire node.offline"
-- unambiguous.
CREATE UNIQUE INDEX IF NOT EXISTS routine_system_key_key ON routine (system_key);

-- ── A `notify` action needs no columns ──────────────────────────────────────
-- ⚠ ITS CONFIGURATION RIDES IN routine_action.params, DELIBERATELY. The table is
-- polymorphic — a `command` row uses target_cid/command/params, a `delay` uses
-- delay_ms, a `run_routine` uses target_routine_cid — and params is where each
-- type's own fields already live. alert_action's five addressing columns
-- (target_users, target_role, user_id, subject_template, and the channel itself)
-- would be NULL on every command row in the table.
--
--   params: {"channel":"email","target_users":"role","target_role":"admin",
--            "subject_template":"Water Leak"}
--
-- target_cid stays NULL on a notify row, and that matters beyond tidiness:
-- Routine's offline-target skip is keyed on it, so "the email was skipped
-- because a speaker was unplugged" is not merely avoided, it is unreachable.
