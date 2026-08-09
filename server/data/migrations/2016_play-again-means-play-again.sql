-- ============================================================================
-- 2016 — a command may DO something, not only leave a state (schema v2.16)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- processClusterCommand skips a command when the service already reads the
-- value that command produces. For a switch that is exactly right: turning on a
-- light that is on is nothing, and sending it anyway is pointless traffic.
--
-- For an annunciator it is WRONG, and silently so. Play declares result 'static'
-- → On because that is honestly what it leaves behind, so a Play aimed at a
-- speaker that is ALREADY SOUNDING was answered "already_in_state" and never
-- sent. The per-output queue that should have held it — §2.7 of
-- docs/annunciators-and-sirens.md, "everything else queues" — cannot be reached
-- through a door that is shut before the adapter is called. A second alert
-- during a siren was dropped, with nothing but a status string to say so.
--
-- ★ STATED PER COMMAND, NOT DERIVED. "A static command that takes arguments
-- cannot be judged by its state alone" would be a correct rule for Play and a
-- wrong one for a LockDoor that takes a PIN. What a command IS belongs in the
-- catalog beside everything else a command declares.
--
-- Default 0: every command that exists today sets a state and nothing more, so
-- the existing behaviour is the default and a forgotten row costs a skipped
-- duplicate rather than an unexpected second act.

ALTER TABLE cluster_command_dict
    ADD COLUMN is_repeatable integer DEFAULT 0 NOT NULL;

-- The two Play commands. Both annunciator protocols, because a mixed group
-- sends one command to every member and a rule that held on one speaker and not
-- the other would be worse than no rule.
UPDATE cluster_command_dict
   SET is_repeatable = 1
 WHERE cluster_id = 6
   AND name       = 'Play'
   AND protocol IN ('Local', 'YoLink');
