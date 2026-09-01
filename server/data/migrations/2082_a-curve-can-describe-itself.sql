-- ============================================================================
-- 2082 — a curve can describe itself                       (schema v2.82)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- A curve gains the description column the other self-describing records
-- already have, so AutoName can write "0% at sunrise+15m, 100% at 10:30, 50%
-- at sunset" from the rows the user just dialled in.
--
-- ★ THE COLUMN IS FOR THE DERIVED HALF. A curve's NAME stays the user's — an
-- Allow's and a Do's do too — because a name derived from three sun anchors is
-- unreadable in a picklist, which is where a curve is mostly met. The
-- description is the half that can afford to be long.
--
-- NULL, not '': a curve that existed before this migration was never described
-- and has not been handed to the server either. AutoName.pending() marks a
-- field the user hands over with '·'; NULL here means nobody has said anything
-- yet, and isAutoName treats a blank description as "the person said none".
-- Existing curves therefore keep an empty description until their next save,
-- which is the same standing every other record's optional field has.

ALTER TABLE "curve" ADD COLUMN "description" TEXT;
