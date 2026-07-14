-- On/Off cluster (6)
UPDATE cluster_command_dict SET result_attribute_id = 0, result_type = 'static',   result_value = 'true'  WHERE protocol = 'Matter' AND cluster_id = 6 AND name = 'On';
UPDATE cluster_command_dict SET result_attribute_id = 0, result_type = 'static',   result_value = 'false' WHERE protocol = 'Matter' AND cluster_id = 6 AND name = 'Off';
UPDATE cluster_command_dict SET result_attribute_id = 0, result_type = 'inverted', result_value = NULL    WHERE protocol = 'Matter' AND cluster_id = 6 AND name = 'Toggle';

-- Level Control cluster (8)
UPDATE cluster_command_dict SET result_attribute_id = 0, result_type = 'from_param', result_value = 'level' WHERE protocol = 'Matter' AND cluster_id = 8 AND name = 'MoveToLevel';

-- Lock cluster (257)
UPDATE cluster_command_dict SET result_attribute_id = 0, result_type = 'static', result_value = '1' WHERE protocol = 'Matter' AND cluster_id = 257 AND name = 'LockDoor';
UPDATE cluster_command_dict SET result_attribute_id = 0, result_type = 'static', result_value = '2' WHERE protocol = 'Matter' AND cluster_id = 257 AND name = 'UnlockDoor';

-- Thermostat cluster (513)
UPDATE cluster_command_dict SET result_attribute_id = 28, result_type = 'from_param', result_value = 'mode' WHERE protocol = 'Matter' AND cluster_id = 513 AND name = 'SetSystemMode';

-- ============================================================================
-- Migration: add missing Color Control (cluster 768 / 0x0300) attribute rows
-- ============================================================================
-- Attributes added:
--   16385 (0x4001)  RemainingTime              — time left in current transition
--   16394 (0x400A)  ColorCapabilities          — bitmap of supported color modes
--   16395 (0x400B)  ColorTempPhysicalMinMireds — hardware minimum color temp
--   16396 (0x400C)  ColorTempPhysicalMaxMireds — hardware maximum color temp
--
-- Source: Matter Application Cluster Specification 1.2, section 3.2 (Color Control)
--
-- NOTE: ColorCapabilities (16394) uses value_category='mapped' because it is a
-- bitmap (ColorCapabilitiesBitmap). For it to resolve correctly at runtime,
-- you will also need:
--   • A row in cluster_type_dict for type='ColorCapabilitiesBitmap', type_kind='bitmap'
--   • Rows in cluster_adapter_dict for each bit mask (1, 2, 4, 8, 16) and the
--     zero row (inbound_value='0', internal_value='None')
-- ============================================================================

INSERT INTO attribute_dict
    (protocol, cluster_id, attribute_id, system_name,         name,         type,                    value_category, conversion_type, multiplier, precision, unit,  is_writable, suppress_automation)
VALUES
    -- RemainingTime: uint16, tenths of a second, read-only.
    -- Displayed as seconds (e.g. "1.5s"). Not useful for routine triggers.
    ('Matter',  768,        16385,        'RemainingTime',      'RemainingTime',  NULL,                    'numeric',       'linear',         0.1,        1,         's',   0,           1),

    -- ColorCapabilities: bitmap16, read-only.
    -- Bits: 0=HueSaturation, 1=EnhancedHue, 2=ColorLoop, 3=XY, 4=ColorTemperature
    -- Requires matching cluster_type_dict and cluster_adapter_dict rows (see above).
    ('Matter',  768,        16394,        'ColorCapabilities',    'ColorCapabilities', 'ColorCapabilitiesBitmap', 'mapped',       NULL,             NULL,       NULL,      NULL,  0,           1),

    -- ColorTempPhysicalMinMireds: uint16 in mireds, read-only.
    -- The minimum color temperature the hardware can produce.
    -- Displayed in Kelvin via the existing color_temp conversion (1,000,000 / mireds).
    ('Matter',  768,        16395,        'ColorTempPhysicalMinMireds', 'ColorTempPhysicalMinMireds', NULL,              'numeric',       'color_temp',     NULL,       0,         NULL,  0,           1),

    -- ColorTempPhysicalMaxMireds: uint16 in mireds, read-only.
    -- The maximum color temperature the hardware can produce.
    -- Displayed in Kelvin via the existing color_temp conversion (1,000,000 / mireds).
    ('Matter',  768,        16396,        'ColorTempPhysicalMaxMireds', 'ColorTempPhysicalMaxMireds', NULL,              'numeric',       'color_temp',     NULL,       0,         NULL,  0,           1)

ON CONFLICT (protocol, cluster_id, attribute_id) DO NOTHING;

-- ============================================================================
-- Migration: add ColorCapabilities bitmap support for Color Control (cluster 768)
-- ============================================================================
-- Attribute 16394 (0x400A) ColorCapabilities is a bitmap16.
-- Three things are needed for it to resolve correctly at runtime:
--
--   1. cluster_type_def_dict — tells ValueResolver this type is a bitmap
--      (not an enum), which routes it to _resolveBitmap() instead of the
--      direct single-row inbound_value lookup.
--
--   2. cluster_adapter_dict — one row per bit mask, plus the zero row.
--      inbound_value is the mask as a string ('1', '2', '4', '8', '16').
--      The zero row (inbound_value='0') is returned when no bits are set.
--
-- Bit definitions (Matter spec 1.2, section 3.2, ColorCapabilitiesBitmap):
--   Bit 0  (mask  1)  HueSaturation
--   Bit 1  (mask  2)  EnhancedHue
--   Bit 2  (mask  4)  ColorLoop
--   Bit 3  (mask  8)  XY
--   Bit 4  (mask 16)  ColorTemperature
-- ============================================================================


-- ── 1. cluster_type_def_dict ─────────────────────────────────────────────────

INSERT INTO cluster_type_def_dict
    (protocol, cluster_id, type,                      type_kind)
VALUES
    ('Matter', 768,        'ColorCapabilitiesBitmap', 'bitmap')

ON CONFLICT (protocol, cluster_id, type) DO NOTHING;


-- ── 2. cluster_adapter_dict ──────────────────────────────────────────────────
-- endpoint_type_id = 0  →  generic row (applies to all device types)
-- hot_value = NULL      →  capability flags have no hot/cold concept

INSERT INTO cluster_adapter_dict
    (protocol, cluster_id, attribute_id, inbound_value, internal_value,    hot_value, endpoint_type_id)
VALUES
    -- Zero row: returned when no capability bits are set
    ('Matter', 768,        16394,        '0',           'None',             NULL,      0),

    -- Individual capability bit rows
    ('Matter', 768,        16394,        '1',           'HueSaturation',    NULL,      0),
    ('Matter', 768,        16394,        '2',           'EnhancedHue',      NULL,      0),
    ('Matter', 768,        16394,        '4',           'ColorLoop',        NULL,      0),
    ('Matter', 768,        16394,        '8',           'XY',               NULL,      0),
    ('Matter', 768,        16394,        '16',          'ColorTemperature', NULL,      0)

ON CONFLICT (protocol, cluster_id, attribute_id, inbound_value, endpoint_type_id) DO NOTHING;


-- ============================================================================
-- Migration: add missing Color Control (cluster 768 / 0x0300) command rows
-- ============================================================================
-- Commands added:
--   71  (0x47)  StopMoveStep          — halts any in-progress Move or Step command
--   75  (0x4B)  MoveColorTemperature  — moves color temperature at a continuous rate
--   76  (0x4C)  StepColorTemperature  — steps color temperature by a fixed amount
--
-- Source: Matter Application Cluster Specification 1.2, section 3.2 (Color Control)
--
-- Notes:
--   • direction = 'client'  — these are commands sent by a controller to a device
--   • StopMoveStep has no required_feature — it stops commands for any color mode
--   • MoveColorTemperature and StepColorTemperature require the CT (ColorTemperature)
--     feature, matching the code value in cluster_bit_dict for this cluster
-- ============================================================================

INSERT INTO cluster_command_dict
    (protocol, cluster_id, command_id, system_name,   name,           direction, is_provisional, suppress_automation, required_feature, description)
VALUES
    ('Matter', 768,        71,         'StopMoveStep',      'StopMoveStep',    'client',  0,              0,                   NULL,             'Stops any in-progress Move or Step color command'),
    ('Matter', 768,        75,         'MoveColorTemperature', 'MoveColorTemperature',  'client',  0,              0,                   'CT',             'Moves color temperature at a continuous rate'),
    ('Matter', 768,        76,         'StepColorTemperature',  'StepColorTemperature', 'client',  0,              0,                   'CT',             'Steps color temperature by a fixed amount')

ON CONFLICT (protocol, cluster_id, command_id) DO NOTHING;


-- ============================================================================
-- Migration: cluster_command_arg_dict rows for new Color Control commands
-- ============================================================================
-- Covers commands 75 (MoveColorTemperature) and 76 (StepColorTemperature).
-- Command 71 (StopMoveStep) takes no parameters — no rows needed.
--
-- Source: Matter Application Cluster Specification 1.2, section 3.2
--
-- Type notes:
--   • MoveModeEnum and StepModeEnum are enums — they will render as dropdowns
--     only if matching rows exist in cluster_type_def_dict (type_kind='enum')
--     and cluster_type_value_dict. If those rows are absent the args will be
--     suppressed in the UI; add them as a follow-up if needed.
--   • int16u args (Rate, StepSize, TransitionTime, mireds bounds) render as
--     integer inputs via the _ARG_PRIMITIVE_MAP — no extra table rows needed.
--   • ColorTemperatureMinimumMireds / ColorTemperatureMaximumMireds accept 0
--     as "use the hardware limit" (attr 16395 / 16396), so min_value = 0.
-- ============================================================================


-- ── Command 75: MoveColorTemperature ─────────────────────────────────────────

INSERT INTO cluster_command_arg_dict
    (protocol, cluster_id, command_id, argument_id, name,                          type,           is_optional, is_nullable, min_value, max_value)
VALUES
    -- Move direction: Stop=0, Up=1, Down=3
    ('Matter', 768,        75,         0,           'MoveMode',                    'MoveModeEnum', 0,           0,           NULL,      NULL),
    -- Rate in mireds per second; 0 = stop any in-progress move
    ('Matter', 768,        75,         1,           'Rate',                        'int16u',       0,           0,           0,         65534),
    -- Lower bound for the move (0 = use ColorTempPhysicalMinMireds)
    ('Matter', 768,        75,         2,           'ColorTemperatureMinimumMireds', 'int16u',     0,           0,           0,         65279),
    -- Upper bound for the move (0 = use ColorTempPhysicalMaxMireds)
    ('Matter', 768,        75,         3,           'ColorTemperatureMaximumMireds', 'int16u',     0,           0,           0,         65279)

ON CONFLICT (protocol, cluster_id, command_id, argument_id) DO NOTHING;


-- ── Command 76: StepColorTemperature ─────────────────────────────────────────

INSERT INTO cluster_command_arg_dict
    (protocol, cluster_id, command_id, argument_id, name,                          type,           is_optional, is_nullable, min_value, max_value)
VALUES
    -- Step direction: Up=1, Down=3 (no Stop value for step commands)
    ('Matter', 768,        76,         0,           'StepMode',                    'StepModeEnum', 0,           0,           NULL,      NULL),
    -- Number of mireds to step
    ('Matter', 768,        76,         1,           'StepSize',                    'int16u',       0,           0,           0,         65534),
    -- Transition time in 1/10ths of a second
    ('Matter', 768,        76,         2,           'TransitionTime',              'int16u',       0,           0,           0,         65534),
    -- Lower bound clamp for the step (0 = use ColorTempPhysicalMinMireds)
    ('Matter', 768,        76,         3,           'ColorTemperatureMinimumMireds', 'int16u',     0,           0,           0,         65279),
    -- Upper bound clamp for the step (0 = use ColorTempPhysicalMaxMireds)
    ('Matter', 768,        76,         4,           'ColorTemperatureMaximumMireds', 'int16u',     0,           0,           0,         65279)

ON CONFLICT (protocol, cluster_id, command_id, argument_id) DO NOTHING;




