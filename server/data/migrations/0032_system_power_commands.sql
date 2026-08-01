-- ============================================================================
-- 0032 — authorise the three system power commands
-- ============================================================================
-- system.restart  — restart the RapidFyer server process
-- system.reboot   — reboot the machine
-- system.shutdown — power the machine off
--
-- Without these rows the buttons do not merely fail, they never appear.
-- Unlisted commands fall back to _DEFAULT_CAP in Authz.js, which fails closed
-- to system.admin — correct, and invisible: allowedCommands() omits any command
-- with no policy row, so canRun() is false for EVERY role including dev, and
-- the UI hides a feature that is in fact installed and working. Commands.js
-- auditPolicy() warns about exactly this at boot. A new command is not shipped
-- until its row is.
--
-- All three take system.admin, matching the rest of the Server Config page.
-- They are separate rows and not one 'system.power' because the capability is
-- the only lever an operator has for telling them apart: a role that may
-- restart the server after a settings change is not automatically a role that
-- may switch the house off. Splitting later would mean re-granting; splitting
-- now costs two extra rows.
--
-- Guarded inserts — migrations have to be safe on a database where an operator
-- got there first, and re-granting a capability someone deliberately retargeted
-- would silently undo their decision.
-- ============================================================================

INSERT INTO authz_command (command, capability)
SELECT 'system.restart', 'system.admin'
 WHERE NOT EXISTS (SELECT 1 FROM authz_command WHERE command = 'system.restart');

INSERT INTO authz_command (command, capability)
SELECT 'system.reboot', 'system.admin'
 WHERE NOT EXISTS (SELECT 1 FROM authz_command WHERE command = 'system.reboot');

INSERT INTO authz_command (command, capability)
SELECT 'system.shutdown', 'system.admin'
 WHERE NOT EXISTS (SELECT 1 FROM authz_command WHERE command = 'system.shutdown');
