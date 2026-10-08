-- ============================================================================
-- 3040 — a kit is one service; a calculated reading lives on a service or a kit
-- (schema v3.40)   design/Ranges_Design.md §5.1, §5.5, phase 2e.
--
-- A kit stops being a card holding its members' cards and becomes ONE virtual
-- service surfacing its members' readings, events and controls. Its attributes
-- are REFERENCES to member cids; nothing here copies a value.
--
--   kit_member.label        what this member is called inside the kit, when two
--                           members carry the same reading (air temperature and
--                           a pipe probe). NULL = the member service's own name.
--   kit.look_like_protocol  the device type whose artwork and image rules the
--   kit.look_like_type_id   kit wears. NULL = the headline member's type.
--   kit.headline_cid        the reading the card shows first: an attribute cid
--                           or a calculated reading's cid. NULL = the first
--                           member's headline.
--
-- ONE KIT PER SERVICE: a member's card is absorbed into its kit, so a service in
-- two kits would have two homes. Checked on the live installs before writing
-- this (dev: no kits; remote: three kits, no service in two).
--
-- A calculated reading's host becomes a SERVICE or a KIT, never a device: a
-- device does not read, its services do, and device-hosting let one reading
-- span two services as a composition nobody chose. The device-hosted readings
-- are deleted (two, both on the dev box, both spanning the crawl-space sensor's
-- two services); they are re-made on a kit, and the history backfill restores
-- their charts. Their telemetry stays, as a deleted reading's always does.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

ALTER TABLE kit_member ADD COLUMN label text;

ALTER TABLE kit ADD COLUMN look_like_protocol text;
ALTER TABLE kit ADD COLUMN look_like_type_id  integer;
ALTER TABLE kit ADD COLUMN headline_cid       text;

CREATE UNIQUE INDEX kit_member_endpoint_unique ON kit_member (endpoint_cid);

DELETE FROM range_attach
 WHERE value_cid IN (SELECT calc_cid FROM calc_reading WHERE host_cid LIKE 'Device.%');
DELETE FROM calc_input
 WHERE calc_cid  IN (SELECT calc_cid FROM calc_reading WHERE host_cid LIKE 'Device.%');
DELETE FROM calc_reading WHERE host_cid LIKE 'Device.%';
