-- ============================================================================
-- 2054 — a cluster event can be worth recording                (schema v2.54)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- Protocol CLUSTER EVENTS have been arriving since the day the first device was
-- paired and have been dropped on the floor: ProtocolAdapter.dispatchEvent's
-- 'node_event' case logged a line and `break`s. This migration adds the one
-- piece of catalog the routing needs — permission to write the row.

-- ★ WHY THIS MIRRORS attribute_dict.log_changes RATHER THAN INVENTING A FLAG.
-- attribute_dict already answers "does a change to this belong in the audit
-- log", and an event asks exactly the same question of exactly the same table.
-- Same name, same meaning, same default posture. A reader who knows one knows
-- the other, and nothing has to learn a second vocabulary.
--
-- ★ WHY NOT REUSE cluster_event_dict.priority, WHICH ALREADY EXISTS. Because it
-- answers a different question: priority is MATTER'S OWN storage-and-reporting
-- semantics (a device's event log evicts 'info' before 'critical'), a statement
-- about what the DEVICE does with the record. Whether WE keep an audit row is
-- our policy, not the device's, and the two disagree in practice — every
-- diagnostic ConnectionStatus below is 'info' while DoorLockAlarm is 'critical',
-- yet the ones we want are split across both. One flag, one question.

ALTER TABLE cluster_event_dict ADD COLUMN log_changes integer NOT NULL DEFAULT 0;

-- ★ DEFAULT 0 IS THE LOAD-BEARING PART, not a placeholder. 136 event types are
-- seeded and most are transport diagnostics that MUST NOT be audited: measured
-- 2026-08-22, ~59 of 77 non-lock payloads in a week arrived in just two bursts,
-- each seconds after a network recovery, because a device replays its STORED
-- event log when contact resumes. Their own `timestamp` field is unusable
-- (timestamp_type says EpochTime on all 127 payloads, yet the values decode to
-- 1970), so arrival time is the only clock available and it says "when we
-- reconnected", not when the thing happened. Writing those as audit rows would
-- date every one of them wrongly. Opt IN, never opt out.

-- The door lock is the one device whose events are demonstrably LIVE: 46
-- LockOperation events over the same week, every one an isolated arrival landing
-- within 8ms of the LockState attribute report it explains, 46/46 matched with
-- none unmatched in either direction. These carry what no attribute does — HOW
-- the lock was operated (thumbturn vs fingerprint vs keypad vs app), whether an
-- attempt FAILED and why, tamper and forced-entry alarms, and changes to the
-- lock's own credential table.
UPDATE cluster_event_dict SET log_changes = 1
 WHERE cluster_id = 257
   AND name IN ('LockOperation', 'LockOperationError', 'DoorLockAlarm',
                'DoorStateChange', 'LockUserChange');
