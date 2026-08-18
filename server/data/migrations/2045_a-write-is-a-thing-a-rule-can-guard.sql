-- ============================================================================
-- 2045 — a write is a thing a rule can guard              (schema v2.45)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- Migration 2044 shipped the interlock guarding COMMANDS only, and said so at
-- the gate: a rule keyed on (cluster_cid, command_name) had nothing to match a
-- raw attribute write against, because writeClusterAttribute is handed an
-- attribute_id and never a command name. The two ways of forcing it were both
-- worse than the gap — one text column holding Matter command names AND numeric
-- attribute ids, or guarding a write with every rule on the cluster, which
-- would make an interlock on LockDoor also refuse the UnlockDoor that gets
-- somebody out of the house.
--
-- ★ THE EDITOR IS WHAT RESOLVED IT, which is why this migration follows the UI
-- rather than preceding it. ROUTINE_GET_ENDPOINT_ACTIONS — the list the routine
-- editor already builds to answer "what can this service be asked to do" —
-- returns commands and writable attributes in ONE list, each tagged
-- `kind: 'command' | 'attribute'`. The interlock editor offers that same list,
-- so the rule can simply record which kind the user picked. No second
-- vocabulary, and no filtering the list down to hide the half we could not
-- store.

-- ⚠ BOTH COLUMNS ARE NULLABLE AND THE EXISTING ROWS ARE CORRECT AS THEY STAND.
-- Every row written before this migration guards a command, which is what the
-- 'command' default says, so there is nothing to rewrite — unlike a migration
-- that changes what a field MEANS, this one only widens what can be said.
ALTER TABLE service_interlock ADD COLUMN guard_kind text DEFAULT 'command' NOT NULL;

-- Set only when guard_kind = 'attribute'. The write path keys on it because
-- that is what writeClusterAttribute is given; `command_name` still carries the
-- action's NAME for both kinds, so the editor and every log line have something
-- a person can read either way.
ALTER TABLE service_interlock ADD COLUMN attribute_id integer;

-- ── The three commands the editor speaks ────────────────────────────────────
-- ⚠ A COMMAND WITH NO authz_command ROW FAILS CLOSED — Commands.js audits for
-- exactly this at boot and refuses the call. Adding a handler without adding
-- its row here ships a button that always errors.
--
-- Reading is `read`, matching device.getAll: the interlock list is part of
-- explaining why a service behaves as it does, and the behaviors page is
-- readable by anyone who can see the device. Writing is `device.manage`,
-- matching device.update and endpoint.rename — it is per-device configuration,
-- and switching one off disarms a safety guard.
INSERT INTO authz_command (command, capability) VALUES
    ('interlock.getAll', 'read'),
    ('interlock.set',    'device.manage'),
    ('interlock.delete', 'device.manage');
