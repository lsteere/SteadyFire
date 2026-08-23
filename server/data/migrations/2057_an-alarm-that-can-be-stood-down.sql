-- ============================================================================
-- 2057 — an alarm that can be stood down                  (schema v2.57)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- The fourth cell. Going dark has two tiers — "Device Offline" and "Critical
-- Device Offline", picked by the device's own response — and coming back had
-- one, shared by both. So a freezer marked Wake me woke the whole house through
-- a speaker at volume 100, and then mailed the all-clear to admins alone: the
-- people who were woken were never told it was over.
--
-- ★ AN ALARM THAT CANNOT BE STOOD DOWN IS WORSE THAN ONE NEVER RAISED. That is
-- the whole argument for this row. The missing tier read as a cosmetic
-- inconsistency, and it is not: it is the half of the transaction that closes
-- the other half.
--
-- ⚠ SAME AUDIENCE, DELIBERATELY NOT THE SAME LOUDNESS. Everyone the outage
-- reached hears the recovery — audience ['all'], matching Critical Device
-- Offline rather than the admins-only default of the ordinary recovery. But no
-- tts and no annunciator: WHO needs to know carries over from the outage, HOW
-- URGENT it is does not, because the urgency WAS the outage and it has ended.
-- Mirroring the siren exactly would announce good news at 3am, which is the kind
-- of default people fix by switching the whole alert off. Both halves are the
-- user's to change — that is what makes these routines and not constants.
--
-- ⚠ THE SENTENCE IS COUNT-NEUTRAL FROM BIRTH (2056): fireOffline bundles one
-- outage into one notice, so {source_device_name} may hold a phrase naming
-- several devices. "Back online: X, Y and 2 more" reads correctly at any count.
--
-- ⚠ NO is_parallel, NO delay_ms, NO on_error — the column defaults are the
-- right values for a one-step routine and stating them would be inventing a
-- choice nobody made. The 2039 note on accidental is_parallel values is exactly
-- what that habit produces.
--
-- ⚠ WHAT THIS DOES NOT FIX: Critical Device Offline's description still claims
-- it "bypasses notification suppression". notify() stamps every routine notice
-- SERIOUS, so nothing reaches the EMERGENCY rung that bypass tests for, and the
-- claim has been false since routines absorbed alerts. Left alone on purpose —
-- it is a sentence about a different routine's behaviour, and correcting it
-- belongs with deciding whether that bypass should exist at all.

INSERT INTO routine (routine_cid, name, description, enabled, created_at, system_key)
SELECT 'Rout.01a02cfc-b10e-7280-a299-98240c1633b5',
       'Critical Device Online',
       'Fires when a device flagged critical comes back. Reaches everyone the outage alert reached.',
       1,
       CURRENT_TIMESTAMP,
       'node.online.critical'
 WHERE NOT EXISTS (SELECT 1 FROM routine WHERE system_key = 'node.online.critical');

INSERT INTO routine_action (routine_cid, execution_order, action_type, params, enabled, created_at)
SELECT 'Rout.01a02cfc-b10e-7280-a299-98240c1633b5',
       1,
       'notify',
       '{"channels":["app_notification","email"],"message":"Back online: {source_device_name}","audience":["all"]}',
       1,
       CURRENT_TIMESTAMP
 WHERE NOT EXISTS (SELECT 1 FROM routine_action
                    WHERE routine_cid = 'Rout.01a02cfc-b10e-7280-a299-98240c1633b5');
