-- ============================================================================
-- 0025 — cluster_dict.is_common
-- ============================================================================
-- Marks clusters that appear on many device types (Identify, Descriptor,
-- On/Off, …). The Device Catalog editor groups these into one "Common
-- Clusters" section pinned to the top of each protocol's list instead of
-- repeating their attribute rows inside every device-type card. Data-driven
-- so the grouping can be adjusted without code changes.
--
-- ADD COLUMN ... INTEGER NOT NULL DEFAULT 0 is valid on both SQLite (>= 3.35)
-- and PostgreSQL, so this is a generic migration.
-- ============================================================================

ALTER TABLE cluster_dict ADD COLUMN is_common INTEGER NOT NULL DEFAULT 0;

UPDATE cluster_dict SET is_common = 1
 WHERE protocol = 'Matter'
   AND name IN ('Identify', 'Descriptor', 'Groups', 'ScenesManagement',
                'On/Off', 'LevelControl', 'Binding');

UPDATE cluster_dict SET is_common = 1
 WHERE protocol = 'YoLink'
   AND name IN ('Wi-FiNetworkDiagnostics', 'On/Off', 'PowerSource');
