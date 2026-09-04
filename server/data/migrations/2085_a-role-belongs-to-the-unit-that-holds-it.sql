-- ============================================================================
-- 2085 — a role belongs to the unit that holds it          (schema v2.85)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- Replace is removed. A device's configuration can no longer be moved onto
-- DIFFERENT hardware; the only remap left is Re-pair, where the same physical
-- unit comes back from a factory reset under a new node id.
--
-- Re-pair is untouched by this, and every part it shares stays: the identity
-- match, the block/clear split the registry declares as `on_remap` (renamed
-- from `on_swap` in the same change), the clear-then-rewrite ordering, and the
-- unpair-last rule that stops a ghost appearing at the next sync.
--
-- `node.remapCandidates` was the picker's question — "which spare hardware
-- could take this role over" — and it is the one command with nothing left to
-- ask. It arrived one migration ago in 2084; a re-pair never used it, because
-- a re-pair's two node cids come from the unit's own identity rather than from
-- a list the user chooses out of.

DELETE FROM "authz_command" WHERE "command" = 'node.remapCandidates';
