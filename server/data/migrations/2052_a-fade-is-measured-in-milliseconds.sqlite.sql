-- ============================================================================
-- 2052 — a fade is measured in milliseconds                 (schema v2.52)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- Routine steps could not set a transition time. The argument was hidden in the
-- editor (tenths of a second is not a thing to put in front of a person) and
-- written as a flat 0, so every colour and brightness step snapped instead of
-- fading. Matter.reviseArgList now offers it as `transition_ms` — the SAME
-- protocol-neutral field a curve already fades a lamp with and every
-- interactive slider already sends as AT_ONCE — and the adapter renders the
-- tenths at the wire.
--
-- ★ THE MEANING OF A STORED FIELD CHANGED, SO THE ROWS MOVE. The steps written
-- before this hold {"TransitionTime": 0}, in tenths; nothing reads that name
-- any more. Rewriting the rows is the whole job — no call site keeps a branch
-- for the old spelling, which is what would have made this a permanent second
-- shape in the database instead of a migration.
--
-- x100 because the units invert direction: tenths of a second to milliseconds.
UPDATE routine_action
   SET params = json_remove(
                    json_set(params, '$.transition_ms',
                             json_extract(params, '$.TransitionTime') * 100),
                    '$.TransitionTime')
 WHERE action_type = 'command'
   AND params IS NOT NULL
   AND json_valid(params)
   AND json_extract(params, '$.TransitionTime') IS NOT NULL;
