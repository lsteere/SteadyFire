-- ============================================================================
-- 0030 — Bluetooth adapter command moved to the system namespace
-- ============================================================================
-- Selecting the host BLE adapter is a host-radio setting, not a Matter one
-- (matterjs-server is merely the current consumer). The command was renamed
-- matter.setBtAdapter → system.setBtAdapter; re-point its authz policy row so
-- no orphan mapping is left behind. It keeps the same required capability
-- (system.admin), which is also the fail-closed default for unlisted commands.
--
-- Plain UPDATE — generic across SQLite and PostgreSQL.
-- ============================================================================

UPDATE authz_command
   SET command = 'system.setBtAdapter'
 WHERE command = 'matter.setBtAdapter';
