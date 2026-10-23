-- ============================================================================
-- 3064 — what a person may send from a control             (schema v3.64)
-- cluster.toggle and cluster.setState took ANY cluster, command and attribute
-- the caller named and sent it to the device, with only interlocks in the way.
-- Both are device.control, which every human role holds, so an ordinary
-- account could send DoorLock SetCredential (its own door code, past
-- credential.add's device.manage), AdministratorCommissioning
-- OpenCommissioningWindow (pair a lock to another controller),
-- OperationalCredentials RemoveFabric, or write any attribute at all.
--
-- `is_operable` is the allowlist: a person with device.control may send this
-- command / write this attribute. Everything else is developer-only — the
-- Device Control console (dev.tools), which exists to send anything. Enforced
-- in command/Endpoint.js through DeviceService.isOperableCommand/Attribute.
--
-- Not derived from an existing flag, because none answers it:
--   · earns_control is the curated service-page control set and has no
--     setpoints; the thermostat writes them.
--   · result_attribute_id names what a state command drives, and the colour
--     commands carry none.
--   · suppress_routine is presentation, and RemoveFabric does not carry it.
--
-- Seeded from what the app's controls actually send, measured from the client:
--   · every command that names the state it drives — On/Off/Toggle/Play,
--     LockDoor/UnlockDoor, MoveToLevel(WithOnOff), on every protocol;
--   · the two colour commands (colorControl.jsx);
--   · every writable attribute that earns a control (SystemMode, modePicker);
--   · the two occupied setpoints (_Thermostat.jsx).
--
-- Deliberately not editable in the Device Catalog: it is a permission, so
-- widening it belongs in a reviewed migration like this one, the same as the
-- authz policy's own seeding.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

ALTER TABLE cluster_command_dict ADD COLUMN is_operable integer NOT NULL DEFAULT 0;
ALTER TABLE attribute_dict       ADD COLUMN is_operable integer NOT NULL DEFAULT 0;

UPDATE cluster_command_dict SET is_operable = 1
 WHERE direction = 'client'
   AND (result_attribute_id IS NOT NULL
        OR (protocol = 'Matter' AND cluster_id = 768
            AND name IN ('MoveToColorTemperature', 'MoveToHueAndSaturation')));

UPDATE attribute_dict SET is_operable = 1
 WHERE (earns_control = 1 AND is_writable = 1)
    OR (protocol = 'Matter' AND cluster_id = 513 AND attribute_id IN (17, 18));  -- Occupied Cooling / Heating Setpoint
