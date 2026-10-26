-- ============================================================================
-- 3083 — starter Ranges                                     (schema v3.83)
-- Every install gets the Ranges this house runs on, each with its source in
-- its description. They arrive unattached: a Range goes on a reading only when
-- someone puts it there. With the Ranges switch off they stay out of sight
-- until something uses one (Range.getAll `in_use`), the way the seeded modes do.
--
-- ★ Same cids everywhere, so the house these came from inserts nothing. An
-- install that already has a Range by one of these NAMES keeps its own and
-- skips ours; a band goes in only where its Range did.
--
-- Two edits to this house's rows, decided 2026-10-26, done first so every
-- install ends with the same rows:
--   * "Dew Point Gap" is the crawl space's (derived from Humidity - Crawl
--     Space); beside "Dew Point Gap - Indoor" a new install would read it as
--     the general one. Renamed.
--   * Temperature - Indoor's pipe freeze edge moves from 50 to the Red Cross's
--     55 °F, which its description already cited. Very Cold (50-55) is left
--     with nothing in it and goes; no watch used it.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

UPDATE range_ SET name = 'Dew Point Gap - Crawl Space'
 WHERE range_cid = 'Range.01a11a41-c945-72f5-a713-23b0207a125f' AND name = 'Dew Point Gap';

DELETE FROM range_band
 WHERE range_cid = 'Range.01a11e2f-fd3c-7a2b-97e1-4b2c9d90f22b' AND band_id = 2 AND name = 'Very Cold';
UPDATE range_band SET sort = band_id - 1
 WHERE range_cid = 'Range.01a11e2f-fd3c-7a2b-97e1-4b2c9d90f22b' AND band_id > 2
   AND NOT EXISTS (SELECT 1 FROM range_band b
                    WHERE b.range_cid = 'Range.01a11e2f-fd3c-7a2b-97e1-4b2c9d90f22b' AND b.band_id = 2);
UPDATE range_ SET description = 'Conventions built around three published figures. 55 °F is the American Red Cross''s lowest thermostat setting to keep pipes from freezing while you are away, so anything below it is pipe freeze risk. 65 °F is about the WHO''s 18 °C healthy minimum for cold seasons. 78 °F is about the top of the ASHRAE 55 summer comfort zone. The 60, 82 and 90 °F steps are conventions, not standards.'
 WHERE range_cid = 'Range.01a11e2f-fd3c-7a2b-97e1-4b2c9d90f22b';

-- CO2
INSERT INTO range_ (range_cid, name, measures, unit, settle, description, created_at)
SELECT 'Range.01a11511-aab0-7268-b24d-9781d5d19dec', 'CO2', '1037.0', 'ppm', 30,
       'German Federal Environment Agency (UBA) indoor guide values: under 1000 ppm harmless, 1000 to 2000 ppm ventilate, over 2000 ppm unacceptable. 5000 ppm is the US OSHA 8-hour workplace limit. The 800 and 1400 ppm steps are conventions, not standards.',
       '2026-10-07T06:34:01.776Z'
 WHERE NOT EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11511-aab0-7268-b24d-9781d5d19dec' OR name = 'CO2');
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a11511-aab0-7268-b24d-9781d5d19dec', 1, 1, 'Good', 0, CAST(NULL AS real), CAST(NULL AS integer)
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11511-aab0-7268-b24d-9781d5d19dec')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a11511-aab0-7268-b24d-9781d5d19dec' AND band_id = 1);
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a11511-aab0-7268-b24d-9781d5d19dec', 2, 2, 'Fair', 1, 800, CAST(NULL AS integer)
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11511-aab0-7268-b24d-9781d5d19dec')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a11511-aab0-7268-b24d-9781d5d19dec' AND band_id = 2);
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a11511-aab0-7268-b24d-9781d5d19dec', 3, 3, 'Moderate', 2, 1000, CAST(NULL AS integer)
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11511-aab0-7268-b24d-9781d5d19dec')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a11511-aab0-7268-b24d-9781d5d19dec' AND band_id = 3);
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a11511-aab0-7268-b24d-9781d5d19dec', 4, 4, 'Poor', 3, 1400, CAST(NULL AS integer)
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11511-aab0-7268-b24d-9781d5d19dec')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a11511-aab0-7268-b24d-9781d5d19dec' AND band_id = 4);
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a11511-aab0-7268-b24d-9781d5d19dec', 5, 5, 'Very Poor', 4, 2000, CAST(NULL AS integer)
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11511-aab0-7268-b24d-9781d5d19dec')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a11511-aab0-7268-b24d-9781d5d19dec' AND band_id = 5);
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a11511-aab0-7268-b24d-9781d5d19dec', 6, 6, 'Extremely Poor', 5, 5000, CAST(NULL AS integer)
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11511-aab0-7268-b24d-9781d5d19dec')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a11511-aab0-7268-b24d-9781d5d19dec' AND band_id = 6);

-- Dew Point - Indoor
INSERT INTO range_ (range_cid, name, measures, unit, settle, description, created_at)
SELECT 'Range.01a1672d-aca7-7e1b-a944-621ab00bcc0a', 'Dew Point - Indoor', 'calc.dew_point', '°F', 1,
       'US National Weather Service summer comfort levels: 55 °F or below is dry and comfortable, 55 to 65 °F becomes sticky with muggy evenings, 65 °F or above is oppressive.',
       '2026-10-23T05:13:28.999Z'
 WHERE NOT EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a1672d-aca7-7e1b-a944-621ab00bcc0a' OR name = 'Dew Point - Indoor');
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a1672d-aca7-7e1b-a944-621ab00bcc0a', 1, 1, 'Comfortable', 0, CAST(NULL AS real), CAST(NULL AS integer)
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a1672d-aca7-7e1b-a944-621ab00bcc0a')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a1672d-aca7-7e1b-a944-621ab00bcc0a' AND band_id = 1);
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a1672d-aca7-7e1b-a944-621ab00bcc0a', 3, 2, 'Sticky', 2, 55, CAST(NULL AS integer)
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a1672d-aca7-7e1b-a944-621ab00bcc0a')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a1672d-aca7-7e1b-a944-621ab00bcc0a' AND band_id = 3);
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a1672d-aca7-7e1b-a944-621ab00bcc0a', 5, 3, 'Oppressive', 4, 65, CAST(NULL AS integer)
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a1672d-aca7-7e1b-a944-621ab00bcc0a')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a1672d-aca7-7e1b-a944-621ab00bcc0a' AND band_id = 5);

-- Dew Point Gap - Crawl Space
INSERT INTO range_ (range_cid, name, measures, unit, settle, description, created_at)
SELECT 'Range.01a11a41-c945-72f5-a713-23b0207a125f', 'Dew Point Gap - Crawl Space', 'calc.dew_gap', '°F', 1,
       'Derived from Humidity - Crawl Space, so the two agree: at the crawl space''s usual 65 to 75 °F, a gap of 10 °F is about 70% humidity, 15 °F about 60%, 17 °F about 55% and 42 °F about 20%. Each step is rounded to the cautious side. Each band must hold for 24 hours.',
       '2026-10-08T06:44:41.413Z'
 WHERE NOT EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11a41-c945-72f5-a713-23b0207a125f' OR name = 'Dew Point Gap - Crawl Space');
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a11a41-c945-72f5-a713-23b0207a125f', 6, 1, 'Extremely Poor', 5, CAST(NULL AS real), 86400
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11a41-c945-72f5-a713-23b0207a125f')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a11a41-c945-72f5-a713-23b0207a125f' AND band_id = 6);
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a11a41-c945-72f5-a713-23b0207a125f', 7, 2, 'Mold Risk', 4, 10, 86400
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11a41-c945-72f5-a713-23b0207a125f')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a11a41-c945-72f5-a713-23b0207a125f' AND band_id = 7);
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a11a41-c945-72f5-a713-23b0207a125f', 8, 3, 'Damp', 2, 15, 86400
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11a41-c945-72f5-a713-23b0207a125f')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a11a41-c945-72f5-a713-23b0207a125f' AND band_id = 8);
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a11a41-c945-72f5-a713-23b0207a125f', 9, 4, 'Good', 0, 17, 86400
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11a41-c945-72f5-a713-23b0207a125f')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a11a41-c945-72f5-a713-23b0207a125f' AND band_id = 9);
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a11a41-c945-72f5-a713-23b0207a125f', 10, 5, 'Bone Dry', 1, 42, 86400
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11a41-c945-72f5-a713-23b0207a125f')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a11a41-c945-72f5-a713-23b0207a125f' AND band_id = 10);

-- Dew Point Gap - Indoor
INSERT INTO range_ (range_cid, name, measures, unit, settle, description, created_at)
SELECT 'Range.01a1768f-7574-7b13-b510-e3d106a7c498', 'Dew Point Gap - Indoor', 'calc.dew_gap', '°F', 1,
       'Condensation only. A gap under 2 °F means the air is above about 93% humidity, so anything a little cooler than the room (a window, an outside wall) is getting wet. Everything else about humidity is left to Humidity - Indoor.',
       '2026-10-26T04:54:35.642Z'
 WHERE NOT EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a1768f-7574-7b13-b510-e3d106a7c498' OR name = 'Dew Point Gap - Indoor');
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a1768f-7574-7b13-b510-e3d106a7c498', 1, 1, 'Condensing', 4, CAST(NULL AS real), CAST(NULL AS integer)
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a1768f-7574-7b13-b510-e3d106a7c498')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a1768f-7574-7b13-b510-e3d106a7c498' AND band_id = 1);
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a1768f-7574-7b13-b510-e3d106a7c498', 2, 2, 'Good', 0, 2, CAST(NULL AS integer)
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a1768f-7574-7b13-b510-e3d106a7c498')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a1768f-7574-7b13-b510-e3d106a7c498' AND band_id = 2);

-- Humidity - Crawl Space
INSERT INTO range_ (range_cid, name, measures, unit, settle, description, created_at)
SELECT 'Range.01a11a34-cf89-7546-badd-36a605cea4f8', 'Humidity - Crawl Space', '1029.0', '%', 5,
       'US EPA mold guidance: keep humidity below 60%. The 55% step is the usual dehumidifier setting, common practice rather than a standard. No lower limit applies, because nobody lives in a crawl space; the 20% and 70% steps are conventions. Each band must hold for 24 hours.',
       '2026-10-08T06:30:31.050Z'
 WHERE NOT EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11a34-cf89-7546-badd-36a605cea4f8' OR name = 'Humidity - Crawl Space');
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a11a34-cf89-7546-badd-36a605cea4f8', 1, 1, 'Bone Dry', 1, CAST(NULL AS real), 86400
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11a34-cf89-7546-badd-36a605cea4f8')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a11a34-cf89-7546-badd-36a605cea4f8' AND band_id = 1);
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a11a34-cf89-7546-badd-36a605cea4f8', 3, 2, 'Good', 0, 20, 86400
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11a34-cf89-7546-badd-36a605cea4f8')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a11a34-cf89-7546-badd-36a605cea4f8' AND band_id = 3);
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a11a34-cf89-7546-badd-36a605cea4f8', 4, 3, 'Damp', 2, 55, 86400
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11a34-cf89-7546-badd-36a605cea4f8')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a11a34-cf89-7546-badd-36a605cea4f8' AND band_id = 4);
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a11a34-cf89-7546-badd-36a605cea4f8', 6, 4, 'Mold Risk', 4, 60, 86400
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11a34-cf89-7546-badd-36a605cea4f8')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a11a34-cf89-7546-badd-36a605cea4f8' AND band_id = 6);
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a11a34-cf89-7546-badd-36a605cea4f8', 5, 5, 'Extremely Poor', 5, 70, 86400
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11a34-cf89-7546-badd-36a605cea4f8')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a11a34-cf89-7546-badd-36a605cea4f8' AND band_id = 5);

-- Humidity - Indoor
INSERT INTO range_ (range_cid, name, measures, unit, settle, description, created_at)
SELECT 'Range.01a11e1a-6f32-72dc-9459-4cc96a39d5e0', 'Humidity - Indoor', '1029.0', '%', 5,
       'US EPA mold guidance: keep indoor humidity below 60%, ideally 30 to 50%. The 20% and 70% steps are conventions, not standards. Each band must hold for 24 hours.',
       '2026-10-09T00:40:11.314Z'
 WHERE NOT EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11e1a-6f32-72dc-9459-4cc96a39d5e0' OR name = 'Humidity - Indoor');
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a11e1a-6f32-72dc-9459-4cc96a39d5e0', 1, 1, 'Bone Dry', 4, CAST(NULL AS real), 86400
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11e1a-6f32-72dc-9459-4cc96a39d5e0')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a11e1a-6f32-72dc-9459-4cc96a39d5e0' AND band_id = 1);
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a11e1a-6f32-72dc-9459-4cc96a39d5e0', 2, 2, 'Dry', 2, 20, 86400
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11e1a-6f32-72dc-9459-4cc96a39d5e0')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a11e1a-6f32-72dc-9459-4cc96a39d5e0' AND band_id = 2);
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a11e1a-6f32-72dc-9459-4cc96a39d5e0', 3, 3, 'Good', 0, 30, 86400
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11e1a-6f32-72dc-9459-4cc96a39d5e0')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a11e1a-6f32-72dc-9459-4cc96a39d5e0' AND band_id = 3);
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a11e1a-6f32-72dc-9459-4cc96a39d5e0', 4, 4, 'Humid', 1, 50, 86400
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11e1a-6f32-72dc-9459-4cc96a39d5e0')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a11e1a-6f32-72dc-9459-4cc96a39d5e0' AND band_id = 4);
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a11e1a-6f32-72dc-9459-4cc96a39d5e0', 6, 5, 'Mold Risk', 4, 60, 86400
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11e1a-6f32-72dc-9459-4cc96a39d5e0')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a11e1a-6f32-72dc-9459-4cc96a39d5e0' AND band_id = 6);
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a11e1a-6f32-72dc-9459-4cc96a39d5e0', 5, 6, 'Very high mold risk', 5, 70, 86400
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11e1a-6f32-72dc-9459-4cc96a39d5e0')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a11e1a-6f32-72dc-9459-4cc96a39d5e0' AND band_id = 5);

-- PM2.5
INSERT INTO range_ (range_cid, name, measures, unit, settle, description, created_at)
SELECT 'Range.01a11e4c-e30d-7957-938a-f51cf5f61847', 'PM2.5', '1066.0', 'µg/m³', 0,
       'US EPA Air Quality Index for PM2.5, 2024 revision. The steps and band names are the EPA''s. The EPA grades a 24-hour average; this range grades the live reading once it has held for 1 hour.',
       '2026-10-09T01:35:17.773Z'
 WHERE NOT EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11e4c-e30d-7957-938a-f51cf5f61847' OR name = 'PM2.5');
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a11e4c-e30d-7957-938a-f51cf5f61847', 1, 1, 'Good', 0, CAST(NULL AS real), 3600
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11e4c-e30d-7957-938a-f51cf5f61847')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a11e4c-e30d-7957-938a-f51cf5f61847' AND band_id = 1);
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a11e4c-e30d-7957-938a-f51cf5f61847', 2, 2, 'Moderate', 1, 9.1, 3600
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11e4c-e30d-7957-938a-f51cf5f61847')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a11e4c-e30d-7957-938a-f51cf5f61847' AND band_id = 2);
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a11e4c-e30d-7957-938a-f51cf5f61847', 3, 3, 'Unhealthy for Sensitive Groups', 2, 35.5, 3600
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11e4c-e30d-7957-938a-f51cf5f61847')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a11e4c-e30d-7957-938a-f51cf5f61847' AND band_id = 3);
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a11e4c-e30d-7957-938a-f51cf5f61847', 4, 4, 'Unhealthy', 3, 55.5, 3600
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11e4c-e30d-7957-938a-f51cf5f61847')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a11e4c-e30d-7957-938a-f51cf5f61847' AND band_id = 4);
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a11e4c-e30d-7957-938a-f51cf5f61847', 5, 5, 'Very Unhealthy', 4, 125.5, 3600
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11e4c-e30d-7957-938a-f51cf5f61847')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a11e4c-e30d-7957-938a-f51cf5f61847' AND band_id = 5);
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a11e4c-e30d-7957-938a-f51cf5f61847', 6, 6, 'Hazardous', 5, 225.5, 3600
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11e4c-e30d-7957-938a-f51cf5f61847')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a11e4c-e30d-7957-938a-f51cf5f61847' AND band_id = 6);

-- Temperature - Crawl Space
INSERT INTO range_ (range_cid, name, measures, unit, settle, description, created_at)
SELECT 'Range.01a11e2f-57cb-7a1f-b8dd-daf788cb4df8', 'Temperature - Crawl Space', '1026.0', '°F', 1,
       'Water freezes at 32 °F. The 33 °F step leaves 1 °F of margin, because a pipe near an outside wall or vent can be colder than the air the sensor reads. The 38 and 40 °F steps are conventions, not standards.',
       '2026-10-09T01:03:01.580Z'
 WHERE NOT EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11e2f-57cb-7a1f-b8dd-daf788cb4df8' OR name = 'Temperature - Crawl Space');
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a11e2f-57cb-7a1f-b8dd-daf788cb4df8', 1, 1, 'Pipe Freeze', 5, CAST(NULL AS real), CAST(NULL AS integer)
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11e2f-57cb-7a1f-b8dd-daf788cb4df8')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a11e2f-57cb-7a1f-b8dd-daf788cb4df8' AND band_id = 1);
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a11e2f-57cb-7a1f-b8dd-daf788cb4df8', 2, 2, 'Freeze Risk', 4, 33, CAST(NULL AS integer)
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11e2f-57cb-7a1f-b8dd-daf788cb4df8')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a11e2f-57cb-7a1f-b8dd-daf788cb4df8' AND band_id = 2);
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a11e2f-57cb-7a1f-b8dd-daf788cb4df8', 3, 3, 'Slight Freeze Risk', 1, 38, CAST(NULL AS integer)
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11e2f-57cb-7a1f-b8dd-daf788cb4df8')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a11e2f-57cb-7a1f-b8dd-daf788cb4df8' AND band_id = 3);
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a11e2f-57cb-7a1f-b8dd-daf788cb4df8', 4, 4, 'Good', 0, 40, CAST(NULL AS integer)
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11e2f-57cb-7a1f-b8dd-daf788cb4df8')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a11e2f-57cb-7a1f-b8dd-daf788cb4df8' AND band_id = 4);

-- Temperature - Indoor
INSERT INTO range_ (range_cid, name, measures, unit, settle, description, created_at)
SELECT 'Range.01a11e2f-fd3c-7a2b-97e1-4b2c9d90f22b', 'Temperature - Indoor', '1026.0', '°F', 1,
       'Conventions built around three published figures. 55 °F is the American Red Cross''s lowest thermostat setting to keep pipes from freezing while you are away, so anything below it is pipe freeze risk. 65 °F is about the WHO''s 18 °C healthy minimum for cold seasons. 78 °F is about the top of the ASHRAE 55 summer comfort zone. The 60, 82 and 90 °F steps are conventions, not standards.',
       '2026-10-09T01:03:43.932Z'
 WHERE NOT EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11e2f-fd3c-7a2b-97e1-4b2c9d90f22b' OR name = 'Temperature - Indoor');
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a11e2f-fd3c-7a2b-97e1-4b2c9d90f22b', 1, 1, 'Pipe Freeze Risk', 5, CAST(NULL AS real), CAST(NULL AS integer)
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11e2f-fd3c-7a2b-97e1-4b2c9d90f22b')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a11e2f-fd3c-7a2b-97e1-4b2c9d90f22b' AND band_id = 1);
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a11e2f-fd3c-7a2b-97e1-4b2c9d90f22b', 3, 2, 'Cold', 3, 55, CAST(NULL AS integer)
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11e2f-fd3c-7a2b-97e1-4b2c9d90f22b')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a11e2f-fd3c-7a2b-97e1-4b2c9d90f22b' AND band_id = 3);
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a11e2f-fd3c-7a2b-97e1-4b2c9d90f22b', 4, 3, 'Chilly', 2, 60, CAST(NULL AS integer)
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11e2f-fd3c-7a2b-97e1-4b2c9d90f22b')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a11e2f-fd3c-7a2b-97e1-4b2c9d90f22b' AND band_id = 4);
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a11e2f-fd3c-7a2b-97e1-4b2c9d90f22b', 5, 4, 'Comfortable', 0, 65, CAST(NULL AS integer)
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11e2f-fd3c-7a2b-97e1-4b2c9d90f22b')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a11e2f-fd3c-7a2b-97e1-4b2c9d90f22b' AND band_id = 5);
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a11e2f-fd3c-7a2b-97e1-4b2c9d90f22b', 6, 5, 'Warm', 2, 78, CAST(NULL AS integer)
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11e2f-fd3c-7a2b-97e1-4b2c9d90f22b')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a11e2f-fd3c-7a2b-97e1-4b2c9d90f22b' AND band_id = 6);
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a11e2f-fd3c-7a2b-97e1-4b2c9d90f22b', 7, 6, 'Hot', 4, 82, CAST(NULL AS integer)
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11e2f-fd3c-7a2b-97e1-4b2c9d90f22b')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a11e2f-fd3c-7a2b-97e1-4b2c9d90f22b' AND band_id = 7);
INSERT INTO range_band (range_cid, band_id, sort, name, level, lower_bound, dwell_seconds)
SELECT 'Range.01a11e2f-fd3c-7a2b-97e1-4b2c9d90f22b', 8, 7, 'Very Hot', 5, 90, CAST(NULL AS integer)
 WHERE EXISTS (SELECT 1 FROM range_ WHERE range_cid = 'Range.01a11e2f-fd3c-7a2b-97e1-4b2c9d90f22b')
   AND NOT EXISTS (SELECT 1 FROM range_band WHERE range_cid = 'Range.01a11e2f-fd3c-7a2b-97e1-4b2c9d90f22b' AND band_id = 8);
