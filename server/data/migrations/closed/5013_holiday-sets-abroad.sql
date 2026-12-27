-- ============================================================================
-- 5013 — Holidays: day offsets, observed days, Canada, Mexico, UK (schema v5.13)
-- Hand-written schema + data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- Two new parts of a holiday's rule (shared/DateRules.js reads both):
--
--   rule_offset_days — days added AFTER the rule finds its day. Good Friday is
--     Easter − 2, Easter Monday Easter + 1, Mothering Sunday Easter − 21, and
--     Canada's Victoria Day ("the first Monday immediately preceding May 25",
--     Holidays Act s. 4) is the last Monday of May − 7, since the last Monday
--     of May always falls on the 25th to the 31st. 0 for every existing row.
--
--   observed — the weekday off when a fixed-date holiday lands on a weekend.
--     The holiday keeps its own day; the observed day is ANOTHER day off.
--       NULL      — nothing moves (Mexico; every cultural date)
--       'nearest' — Saturday → Friday, Sunday → Monday (US, 5 U.S.C. 6103(b))
--       'next'    — the next weekday that is not already one of the set's
--                   holidays (UK substitute days; Canada Labour Code
--                   s. 193(2), "the working day immediately … following")
--     "Skip / only holidays" counts both days; a schedule anchored to a
--     holiday stays on its own day.
--
-- The US Federal fixed-date holidays gain 'nearest' — a change in what a US
-- house's "skip holidays" schedules do: they now skip the day off too (user,
-- 2026-11-23).
--
-- Eight new sets, one per region so a house switches on only the one it
-- observes (user, 2026-11-23), each checked against its official source:
-- gov.uk/bank-holidays.json (each UK nation, substitutes for 2026–2028), the
-- Canada Labour Code s. 166 (the ten general holidays), Mexico's Ley Federal
-- del Trabajo art. 74. Mexican names are in Spanish (user). Left out because
-- no rule can say them: Mexico's Transmisión del Poder Ejecutivo (October 1,
-- every six years) and one-off bank holidays (coronations, jubilees).
-- Fixed cids, the same on every install, as 5002's sets are.

ALTER TABLE special_date ADD COLUMN rule_offset_days integer NOT NULL DEFAULT 0;
ALTER TABLE special_date ADD COLUMN observed text;

UPDATE special_date SET observed = 'nearest' WHERE set_code = 'US_FEDERAL' AND rule = 'fixed';

-- One label shape for every set: country · kind.
UPDATE holiday_set SET label = 'US · Federal'  WHERE set_code = 'US_FEDERAL';
UPDATE holiday_set SET label = 'US · Cultural' WHERE set_code = 'US_CULTURAL';

INSERT INTO holiday_set (set_code, label, sort) VALUES ('CA_FEDERAL', 'Canada · Federal', 3) ON CONFLICT DO NOTHING;
INSERT INTO holiday_set (set_code, label, sort) VALUES ('CA_CULTURAL', 'Canada · Cultural', 4) ON CONFLICT DO NOTHING;
INSERT INTO holiday_set (set_code, label, sort) VALUES ('MX_FEDERAL', 'Mexico · Federal', 5) ON CONFLICT DO NOTHING;
INSERT INTO holiday_set (set_code, label, sort) VALUES ('MX_CULTURAL', 'Mexico · Cultural', 6) ON CONFLICT DO NOTHING;
INSERT INTO holiday_set (set_code, label, sort) VALUES ('UK_ENGLAND_WALES', 'UK · England & Wales', 7) ON CONFLICT DO NOTHING;
INSERT INTO holiday_set (set_code, label, sort) VALUES ('UK_SCOTLAND', 'UK · Scotland', 8) ON CONFLICT DO NOTHING;
INSERT INTO holiday_set (set_code, label, sort) VALUES ('UK_NORTHERN_IRELAND', 'UK · Northern Ireland', 9) ON CONFLICT DO NOTHING;
INSERT INTO holiday_set (set_code, label, sort) VALUES ('UK_CULTURAL', 'UK · Cultural', 10) ON CONFLICT DO NOTHING;

-- CA_FEDERAL
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8217-7276-a442-b8b66627afec', 'New Year''s Day', 'CA_FEDERAL', 'fixed', 1, 1, NULL, NULL, NULL, 0, 'next', 1, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-821e-7891-b0e0-479a9d1a2783', 'Good Friday', 'CA_FEDERAL', 'easter', NULL, NULL, NULL, NULL, NULL, -2, NULL, 2, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-821e-70fb-aee6-3cbf052fa3fa', 'Victoria Day', 'CA_FEDERAL', 'last_weekday', 5, NULL, 1, NULL, NULL, -7, NULL, 3, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-821e-7f0d-804d-1d244b0bb1c2', 'Canada Day', 'CA_FEDERAL', 'fixed', 7, 1, NULL, NULL, NULL, 0, 'next', 4, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-821e-72f5-ae9c-b7ac751cc8b4', 'Labour Day', 'CA_FEDERAL', 'nth_weekday', 9, NULL, 1, 1, NULL, 0, NULL, 5, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-821e-7abc-9e7a-15fe0105661c', 'National Day for Truth and Reconciliation', 'CA_FEDERAL', 'fixed', 9, 30, NULL, NULL, NULL, 0, 'next', 6, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-821e-7e61-bcef-a33877b1b431', 'Thanksgiving', 'CA_FEDERAL', 'nth_weekday', 10, NULL, 1, 2, NULL, 0, NULL, 7, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-821e-7ca3-8bcf-c132a5524868', 'Remembrance Day', 'CA_FEDERAL', 'fixed', 11, 11, NULL, NULL, NULL, 0, 'next', 8, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-821e-71bc-903a-cccfbf29f058', 'Christmas Day', 'CA_FEDERAL', 'fixed', 12, 25, NULL, NULL, NULL, 0, 'next', 9, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-821e-7dd9-a249-568117f280db', 'Boxing Day', 'CA_FEDERAL', 'fixed', 12, 26, NULL, NULL, NULL, 0, 'next', 10, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;

-- CA_CULTURAL
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8220-744d-aeb2-9cfbf1345024', 'Groundhog Day', 'CA_CULTURAL', 'fixed', 2, 2, NULL, NULL, NULL, 0, NULL, 1, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8220-78f5-af82-ee323b46c5cd', 'Valentine''s Day', 'CA_CULTURAL', 'fixed', 2, 14, NULL, NULL, NULL, 0, NULL, 2, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8220-7641-8586-53f7a4a16456', 'St. Patrick''s Day', 'CA_CULTURAL', 'fixed', 3, 17, NULL, NULL, NULL, 0, NULL, 3, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8220-743f-b1d0-b9af8ea07763', 'Easter', 'CA_CULTURAL', 'easter', NULL, NULL, NULL, NULL, NULL, 0, NULL, 4, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8220-72e1-82ad-109b018ad477', 'Mother''s Day', 'CA_CULTURAL', 'nth_weekday', 5, NULL, 0, 2, NULL, 0, NULL, 5, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8220-754d-98dd-b81cc3a97088', 'Father''s Day', 'CA_CULTURAL', 'nth_weekday', 6, NULL, 0, 3, NULL, 0, NULL, 6, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8220-7f80-b3db-0f5210ca3bae', 'Halloween', 'CA_CULTURAL', 'fixed', 10, 31, NULL, NULL, NULL, 0, NULL, 7, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8220-72f3-858d-14cd6871ad2d', 'Christmas Eve', 'CA_CULTURAL', 'fixed', 12, 24, NULL, NULL, NULL, 0, NULL, 8, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8220-72e1-8f92-ad1c45554f66', 'New Year''s Eve', 'CA_CULTURAL', 'fixed', 12, 31, NULL, NULL, NULL, 0, NULL, 9, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;

-- MX_FEDERAL
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8220-7001-99f9-5adc9b825a75', 'Año Nuevo', 'MX_FEDERAL', 'fixed', 1, 1, NULL, NULL, NULL, 0, NULL, 1, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8220-7727-9dcf-fbf7ba59cdfb', 'Día de la Constitución', 'MX_FEDERAL', 'nth_weekday', 2, NULL, 1, 1, NULL, 0, NULL, 2, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8220-779e-b60f-e46f2a854ad1', 'Natalicio de Benito Juárez', 'MX_FEDERAL', 'nth_weekday', 3, NULL, 1, 3, NULL, 0, NULL, 3, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8220-7844-93fb-e6f50c0ef26e', 'Día del Trabajo', 'MX_FEDERAL', 'fixed', 5, 1, NULL, NULL, NULL, 0, NULL, 4, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8220-7853-8db4-76de34cbfb77', 'Día de la Independencia', 'MX_FEDERAL', 'fixed', 9, 16, NULL, NULL, NULL, 0, NULL, 5, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8220-7aa8-9c42-f91f59f6ed80', 'Día de la Revolución', 'MX_FEDERAL', 'nth_weekday', 11, NULL, 1, 3, NULL, 0, NULL, 6, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8220-71be-93c5-d38da40a8156', 'Navidad', 'MX_FEDERAL', 'fixed', 12, 25, NULL, NULL, NULL, 0, NULL, 7, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;

-- MX_CULTURAL
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8220-7dc2-a08d-b101a343e030', 'Día de Reyes', 'MX_CULTURAL', 'fixed', 1, 6, NULL, NULL, NULL, 0, NULL, 1, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8220-7f74-85b0-575a1aece72f', 'Día de la Candelaria', 'MX_CULTURAL', 'fixed', 2, 2, NULL, NULL, NULL, 0, NULL, 2, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8220-73b3-aece-15eb26d7bf25', 'Día del Amor y la Amistad', 'MX_CULTURAL', 'fixed', 2, 14, NULL, NULL, NULL, 0, NULL, 3, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8220-794d-b829-a695d2264a3e', 'Jueves Santo', 'MX_CULTURAL', 'easter', NULL, NULL, NULL, NULL, NULL, -3, NULL, 4, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8220-7e22-8c7d-f092d22f685c', 'Viernes Santo', 'MX_CULTURAL', 'easter', NULL, NULL, NULL, NULL, NULL, -2, NULL, 5, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8220-7000-b273-0b3e908fb847', 'Día del Niño', 'MX_CULTURAL', 'fixed', 4, 30, NULL, NULL, NULL, 0, NULL, 6, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8220-7337-b9f7-ec6425b653c8', 'Día de las Madres', 'MX_CULTURAL', 'fixed', 5, 10, NULL, NULL, NULL, 0, NULL, 7, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8220-76ab-98de-2c7f1f469224', 'Día del Padre', 'MX_CULTURAL', 'nth_weekday', 6, NULL, 0, 3, NULL, 0, NULL, 8, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8220-76e1-9339-b874eaac6f63', 'Día de Todos los Santos', 'MX_CULTURAL', 'fixed', 11, 1, NULL, NULL, NULL, 0, NULL, 9, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8220-7a76-a57e-67b523e9013e', 'Día de Muertos', 'MX_CULTURAL', 'fixed', 11, 2, NULL, NULL, NULL, 0, NULL, 10, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8220-72db-81e0-619eaac9e7eb', 'Día de la Virgen de Guadalupe', 'MX_CULTURAL', 'fixed', 12, 12, NULL, NULL, NULL, 0, NULL, 11, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8220-7447-96de-513f04099f83', 'Nochebuena', 'MX_CULTURAL', 'fixed', 12, 24, NULL, NULL, NULL, 0, NULL, 12, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;

-- UK_ENGLAND_WALES
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8220-7112-9997-1c47648be196', 'New Year''s Day', 'UK_ENGLAND_WALES', 'fixed', 1, 1, NULL, NULL, NULL, 0, 'next', 1, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8220-7f4e-a944-c880b658a901', 'Good Friday', 'UK_ENGLAND_WALES', 'easter', NULL, NULL, NULL, NULL, NULL, -2, NULL, 2, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8220-7483-a0f1-73301eb585f6', 'Easter Monday', 'UK_ENGLAND_WALES', 'easter', NULL, NULL, NULL, NULL, NULL, 1, NULL, 3, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8220-7755-a36e-77d8934d54dd', 'Early May bank holiday', 'UK_ENGLAND_WALES', 'nth_weekday', 5, NULL, 1, 1, NULL, 0, NULL, 4, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8220-7453-a8d4-a1a6ca529582', 'Spring bank holiday', 'UK_ENGLAND_WALES', 'last_weekday', 5, NULL, 1, NULL, NULL, 0, NULL, 5, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8220-7513-a01c-8f949f8d12c0', 'Summer bank holiday', 'UK_ENGLAND_WALES', 'last_weekday', 8, NULL, 1, NULL, NULL, 0, NULL, 6, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8220-7c0a-9d5d-9a1d5387dbd8', 'Christmas Day', 'UK_ENGLAND_WALES', 'fixed', 12, 25, NULL, NULL, NULL, 0, 'next', 7, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8220-7cd3-8c58-41e90f12cce2', 'Boxing Day', 'UK_ENGLAND_WALES', 'fixed', 12, 26, NULL, NULL, NULL, 0, 'next', 8, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;

-- UK_SCOTLAND
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8220-7114-8495-5282413fe3f3', 'New Year''s Day', 'UK_SCOTLAND', 'fixed', 1, 1, NULL, NULL, NULL, 0, 'next', 1, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8220-7f6e-970c-3c416b5307c2', '2nd January', 'UK_SCOTLAND', 'fixed', 1, 2, NULL, NULL, NULL, 0, 'next', 2, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8220-7ef5-8cfe-824f2c9a0a81', 'Good Friday', 'UK_SCOTLAND', 'easter', NULL, NULL, NULL, NULL, NULL, -2, NULL, 3, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8221-7117-b5ee-e3cb5085659a', 'Early May bank holiday', 'UK_SCOTLAND', 'nth_weekday', 5, NULL, 1, 1, NULL, 0, NULL, 4, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8221-7af5-9cec-1736c9a08199', 'Spring bank holiday', 'UK_SCOTLAND', 'last_weekday', 5, NULL, 1, NULL, NULL, 0, NULL, 5, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8221-7dcd-b1ed-de1cf0879228', 'Summer bank holiday', 'UK_SCOTLAND', 'nth_weekday', 8, NULL, 1, 1, NULL, 0, NULL, 6, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8221-748c-a617-ff0746a7729d', 'St Andrew''s Day', 'UK_SCOTLAND', 'fixed', 11, 30, NULL, NULL, NULL, 0, 'next', 7, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8221-7357-af23-99c3512fdc9a', 'Christmas Day', 'UK_SCOTLAND', 'fixed', 12, 25, NULL, NULL, NULL, 0, 'next', 8, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8221-7d9a-a0f5-1c9dda77d00a', 'Boxing Day', 'UK_SCOTLAND', 'fixed', 12, 26, NULL, NULL, NULL, 0, 'next', 9, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;

-- UK_NORTHERN_IRELAND
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8221-7259-864a-b334b3e3302c', 'New Year''s Day', 'UK_NORTHERN_IRELAND', 'fixed', 1, 1, NULL, NULL, NULL, 0, 'next', 1, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8221-7110-9b11-311b7686dc11', 'St Patrick''s Day', 'UK_NORTHERN_IRELAND', 'fixed', 3, 17, NULL, NULL, NULL, 0, 'next', 2, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8221-7aba-9826-544291819e1e', 'Good Friday', 'UK_NORTHERN_IRELAND', 'easter', NULL, NULL, NULL, NULL, NULL, -2, NULL, 3, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8221-7ec6-b30e-4c61366736da', 'Easter Monday', 'UK_NORTHERN_IRELAND', 'easter', NULL, NULL, NULL, NULL, NULL, 1, NULL, 4, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8221-75f8-91ba-36f2dd11cdac', 'Early May bank holiday', 'UK_NORTHERN_IRELAND', 'nth_weekday', 5, NULL, 1, 1, NULL, 0, NULL, 5, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8221-78b7-a709-785ba0ffb1f1', 'Spring bank holiday', 'UK_NORTHERN_IRELAND', 'last_weekday', 5, NULL, 1, NULL, NULL, 0, NULL, 6, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8221-78a2-8bdc-a89ad424e9eb', 'Battle of the Boyne (Orangemen''s Day)', 'UK_NORTHERN_IRELAND', 'fixed', 7, 12, NULL, NULL, NULL, 0, 'next', 7, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8221-7a7f-983e-852d7447343e', 'Summer bank holiday', 'UK_NORTHERN_IRELAND', 'last_weekday', 8, NULL, 1, NULL, NULL, 0, NULL, 8, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8221-7177-92d5-557fea1033cc', 'Christmas Day', 'UK_NORTHERN_IRELAND', 'fixed', 12, 25, NULL, NULL, NULL, 0, 'next', 9, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8221-7383-94a1-6249640ef8b0', 'Boxing Day', 'UK_NORTHERN_IRELAND', 'fixed', 12, 26, NULL, NULL, NULL, 0, 'next', 10, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;

-- UK_CULTURAL
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8221-7d69-9960-8d70439b1d02', 'Pancake Day', 'UK_CULTURAL', 'easter', NULL, NULL, NULL, NULL, NULL, -47, NULL, 1, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8221-7980-a923-46fac8dd0254', 'Valentine''s Day', 'UK_CULTURAL', 'fixed', 2, 14, NULL, NULL, NULL, 0, NULL, 2, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8221-7a34-a8dc-3f1d644b6044', 'Mothering Sunday', 'UK_CULTURAL', 'easter', NULL, NULL, NULL, NULL, NULL, -21, NULL, 3, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8221-79a0-9035-ef7807d71494', 'Easter', 'UK_CULTURAL', 'easter', NULL, NULL, NULL, NULL, NULL, 0, NULL, 4, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8221-7dfe-8aec-8353c0b8b511', 'Father''s Day', 'UK_CULTURAL', 'nth_weekday', 6, NULL, 0, 3, NULL, 0, NULL, 5, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8221-7cfd-8b76-bb36edcc7fcb', 'Halloween', 'UK_CULTURAL', 'fixed', 10, 31, NULL, NULL, NULL, 0, NULL, 6, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8221-7066-b325-5a7077fbad0d', 'Bonfire Night', 'UK_CULTURAL', 'fixed', 11, 5, NULL, NULL, NULL, 0, NULL, 7, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8221-721e-b665-bb42ebd2c3d8', 'Remembrance Sunday', 'UK_CULTURAL', 'nth_weekday', 11, NULL, 0, 2, NULL, 0, NULL, 8, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8221-7fb0-aee4-bf23937a1dfd', 'Christmas Eve', 'UK_CULTURAL', 'fixed', 12, 24, NULL, NULL, NULL, 0, NULL, 9, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
INSERT INTO special_date (special_date_cid, name, set_code, rule, month, day, weekday, nth, year, rule_offset_days, observed, sort, created_at) VALUES ('Hol.01a20b95-8221-73b3-b077-92f05fae3f8c', 'New Year''s Eve', 'UK_CULTURAL', 'fixed', 12, 31, NULL, NULL, NULL, 0, NULL, 10, '2026-11-23T00:00:00.000Z') ON CONFLICT DO NOTHING;
