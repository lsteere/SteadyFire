-- ============================================================================
-- 3018 — an attribute the spec marks FIXED is not a watch source   (schema v3.18)
-- attribute_dict gains is_fixed: the device declares the value once and it
-- never changes while running (Matter's "F" quality). A watch on one can never
-- fire, yet the watch picker offered them — a generic switch listed
-- NumberOfPositions and MultiPressMax beside its real readings, and 186 others
-- got through the same way (every sensor's Min/MaxMeasuredValue and Tolerance,
-- a thermostat's absolute setpoint limits, WindowCovering Type, …).
--
-- suppress_watch stays a hand-curated CHOICE; this is a spec FACT, so it is a
-- separate column and the picker reads both (Dictionaries.offeredToWatches).
--
-- The list below is generated from the matter.js spec model
-- (@matter/model 0.17.6, attribute.effectiveQuality.fixed — which includes the
-- quality a cluster inherits from its base, e.g. ModeBase SupportedModes and
-- the BridgedDeviceBasicInformation fields), intersected with the rows this
-- catalog holds. YoLink has no spec behind it and stays 0.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

ALTER TABLE attribute_dict ADD COLUMN is_fixed integer NOT NULL DEFAULT 0;

UPDATE attribute_dict SET is_fixed = 1
WHERE protocol = 'Matter' AND (
      (cluster_id = 4 AND attribute_id IN (0))  -- Groups
   OR (cluster_id = 8 AND attribute_id IN (2, 3))  -- LevelControl
   OR (cluster_id = 29 AND attribute_id IN (0, 1, 2, 4, 5))  -- Descriptor
   OR (cluster_id = 31 AND attribute_id IN (2, 3, 4, 5))  -- AccessControl
   OR (cluster_id = 40 AND attribute_id IN (0, 1, 2, 3, 4, 7, 8, 9, 10, 11, 12, 13, 14, 15, 18, 19, 20, 21, 22))  -- BasicInformation
   OR (cluster_id = 43 AND attribute_id IN (1))  -- LocalizationConfiguration
   OR (cluster_id = 44 AND attribute_id IN (2))  -- TimeFormatLocalization
   OR (cluster_id = 45 AND attribute_id IN (1))  -- UnitLocalization
   OR (cluster_id = 47 AND attribute_id IN (2, 5, 7, 8, 16, 19, 20, 21, 22, 23, 24, 25))  -- PowerSource
   OR (cluster_id = 48 AND attribute_id IN (1, 3, 4))  -- GeneralCommissioning
   OR (cluster_id = 49 AND attribute_id IN (0, 2, 3, 8, 9, 10))  -- NetworkCommissioning
   OR (cluster_id = 56 AND attribute_id IN (8, 10, 11, 12))  -- TimeSynchronization
   OR (cluster_id = 57 AND attribute_id IN (1, 2, 3, 4, 7, 8, 9, 10, 11, 12, 13, 14, 15, 18, 20))  -- BridgedDeviceBasicInformation
   OR (cluster_id = 59 AND attribute_id IN (0, 2))  -- Switch
   OR (cluster_id = 62 AND attribute_id IN (2))  -- OperationalCredentials
   OR (cluster_id = 63 AND attribute_id IN (2, 3))  -- GroupKeyManagement
   OR (cluster_id = 70 AND attribute_id IN (0, 1, 2, 5, 6, 7, 9))  -- IcdManagement
   OR (cluster_id = 73 AND attribute_id IN (0))  -- OvenMode
   OR (cluster_id = 80 AND attribute_id IN (0, 1, 2))  -- ModeSelect
   OR (cluster_id = 81 AND attribute_id IN (0))  -- LaundryWasherMode
   OR (cluster_id = 82 AND attribute_id IN (0))  -- RefrigeratorAndTemperatureControlledCabinetMode
   OR (cluster_id = 84 AND attribute_id IN (0))  -- RvcRunMode
   OR (cluster_id = 85 AND attribute_id IN (0))  -- RvcCleanMode
   OR (cluster_id = 86 AND attribute_id IN (1, 2, 3))  -- TemperatureControl
   OR (cluster_id = 87 AND attribute_id IN (3))  -- RefrigeratorAlarm
   OR (cluster_id = 89 AND attribute_id IN (0))  -- DishwasherMode
   OR (cluster_id = 92 AND attribute_id IN (12))  -- SmokeCoAlarm
   OR (cluster_id = 93 AND attribute_id IN (1, 3))  -- DishwasherAlarm
   OR (cluster_id = 94 AND attribute_id IN (0))  -- MicrowaveOvenMode
   OR (cluster_id = 95 AND attribute_id IN (1, 3, 4, 5, 6, 8))  -- MicrowaveOvenControl
   OR (cluster_id = 98 AND attribute_id IN (1))  -- ScenesManagement
   OR (cluster_id = 101 AND attribute_id IN (1, 2, 3))  -- Groupcast
   OR (cluster_id = 113 AND attribute_id IN (1, 5))  -- HepaFilterMonitoring
   OR (cluster_id = 114 AND attribute_id IN (1, 5))  -- ActivatedCarbonFilterMonitoring
   OR (cluster_id = 121 AND attribute_id IN (1, 5))  -- WaterTankLevelMonitoring
   OR (cluster_id = 128 AND attribute_id IN (1, 2, 6))  -- BooleanStateConfiguration
   OR (cluster_id = 129 AND attribute_id IN (10))  -- ValveConfigurationAndControl
   OR (cluster_id = 144 AND attribute_id IN (1, 2))  -- ElectricalPowerMeasurement
   OR (cluster_id = 145 AND attribute_id IN (0))  -- ElectricalEnergyMeasurement
   OR (cluster_id = 148 AND attribute_id IN (0))  -- WaterHeaterManagement
   OR (cluster_id = 152 AND attribute_id IN (0, 1))  -- DeviceEnergyManagement
   OR (cluster_id = 155 AND attribute_id IN (0, 2, 3))  -- EnergyPreference
   OR (cluster_id = 156 AND attribute_id IN (0))  -- PowerTopology
   OR (cluster_id = 157 AND attribute_id IN (0))  -- EnergyEvseMode
   OR (cluster_id = 158 AND attribute_id IN (0))  -- WaterHeaterMode
   OR (cluster_id = 159 AND attribute_id IN (0))  -- DeviceEnergyManagementMode
   OR (cluster_id = 257 AND attribute_id IN (17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 38, 130, 131, 133, 134, 135, 136))  -- DoorLock
   OR (cluster_id = 258 AND attribute_id IN (0, 13))  -- WindowCovering
   OR (cluster_id = 260 AND attribute_id IN (5))  -- ClosureControl
   OR (cluster_id = 261 AND attribute_id IN (2, 3, 4, 7, 8, 9, 10, 11))  -- ClosureDimension
   OR (cluster_id = 512 AND attribute_id IN (0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12))  -- PumpConfigurationAndControl
   OR (cluster_id = 513 AND attribute_id IN (3, 4, 5, 6, 72, 73, 74, 75, 76, 77, 83))  -- Thermostat
   OR (cluster_id = 514 AND attribute_id IN (1, 4, 7, 9))  -- FanControl
   OR (cluster_id = 768 AND attribute_id IN (16, 17, 18, 19, 21, 22, 23, 25, 26, 27, 32, 33, 34, 36, 37, 38, 40, 41, 42))  -- ColorControl
   OR (cluster_id = 1024 AND attribute_id IN (1, 2, 3, 4))  -- IlluminanceMeasurement
   OR (cluster_id = 1026 AND attribute_id IN (1, 2, 3))  -- TemperatureMeasurement
   OR (cluster_id = 1027 AND attribute_id IN (1, 2, 3, 17, 18, 19, 20))  -- PressureMeasurement
   OR (cluster_id = 1028 AND attribute_id IN (1, 2, 3))  -- FlowMeasurement
   OR (cluster_id = 1029 AND attribute_id IN (1, 2, 3))  -- RelativeHumidityMeasurement
   OR (cluster_id = 1030 AND attribute_id IN (1, 2, 4))  -- OccupancySensing
   OR (cluster_id = 1036 AND attribute_id IN (1, 2, 7, 8, 9))  -- CarbonMonoxideConcentrationMeasurement
   OR (cluster_id = 1037 AND attribute_id IN (1, 2, 7, 8, 9))  -- CarbonDioxideConcentrationMeasurement
   OR (cluster_id = 1043 AND attribute_id IN (1, 2, 7, 8, 9))  -- NitrogenDioxideConcentrationMeasurement
   OR (cluster_id = 1045 AND attribute_id IN (1, 2, 7, 8, 9))  -- OzoneConcentrationMeasurement
   OR (cluster_id = 1066 AND attribute_id IN (1, 2, 7, 8, 9))  -- Pm25ConcentrationMeasurement
   OR (cluster_id = 1067 AND attribute_id IN (1, 2, 7, 8, 9))  -- FormaldehydeConcentrationMeasurement
   OR (cluster_id = 1068 AND attribute_id IN (1, 2, 7, 8, 9))  -- Pm1ConcentrationMeasurement
   OR (cluster_id = 1069 AND attribute_id IN (1, 2, 7, 8, 9))  -- Pm10ConcentrationMeasurement
   OR (cluster_id = 1070 AND attribute_id IN (1, 2, 7, 8, 9))  -- TotalVolatileOrganicCompoundsConcentrationMeasurement
   OR (cluster_id = 1071 AND attribute_id IN (1, 2, 7, 8, 9))  -- RadonConcentrationMeasurement
   OR (cluster_id = 1072 AND attribute_id IN (0))  -- SoilMeasurement
   OR (cluster_id = 1073 AND attribute_id IN (10))  -- AmbientContextSensing
   OR (cluster_id = 1106 AND attribute_id IN (2))  -- ThreadBorderRouterManagement
   OR (cluster_id = 1107 AND attribute_id IN (2))  -- ThreadNetworkDirectory
   OR (cluster_id = 1283 AND attribute_id IN (0, 1))  -- WakeOnLan
   OR (cluster_id = 1293 AND attribute_id IN (0, 1, 2, 3, 4, 6, 7))  -- ApplicationBasic
   OR (cluster_id = 1360 AND attribute_id IN (0, 1, 4, 6))  -- ZoneManagement
   OR (cluster_id = 1361 AND attribute_id IN (0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 14))  -- CameraAvStreamManagement
   OR (cluster_id = 1362 AND attribute_id IN (1))  -- CameraAvSettingsUserLevelManagement
   OR (cluster_id = 1365 AND attribute_id IN (0))  -- PushAvStreamTransport
   OR (cluster_id = 2049 AND attribute_id IN (0, 2))  -- TlsCertificateManagement
   OR (cluster_id = 2050 AND attribute_id IN (0))  -- TlsClientManagement
   OR (cluster_id = 0 AND attribute_id IN (65528, 65529, 65530, 65531, 65532, 65533))  -- globals: command/event/attribute lists, FeatureMap, ClusterRevision
);
