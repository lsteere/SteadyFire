-- ============================================================================
-- 2077 — the house mentions a firmware update once        (schema v2.77)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- App.Firmware sweeps every updatable device once a day and needs somewhere to
-- say what it found. In this system that is a routine with a system_key, the
-- same substrate every other piece of house news uses since alerts retired
-- (migration 2036) — not a second notification path.
--
-- ★ APP NOTIFICATION ONLY, and email deliberately left off. A firmware update
-- is maintenance, not an emergency: it will still be there tomorrow, and a
-- nightly job that mails about it is how a person learns to filter the address
-- the smoke alarm also writes to. On screen when you pick the phone up is the
-- right volume for it.
--
-- ★ THIS SETS THE DEFAULT, NOT THE POLICY. Being a routine, the row is the
-- user's to edit — add email, add a speaker, change the audience — and being a
-- system_key routine it cannot be deleted or switched off (migration 2053's
-- guard). Which channels it uses has never been the server's decision to keep.
--
-- Audience is admins. Installing firmware needs `device.manage`, so telling a
-- household member about work only someone else can do is a notice they can
-- only ignore.
--
-- ⚠ ONE NOTICE PER SWEEP, NOT ONE PER DEVICE — the message names them together
-- via {message}, which Firmware._announce fills with nameList(). Nine devices
-- updated by one vendor push is one sentence. This is the same rule migration
-- 2056 settled for outages, and for the same reason: the notice that arrives
-- nine times is the notice that gets muted.

INSERT INTO routine (routine_cid, name, description, enabled, created_at, system_key)
SELECT 'Rout.01a1f7d2-4c30-7f10-9b44-6e21a08c5d73',
       'Firmware Update Available',
       'Fires when the daily firmware sweep finds a device whose maker has published a newer version.',
       1,
       CURRENT_TIMESTAMP,
       'firmware.update_available'
 WHERE NOT EXISTS (SELECT 1 FROM routine WHERE system_key = 'firmware.update_available');

INSERT INTO routine_action (routine_cid, execution_order, action_type, params, enabled, created_at)
SELECT 'Rout.01a1f7d2-4c30-7f10-9b44-6e21a08c5d73',
       1,
       'notify',
       '{"channels":["app_notification"],"message":"Firmware update available for {message}","audience":["role:admin"]}',
       1,
       CURRENT_TIMESTAMP
 WHERE NOT EXISTS (SELECT 1 FROM routine_action
                    WHERE routine_cid = 'Rout.01a1f7d2-4c30-7f10-9b44-6e21a08c5d73');
