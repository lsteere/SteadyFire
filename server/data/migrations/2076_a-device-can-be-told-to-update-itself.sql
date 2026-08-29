-- ============================================================================
-- 2076 — a device can be told to update itself            (schema v2.76)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- Device FIRMWARE updates — the manufacturer's firmware on the device, not this
-- server's own release path. Nothing is stored: the installed version is read
-- from the device, an available one from the protocol's distribution network,
-- and progress from the device's own attributes. So this migration is only the
-- authorization rows and the two audit switches.
--
-- Commands fail CLOSED without a row here, and the boot audit in Commands.js
-- names any handler that has none.

-- node.getFirmware is `read`. It reports the installed version and whether an
-- update is presently running, entirely from indexes already in memory, and is
-- asked whenever a device page is opened — the same reasoning that made
-- node.remapOffer a read. Someone who can see the device can see what is on it.
INSERT OR IGNORE INTO "authz_command" ("command", "capability") VALUES ('node.getFirmware', 'read');

-- node.checkFirmware and node.updateFirmware are `device.manage`, the same
-- capability as node.remove and node.remap.
--
-- The check changes nothing, which is an argument for `read`, and it is not the
-- one that decides: unlike every other read in the system it leaves the house,
-- resolving against the vendor's distribution ledger over the internet. A cost
-- borne outside the fabric belongs to the people trusted with the device, not to
-- everyone who can look at it. It also has no audience among the rest: the only
-- reason to ask whether an update exists is to be able to install it.
INSERT OR IGNORE INTO "authz_command" ("command", "capability") VALUES ('node.checkFirmware',  'device.manage');
INSERT OR IGNORE INTO "authz_command" ("command", "capability") VALUES ('node.updateFirmware', 'device.manage');

-- Audit the two cluster events that MATTER, and neither of the ones that do not.
--
-- VersionApplied (42/1) is already priority 'critical' in the catalog and
-- deserves the row: a device changing its own firmware version is exactly the
-- kind of thing someone reads a timeline backwards to find, and it is the only
-- record that an update actually landed rather than merely being started.
--
-- DownloadError (42/2) is the other half of that answer. Without it a failed
-- update is indistinguishable from one that was never started — the version
-- simply stays where it was, silently.
--
-- StateTransition (42/0) is deliberately left off. It fires on every step of a
-- transfer, so auditing it would file a run of progress rows against one event
-- worth keeping. Progress is READ from the device's attributes while an update
-- runs and is not a thing to keep afterwards.
UPDATE "cluster_event_dict" SET "log_changes" = 1
 WHERE "protocol" = 'Matter' AND "cluster_id" = 42 AND "event_id" IN (1, 2);
