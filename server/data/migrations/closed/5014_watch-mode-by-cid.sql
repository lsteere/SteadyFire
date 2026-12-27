-- ============================================================================
-- 5014 — A watch's mode modifier names its mode by cid only (schema v5.14)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- The watch engine's mode check (Watch._checkModeMod) matched the active mode
-- by its cid OR its NAME. The name half is a leftover from before watch_mod
-- held one cid per row (0024): every writer since stores a mode_cid, a delete
-- probe (watchesReferencingMod) and the reference sweep only ever see cids, and
-- a row holding a name stops matching the moment the mode is renamed. The
-- engine now compares cids alone, so any row that still names a mode by its
-- name is pointed at that mode's cid here first — nothing that fires today
-- stops firing.
--
-- A row whose name matches no mode is left alone: it matched no active mode
-- before and matches none now. Where the watch already has the cid row as
-- well, the name row simply goes.

INSERT INTO watch_mod (watch_cid, modifier, ref_cid, created_at, enabled)
SELECT m.watch_cid, m.modifier, md.mode_cid, m.created_at, m.enabled
  FROM watch_mod m
  JOIN mode md ON md.name = m.ref_cid
 WHERE m.modifier = 'mode'
   AND m.ref_cid NOT LIKE 'Mode.%'
   AND NOT EXISTS (SELECT 1 FROM watch_mod x
                    WHERE x.watch_cid = m.watch_cid
                      AND x.modifier  = 'mode'
                      AND x.ref_cid   = md.mode_cid);

DELETE FROM watch_mod
 WHERE modifier = 'mode'
   AND ref_cid NOT LIKE 'Mode.%'
   AND EXISTS (SELECT 1 FROM mode md WHERE md.name = watch_mod.ref_cid);
