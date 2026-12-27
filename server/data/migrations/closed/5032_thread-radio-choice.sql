-- ============================================================================
-- 5032 — The Thread radio is chosen in the app                (schema v5.32)
-- Hand-written migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- The Thread card's Radio row (design/Network_Radio_Design.md D5, D10).
--
-- thread_radio_service_dict  what the server browses the LAN for to find
--   network Thread radios, and which TXT key in an announcement is the radio's
--   identity (D10: DATA, not code — another maker announcing under its own
--   type, or naming its serial differently, is a new row). Loaded at start-up
--   (Dictionaries.threadRadioServices). The bridge is given the chosen radio's
--   own row as arguments, so it never reads the database.
--
-- network.getRadios  the radios that can be chosen: read, like network.getAll
-- network.setRadio   choose one: it restarts the border router, so admin's

CREATE TABLE thread_radio_service_dict (
    -- A DNS-SD service type, e.g. _zigbee-coordinator._tcp (no .local).
    service      text    NOT NULL,
    -- The TXT key unique to each radio. Its value is the radio's identity.
    identity_key text    NOT NULL,
    -- Browse order, and the order candidates are listed in.
    sort         integer NOT NULL DEFAULT 0,
    CONSTRAINT thread_radio_service_dict_pkey PRIMARY KEY (service)
);

-- Home Assistant's discovery type for network coordinators; its rule says
-- serial_number is unique per device. A Zigbee coordinator announces the same
-- type, so a candidate is never asked anything until a person picks it (Q9).
INSERT INTO thread_radio_service_dict (service, identity_key, sort)
VALUES ('_zigbee-coordinator._tcp', 'serial_number', 1);

INSERT INTO authz_command (command, capability) VALUES ('network.getRadios', 'read')         ON CONFLICT DO NOTHING;
INSERT INTO authz_command (command, capability) VALUES ('network.setRadio',  'system.admin') ON CONFLICT DO NOTHING;
