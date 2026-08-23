-- ============================================================================
-- 2059 — a PIN is not a value to log                      (schema v2.59)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- Writing access codes. Two things: the secret marker, and the policy rows.

-- ── The secret marker ───────────────────────────────────────────────────────
-- An argument that carries a secret is a property of the ARGUMENT, not of the
-- code that happens to send it. Marking it here means every path to the wire
-- redacts it by the same rule, including paths written later by someone who
-- never read this migration — which is the only kind of guarantee worth having
-- about a door code.
--
-- ⚠ THIS IS DEFENCE IN DEPTH, NOT A LEAK BEING PLUGGED. Nothing can currently
-- send SetCredential through the generic command path: every USR command
-- carries suppress_routine = 1, so the routine editor, the endpoint command
-- picker and the dev Run Command surface all drop them. Zero USR commands have
-- ever been sent and no PIN has ever been stored. The marker exists so that
-- stays true by construction rather than by the accident of one other flag.
--
-- One question, one flag: is_secret answers "must this value never be
-- recorded", which no existing column asks. It is NOT is_optional (whether it
-- may be omitted), NOT suppress_routine (whether a routine may send the
-- command at all), and deliberately not a per-command flag — SetCredential's
-- OperationType and UserIndex are perfectly loggable, and blanket-redacting a
-- command would lose the fields that make an audit line worth reading.
ALTER TABLE cluster_command_arg_dict ADD COLUMN is_secret integer DEFAULT 0 NOT NULL;

-- DoorLock SetCredential(34).CredentialData — the PIN itself. The only
-- argument in the catalog that carries one today.
UPDATE cluster_command_arg_dict
   SET is_secret = 1
 WHERE cluster_id = 257 AND command_id = 34 AND name = 'CredentialData';

-- ── The policy rows ─────────────────────────────────────────────────────────
-- Both at device.manage, matching credential.list (2058): issuing and revoking
-- a standing grant of physical entry is an admin act, not an operation. A
-- handler with no row here fails closed and is hidden from every role, which
-- auditPolicy() reports on each boot.
INSERT INTO authz_command (command, capability) VALUES ('credential.add',    'device.manage');
INSERT INTO authz_command (command, capability) VALUES ('credential.remove', 'device.manage');
