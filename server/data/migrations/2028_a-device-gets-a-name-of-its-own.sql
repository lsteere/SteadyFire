-- ============================================================================
-- 2028 — a device gets a name of its own                   (schema v2.28)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- `device_service.name` on a device's ONLY service changes meaning: it used to
-- hold the DEVICE's name, and from here it holds that SERVICE's name.
--
-- ⚠ THIS REWRITES ROWS, NOT CALL SITES. A single-service device had no name of
-- its own anywhere in the stack: deviceLabel() answered with its one service's
-- name, Device.setName() wrote that service's row, and AutoName derived that
-- service's name from the VENDOR identity rather than from its type
-- (serviceIdentity's `sole` flag). One string was doing duty as two names, which
-- is why the device card, the page hero and the rename box could never show the
-- device and the service as the two different things they are.
--
-- Both levels are named independently now — the device after its hardware
-- ("Eve Energy"), the service after its type ("Light") — so a name a person
-- typed on a sole service has to be told which of the two it was. It was the
-- device: it is what the card showed, what the user was looking at when they
-- typed it, and nobody has ever been offered a place to name a sole service.
-- So it moves UP to the device row, and the service is handed back to the
-- deriver.
--
-- ★ ONLY HAND-TYPED NAMES ARE TOUCHED. An auto-named service is already marked
-- "·" (migration 2027) and needs nothing done to it: the marker means the server
-- owns the text, so AutoName.refreshAll rebuilds it from the new rule on the
-- first sweep after restart — the device picks up the vendor identity, the
-- service drops to its type. Rewriting those here would be writing the same
-- answer the sweep is about to write, in a place that cannot see the indexes it
-- derives from.

-- Lift the typed name from a sole service onto its device.
UPDATE device
   SET name = (SELECT s.name FROM device_service s
                WHERE s.device_cid = device.device_cid)
 WHERE name IS NULL
   AND (SELECT COUNT(*) FROM device_service s
         WHERE s.device_cid = device.device_cid) = 1
   AND (SELECT s.name FROM device_service s
         WHERE s.device_cid = device.device_cid) NOT LIKE '·%'
   AND TRIM((SELECT s.name FROM device_service s
              WHERE s.device_cid = device.device_cid)) <> '';

-- Hand that service back to the deriver. Matching on the name equalling the
-- device's identifies exactly the rows the statement above just lifted from —
-- and it runs second, so no other row can match: every device.name was NULL
-- before this migration (the column existed but nothing ever wrote it).
--
-- A bare "·" is the same placeholder AutoName.pending() writes: correctly
-- marked, so the first sweep fills in the wording from the service's type.
UPDATE device_service
   SET name = '·'
 WHERE (SELECT COUNT(*) FROM device_service s2
         WHERE s2.device_cid = device_service.device_cid) = 1
   AND name = (SELECT d.name FROM device d
                WHERE d.device_cid = device_service.device_cid);
