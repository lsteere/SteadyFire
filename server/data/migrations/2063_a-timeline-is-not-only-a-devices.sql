-- ============================================================================
-- 2063 — a timeline is not only a device's              (schema v2.63)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- `device.getEvents` becomes `events.get`.
--
-- The handler answered one question — "what happened to this device" — because
-- the only subject with a timeline was a device. A MODE now records its
-- switches too, and a mode is not a device: its cid matches a row exactly
-- rather than by endpoint prefix, and the event types worth showing are its
-- own. One query answering "what happened to this SUBJECT" is the whole change;
-- a second command per kind of subject would have been the same pagination,
-- folding and cause-chain resolution written again.
--
-- ⚠ THE NAME IS A DATA CONTRACT, not a label. Commands.auditPolicy() reconciles
-- every registered handler against this table on boot and a command with no row
-- FAILS CLOSED — so renaming the command without renaming the row would take
-- the event card away from every non-admin, and the audit would report it as
-- an unlisted command. Same capability ('read'), same authority: only the name
-- moves. See migration 2053 on why a stale row is worth spending a migration.

UPDATE "authz_command" SET "command" = 'events.get' WHERE "command" = 'device.getEvents';
