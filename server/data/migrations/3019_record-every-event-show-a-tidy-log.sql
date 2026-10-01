-- ============================================================================
-- 3019 — record every device event; the Event Viewer shows a tidy log by
--        default and everything on request                     (schema v3.19)
--
-- WHAT WAS WRONG. log_changes defaulted to ON for attributes (1,080 of 1,104
-- Matter rows) and OFF for events (every Matter cluster but DoorLock and OTA).
-- A generic switch's press therefore logged only CurrentPosition 0 → 1 → 0 —
-- never WHICH press — and a watch fired by LongPress had no cause row to hang
-- its chain from. Meanwhile Thread packet counters and a firmware download's
-- percentage filled the log.
--
-- THE SPLIT. Recording and SHOWING are two questions:
--   · log_changes      — is this written to event_log? Every event now is, so
--                        every event-fired watch has its cause row. Nothing that
--                        was recorded stops being recorded: it is all there for
--                        debugging.
--   · hide_by_default  — is this row left out of the Event Viewer's TIDY view?
--                        "Show all data" in the viewer brings it back. Read by
--                        the Event Viewer's query and nothing else — not
--                        logging, not watches, not notifications.
--
-- Hidden here: diagnostics counters and plumbing (Thread/WiFi/Ethernet/software
-- diagnostics, uptime, firmware-transfer progress), a switch's by-products
-- (CurrentPosition, InitialPress, LongRelease, MultiPressOngoing), and ECHO
-- events — an event that only repeats an attribute already shown (contact
-- StateChange beside StateValue, the Thermostat's …Change events, the smoke
-- alarm's events beside its state attributes). The attribute stays visible, not
-- the event: it is recorded whether or not a device sends the event.
--
-- Both flags are editable in the Device Catalog.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

ALTER TABLE attribute_dict     ADD COLUMN hide_by_default integer NOT NULL DEFAULT 0;
ALTER TABLE cluster_event_dict ADD COLUMN hide_by_default integer NOT NULL DEFAULT 0;

-- Every event is recorded.
UPDATE cluster_event_dict SET log_changes = 1;

-- ── Attributes left out of the tidy view ────────────────────────────────────
UPDATE attribute_dict SET hide_by_default = 1
WHERE protocol = 'Matter' AND (
      cluster_id IN (52, 53, 54, 55)                                  -- Software / Thread / WiFi / Ethernet diagnostics
   OR (cluster_id = 51 AND attribute_id IN (0, 1, 2, 3, 4, 8, 10))    -- GeneralDiagnostics, all but the three fault lists
   OR (cluster_id = 42 AND attribute_id IN (0, 1, 3))                 -- OTA: providers, UpdatePossible, UpdateStateProgress
   OR (cluster_id = 59 AND attribute_id = 1)                          -- Switch CurrentPosition: a by-product of the press events
);

-- ── Events left out of the tidy view ────────────────────────────────────────
UPDATE cluster_event_dict SET hide_by_default = 1
WHERE protocol = 'Matter' AND (
      cluster_id IN (47, 53, 54, 56, 92, 101, 513)                    -- PowerSource faults, Thread, WiFi, TimeSync, SmokeCOAlarm, Groupcast, Thermostat: all echo an attribute or are plumbing
   OR (cluster_id = 59   AND name IN ('InitialPress', 'LongRelease', 'MultiPressOngoing'))
   OR (cluster_id = 40   AND name IN ('StartUp', 'ShutDown', 'ReachableChanged'))   -- a restart is told by GeneralDiagnostics BootReason
   OR (cluster_id = 57   AND name = 'ReachableChanged')
   OR (cluster_id = 51   AND name IN ('HardwareFaultChange', 'RadioFaultChange', 'NetworkFaultChange'))
   OR (cluster_id = 52   AND name = 'SoftwareFault')
   OR (cluster_id = 42   AND name = 'StateTransition')
   OR (cluster_id = 69   AND name = 'StateChange')
   OR (cluster_id = 1030 AND name = 'OccupancyChanged')
   OR (cluster_id = 128  AND name IN ('AlarmsStateChanged', 'SensorFault'))
   OR (cluster_id = 129  AND name IN ('ValveStateChanged', 'ValveFault'))
   OR (cluster_id = 148  AND name IN ('BoostStarted', 'BoostEnded'))
   OR (cluster_id IN (72, 96, 97) AND name = 'OperationalError')
   OR (cluster_id IN (144, 145))                                      -- electrical measurement periods
   OR (cluster_id = 257  AND name = 'DoorStateChange')
   OR (cluster_id = 1286 AND name = 'StateChanged')
);
