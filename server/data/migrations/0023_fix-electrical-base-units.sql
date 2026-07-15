-- ============================================================================
-- 0023 — Fix electrical unit labels to match the applied multiplier
-- ============================================================================
-- The Electrical Power Measurement attributes (Matter cluster 144) — Voltage,
-- ActiveCurrent, ActivePower, and their RMS/reactive/apparent kin, plus the
-- Device Energy Management charge-current/power limits (clusters 152/153) —
-- carry `multiplier = 0.001`, which ValueResolver applies before a value is
-- stored or displayed. So a raw 120000 mV is stored/shown as 120 (base units).
--
-- But the `unit` column still held the RAW, pre-multiplier label ('mV', 'mW',
-- 'mA', …). The two disagreed: ValueResolver's display_name glued the scaled
-- value to the raw unit, yielding wrong strings like "120.000mV" (that reading
-- is 120 V), and the telemetry chart had no correct unit to show at all.
--
-- Fix the DATA at the source: strip the milli- prefix so the unit matches the
-- 0.001 scaling. Guarded by `multiplier = 0.001` so any row that stores a raw
-- milli value (multiplier 1 — e.g. Frequency's 'mHz') is left untouched.
-- Generic UPDATEs, valid on SQLite and PostgreSQL alike.
-- ============================================================================

UPDATE attribute_dict SET unit = 'V'   WHERE unit = 'mV'   AND multiplier = 0.001;
UPDATE attribute_dict SET unit = 'A'   WHERE unit = 'mA'   AND multiplier = 0.001;
UPDATE attribute_dict SET unit = 'W'   WHERE unit = 'mW'   AND multiplier = 0.001;
UPDATE attribute_dict SET unit = 'VA'  WHERE unit = 'mVA'  AND multiplier = 0.001;
UPDATE attribute_dict SET unit = 'VAR' WHERE unit = 'mVAR' AND multiplier = 0.001;
