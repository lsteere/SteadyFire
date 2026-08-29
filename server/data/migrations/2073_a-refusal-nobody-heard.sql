-- ============================================================================
-- 2073 — a refusal nobody heard                            (schema v2.73)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- The safety interlock (migration 2044) has refused correctly since the day it
-- shipped, and told nobody. The app threw the status away before it reached the
-- client, and a blocked routine step produced one line in the developer's
-- journal — so a rule doing exactly its job looked identical to a dead button
-- or a broken lock. The client half is fixed in code; this row is the other
-- half, for the refusal nobody was there to see.
--
-- ★ IT IS A ROUTINE BECAUSE EVERY OTHER PIECE OF NEWS THE HOUSE REPORTS IS ONE.
-- Device Offline, System Fault, Matter Server Unreachable — all rows, all
-- reached by a system_key, all editable. An interlock refusal announced from
-- hardcoded constants would be the one condition whose channels, audience and
-- loudness the user could not change, and it would be the one that wakes them
-- at 3am with no way to turn it down.
--
-- ⚠ EMAIL AND APP TOGETHER, and the app row is the half that lasts. The email
-- reaches whoever is not holding a phone; the notification_log row is what the
-- home page still shows in the morning, waiting to be acknowledged. A refusal
-- delivered only as a mail is a refusal that is gone once it is read.
--
-- ⚠ AUDIENCE ['all'], matching Critical Device Offline rather than the
-- admins-only default. Whoever asked the house to lock up is not necessarily
-- whoever administers it, and "the door did not lock" is not an operator's
-- detail.
--
-- ⚠ NO SPEAKER STEP, deliberately. A refusal is a fact to be read, not an
-- alarm — the condition it reports (a door standing open) may well already have
-- its own watch, and announcing every blocked retry aloud is how a person
-- switches the whole thing off. The user can add a Play step; nothing here
-- should decide that for them.
--
-- ⚠ NO is_parallel, NO delay_ms, NO on_error — the column defaults are right
-- for a one-step routine, and stating them would invent a choice nobody made.

INSERT INTO routine (routine_cid, name, description, enabled, created_at, system_key)
SELECT 'Rout.b88ae8da-80d4-442f-8570-629c22761831',
       'Safety Interlock Blocked',
       'Fires when a safety interlock refuses a command that nobody was watching — a routine, watch, schedule or mode asking for something the house cannot allow. A refusal you triggered yourself is answered in the app instead.',
       1,
       CURRENT_TIMESTAMP,
       'interlock.blocked'
 WHERE NOT EXISTS (SELECT 1 FROM routine WHERE system_key = 'interlock.blocked');

INSERT INTO routine_action (routine_cid, execution_order, action_type, params, enabled, created_at)
SELECT 'Rout.b88ae8da-80d4-442f-8570-629c22761831',
       1,
       'notify',
       '{"channels":["app_notification","email"],"message":"Safety interlock: {message}","audience":["all"]}',
       1,
       CURRENT_TIMESTAMP
 WHERE NOT EXISTS (SELECT 1 FROM routine_action
                    WHERE routine_cid = 'Rout.b88ae8da-80d4-442f-8570-629c22761831');
