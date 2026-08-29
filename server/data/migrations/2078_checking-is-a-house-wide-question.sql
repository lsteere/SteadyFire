-- ============================================================================
-- 2078 — checking is a house-wide question                (schema v2.78)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- `node.checkFirmware` retires, one migration after it arrived, and the reason
-- is worth writing down rather than quietly dropping the row.
--
-- It was built for a Firmware card on every device page: check THIS device.
-- When firmware became central (App.Firmware's daily sweep, one Monitor card)
-- that card went, and the command was left with a handler, an authz row and no
-- caller anywhere — the sweep sits above it and calls the adapter directly.
--
-- ★ IT IS NOT REPLACED BY A HOUSE-WIDE COPY OF ITSELF. Checking one device
-- cannot be a product feature any more, because the answer has nowhere to live:
-- App.Firmware's map is what the card renders and what the announce-once diff
-- compares against, and a per-device check that did not write to it would show
-- a result the next poll erased. `system.firmwareSweep` runs the same pass the
-- daily timer runs, which is the only way a manual check and a scheduled one
-- can be guaranteed to mean the same thing.
--
-- Same capability it had: anyone trusted to install firmware is trusted to go
-- looking for it, and nobody else has a reason to.

DELETE FROM "authz_command" WHERE "command" = 'node.checkFirmware';

INSERT OR IGNORE INTO "authz_command" ("command", "capability") VALUES ('system.firmwareSweep', 'device.manage');
