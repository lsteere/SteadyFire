-- ============================================================================
-- 2048 — a color command takes the options pair   (schema v2.48)
-- Hand-written data/schema migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- Every ColorControl command carries an Options mask/override pair as its
-- trailing arguments. Three of them were imported without it:
--
--   768.71 StopMoveStep          no arguments at all — the pair IS its whole
--                                signature, so the command imported empty
--   768.75 MoveColorTemperature  args 0-3 present, pair missing
--   768.76 StepColorTemperature  args 0-4 present, pair missing
--
-- ★ WHY IT MATTERED MORE THAN A MISSING CHECKBOX. Matter.js reads the option
-- vocabulary out of these very rows at startup (_loadOptionMaps) to learn which
-- commands carry the pair, and composes the wire fields itself. A command
-- absent from that answer is sent WITHOUT the fields it is required to carry.
-- Adding the rows is therefore the entire fix: the "Apply even when off"
-- checkbox and the composed pair both appear with no code change.
--
-- Verified against the live catalog before writing: of 436 Matter commands, 65
-- have no argument rows and all but these are genuinely argument-less (On, Off,
-- Toggle, Stop, Pause, Resume, UpOrOpen). This is a three-command gap, not a
-- failed import — nothing else needs re-importing.

INSERT INTO cluster_command_arg_dict
    (protocol, cluster_id, command_id, argument_id, name, type, is_optional, is_nullable)
VALUES
    ('Matter', 768, 71, 0, 'OptionsMask',     'OptionsBitmap', 0, 0),
    ('Matter', 768, 71, 1, 'OptionsOverride', 'OptionsBitmap', 0, 0),
    ('Matter', 768, 75, 4, 'OptionsMask',     'OptionsBitmap', 0, 0),
    ('Matter', 768, 75, 5, 'OptionsOverride', 'OptionsBitmap', 0, 0),
    ('Matter', 768, 76, 5, 'OptionsMask',     'OptionsBitmap', 0, 0),
    ('Matter', 768, 76, 6, 'OptionsOverride', 'OptionsBitmap', 0, 0)
ON CONFLICT (protocol, cluster_id, command_id, argument_id) DO NOTHING;
