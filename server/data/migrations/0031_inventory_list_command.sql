-- ============================================================================
-- 0031 — system.disabledList becomes system.inventoryList
-- ============================================================================
-- The System Monitor's expansion now serves three sections (Offline, Broken,
-- Disabled) behind one summary line, so a command named for one of them is a
-- word only the code knows. Renamed rather than added-alongside: there is no
-- second command, and leaving the old row would authorise a handler that no
-- longer exists.
--
-- Capability is unchanged ('read', matching system.status, which already
-- carries the counts this is the detail for — an expansion tells the user
-- nothing the summary above it did not).
--
-- UPDATE rather than DELETE + INSERT so any capability an operator retargeted
-- this row to survives the rename. Guarded on the destination not already
-- existing, because migrations must be safe on a database where someone got
-- there first.
-- ============================================================================

UPDATE authz_command
   SET command = 'system.inventoryList'
 WHERE command = 'system.disabledList'
   AND NOT EXISTS (SELECT 1 FROM authz_command WHERE command = 'system.inventoryList');

-- Fresh databases, and any where the guard above declined, still need the row.
INSERT INTO authz_command (command, capability)
SELECT 'system.inventoryList', 'read'
 WHERE NOT EXISTS (SELECT 1 FROM authz_command WHERE command = 'system.inventoryList');

-- If both rows somehow exist, the old one is dead weight pointing at a handler
-- that was deleted with this change.
DELETE FROM authz_command WHERE command = 'system.disabledList';
