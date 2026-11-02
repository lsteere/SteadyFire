-- ============================================================================
-- 4009 — the server chooses its Thread network   (schema v4.9)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- The Thread card used to hold one dataset, fetched from our border router
-- with sudo ot-ctl or pasted. It now lists every network heard in the house,
-- makes one the server's (our border router follows it), and moves a device
-- left on another one without a factory reset.
--
--   network.list            what is seen, which is chosen, who is elsewhere
--   network.credentialsGet  our network's credentials — holds the network key
--   network.select          choose a network; may switch our border router
--   node.moveNetwork        move one device onto it — same tier as a firmware
--                           update: both take the device away for a while
--
-- system.otbr.datasetGet and matter.setThread are folded into the last two
-- and retired; their rows go, or the policy audit reports them every boot.

INSERT OR IGNORE INTO authz_command (command, capability) VALUES ('network.list',           'read');
INSERT OR IGNORE INTO authz_command (command, capability) VALUES ('network.credentialsGet', 'system.admin');
INSERT OR IGNORE INTO authz_command (command, capability) VALUES ('network.select',         'system.admin');
INSERT OR IGNORE INTO authz_command (command, capability) VALUES ('node.moveNetwork',       'device.manage');

DELETE FROM authz_command WHERE command IN ('system.otbr.datasetGet', 'matter.setThread');
