-- ============================================================================
-- 2081 — a favourite names a service                       (schema v2.81)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- Device-level favourites are retired. A real device can no longer be
-- favourited; only its SERVICES can.
--
-- ★★ THE REASON IS ONE GESTURE, ONE MEANING — the same rule that took the
-- favourites' double-tap-to-run off the home tiles. A device page and a device
-- card each carried TWO stars that looked identical: one favouriting the whole
-- device, one favouriting a service. No amount of placement or labelling makes
-- two identical glyphs on one surface answer two different questions, so one of
-- them had to go. The device star is the one that goes, because the service is
-- what the user actually points at — half the devices in a house have exactly
-- one service, where the two stars were not merely confusing but literally
-- interchangeable.
--
-- ★ GROUPS AND KITS ARE UNAFFECTED and keep their container-level star. They
-- have no per-service stars to collide with (their rows are foreign members
-- rendered standalone), so the ambiguity this migration removes never existed
-- there. Their cids carry the `Group.` / `Kit.` prefixes, which is why the
-- statements below can name `Device.%` and leave them alone.
--
-- CONVERSION, not deletion: an existing device favourite is re-pointed at that
-- device's FIRST service by sort — its primary, the one the card already leads
-- with. Five of the six on the live database have exactly one service, so they
-- convert 1:1 and render an identical home card. The sixth ("Harbor": an On/Off
-- plug plus an Electrical Sensor) resolves to the plug, which is the thing the
-- user put on their home screen; fanning it out to both would silently turn one
-- favourite into two cards.
--
-- `sort` rides along untouched, so the home screen keeps its order.

-- 1. Drop any device favourite whose target service is ALREADY favourited by
--    the same user — the update below would otherwise collide with the
--    (user_id, cid) primary key. Nothing should be in this state (the old UI
--    made the two mutually exclusive), which is exactly why it must not be
--    assumed: a PK violation here would fail the whole migration at startup.
DELETE FROM "user_favorites"
 WHERE "cid" LIKE 'Device.%'
   AND EXISTS (
       SELECT 1 FROM "user_favorites" f2
        WHERE f2."user_id" = "user_favorites"."user_id"
          AND f2."cid" = (SELECT ds."endpoint_cid"
                            FROM "device_service" ds
                           WHERE ds."device_cid" = "user_favorites"."cid"
                           ORDER BY ds."sort"
                           LIMIT 1));

-- 2. Re-point the rest at the device's primary service.
UPDATE "user_favorites"
   SET "cid" = (SELECT ds."endpoint_cid"
                  FROM "device_service" ds
                 WHERE ds."device_cid" = "user_favorites"."cid"
                 ORDER BY ds."sort"
                 LIMIT 1)
 WHERE "cid" LIKE 'Device.%'
   AND EXISTS (SELECT 1 FROM "device_service" ds
                WHERE ds."device_cid" = "user_favorites"."cid");

-- 3. Anything still carrying `Device.` had no services to convert to — a
--    favourite on a device whose rows are already gone. It could never render.
DELETE FROM "user_favorites" WHERE "cid" LIKE 'Device.%';
