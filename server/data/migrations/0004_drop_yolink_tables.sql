-- 0004_drop_yolink_tables.sql
-- Removes the six yolink_* tables. Generic: DROP TABLE IF EXISTS is dialect-
-- neutral, so this runs on SQLite and PostgreSQL alike.
--
-- WHY THIS EXISTS: YoLink's device definitions moved out of the database and
-- into a committed JSON file (server/data/yolink/definitions.json) — see
-- YoLink._loadCatalog. Nothing reads these tables any more.
--
-- What was in them, and where it went:
--
--   yolink_endpoint_map   (10 rows)  -\
--   yolink_attribute_map  (22 rows)   >- definitions.json
--   yolink_command_map     (8 rows)  -/
--
--     40 rows of static, adapter-private mapping data. No foreign keys, read
--     only by YoLink.js, and version-locked to it: every `transform` and
--     `param_builder` names a member of the _TRANSFORMS / _PARAM_BUILDERS
--     registries in that file, so a row could never usefully be newer than the
--     code. Three columns also held JSON inside TEXT, re-parsed and re-assembled
--     into a tree on every boot — the data was a document wearing rows.
--
--   yolink_type_dict       (31 rows) -\
--   yolink_attribute_dict (526 rows)  >- nowhere: already committed as
--   yolink_function_dict  (586 rows) -/  server/data/yolink/dev/catalog.json
--
--     1,143 rows of imported vendor documentation. type_dict and function_dict
--     were read by nothing at runtime; attribute_dict served only a start-up
--     warning, now a dev-time lint. All three were a projection of catalog.json
--     (counts matched exactly: 31/31, 526/526, 586/586), which import_catalog.mjs
--     generates and which is in the repo — so there is nothing here to preserve.
--
-- NOTE: 0001_baseline still creates these tables and 0002_seed still fills them;
-- the stream is immutable once applied, so they stay. A fresh install therefore
-- creates and seeds them before this migration drops them. That is the intended
-- cost of frozen history — correct, just briefly wasteful, and only at install.

DROP TABLE IF EXISTS yolink_attribute_map;
DROP TABLE IF EXISTS yolink_command_map;
DROP TABLE IF EXISTS yolink_endpoint_map;
DROP TABLE IF EXISTS yolink_attribute_dict;
DROP TABLE IF EXISTS yolink_function_dict;
DROP TABLE IF EXISTS yolink_type_dict;
