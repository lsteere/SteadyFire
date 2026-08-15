-- ============================================================================
-- 2035 — how loud is said once                             (schema v2.35)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- This migration REMOVES three things that all answered "how loud is this",
-- each from a place the user could not see, and none of which could change what
-- the house actually does. It reverses one column added by 2034 eleven days
-- earlier — deliberately, and before the alert conversion lands on top of it.
--
-- ★ THE SHAPE OF THE MISTAKE, so it is not repeated. `routine.level` was added
-- so the eighteen alerts would have somewhere to put THEIR level when Phase 4
-- converts them. That is a reason for a column to exist only if the level does
-- something once it arrives. Traced end to end, it did almost nothing, and the
-- little it did was either duplicated by a control the user already had or
-- gated on a setting that could not work. A column justified by a future
-- migration rather than by a present behaviour is the thing to distrust.

-- ── 1. routine.level ────────────────────────────────────────────────────────
-- Four consumers, examined one at a time:
--
--   · Urgency on an annunciator's Play. ALREADY EXPRESSIBLE — Play carries its
--     own Urgency argument from cluster_command_arg_dict, the routine editor
--     already renders that picker, and an Urgency stated on the action always
--     beat the routine's anyway. The column saved retyping across multiple
--     speakers and nothing else.
--   · Bypassing quiet hours at EMERGENCY. Deleted below; quiet hours never
--     gated a channel that makes noise.
--   · Clearing notification_pref.min_level. Deleted below; the floor was never
--     a choice anyone made.
--   · notification_log.level, an inbox badge. The routine's NAME says more.
--
-- ★★ AND IT WAS ALREADY MISFIRING. 0 meant two opposite things. Routine
-- ._applyUrgency read 0 as "unstated" and sent no Urgency, so the adapter fell
-- to its SERIOUS default — correct. Notification.notify() passed the same 0
-- through as a real LEVEL.NOMINAL, where `0 < min_level` (2 for every existing
-- pref row) suppressed the delivery. So an email notify on a routine left at
-- the default — which is all twelve routines on this box — was silently
-- dropped. Removing the column deletes that bug rather than patching it.
--
-- All 12 live routines are at 0, so no row loses a value anyone set.
ALTER TABLE routine DROP COLUMN level;

-- ── 2. notification_pref.min_level ──────────────────────────────────────────
-- ⚠ THIS WAS NEVER A USER PREFERENCE. cardNotificationPrefs.jsx renders an
-- on/off toggle per event_type × channel and NOTHING ELSE — there is no floor
-- control anywhere in the client. NOTIFICATION_PREF_SET defaults the column to
-- SERIOUS on every write, so all four live rows read 2 because the server put
-- it there, not because anyone chose it.
--
-- A column whose value no user can state is not a preference, it is a constant
-- written four times. Its only observable effect was the suppression above.
-- The on/off toggle — which IS a real choice, and IS in the UI — is untouched.
ALTER TABLE notification_pref DROP COLUMN min_level;

-- ── 3. quiet hours ──────────────────────────────────────────────────────────
-- ★ THE SETTING COULD NOT DO WHAT ITS NAME PROMISED, and that is the whole
-- reason it goes. _isQuietHours had exactly one caller, inside _isSuppressed,
-- eleven lines below `if (channel_type !== 'email') return false`. So quiet
-- hours gated EMAIL and only email.
--
-- Email makes no sound. The annunciator does, and it is a house-level output
-- with no per-user binding, so a per-user schedule could never reach it — the
-- code says as much in a comment beside the early return. app_notification is
-- an inbox row; there is no web push in this tree (no VAPID, no subscription,
-- no showNotification), so it is silent too.
--
-- Net effect of switching Quiet Hours on: the leak siren sounds at 3am exactly
-- as loud as ever, and an email does not arrive. One live account has it on
-- (22:00–06:00) and has been losing overnight email to it.
--
-- This is the same failure mode as config.severity_routing, deleted in
-- fc45322: a knob whose sole power was to contradict its own description.
--
-- ⚠ IF A REAL PUSH CHANNEL EVER LANDS, quiet hours belongs to THAT channel and
-- is written fresh against it. Do not restore these keys to serve it — they
-- are shaped for email, which is the channel that never needed them.
UPDATE user_account
   SET settings = json_remove(settings,
                      '$.quiet_hours_active', '$.quiet_start', '$.quiet_end')
 WHERE settings IS NOT NULL;
