-- ============================================================================
-- 2029 — the monitor on home is a choice of three          (schema v2.29)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- "System Monitor on Home" stops being a boolean. It is now one of three:
--
--   always        the monitor's three cards sit on Home, healthy or not
--   when_needed   only the cards currently surfacing something appear, and
--                 nothing at all when the house is clean
--   never         Home never shows it (it still lives on Server Config)
--
-- ⚠ THIS REWRITES ROWS, NOT CALL SITES. `show_subsystem_monitor` held 1/0 and
-- its name asserts a boolean, so leaving the old key in place and teaching each
-- reader to accept "1, 0, or one of three strings" would put the same three-way
-- decision in every call site that reads it. The key is renamed with the meaning
-- it now carries and the old one is dropped, so there is exactly one shape on
-- disk and no reader has a second case to get wrong.
--
-- ★ A MISSING KEY BECOMES "never", NOT "always". The stored default was 1, but
-- the client tested `=== 1`, so an account that predates the setting — three of
-- the four on this box — has been showing no monitor on Home since the day the
-- setting shipped. "Preserve the documented default" and "preserve what the user
-- has actually been looking at" disagree here, and the second one wins: a
-- migration is not the place to hand somebody three new cards they never asked
-- for. Anyone who wants it now has a picklist that says so in words.

UPDATE user_account
   SET settings = json_remove(
                      json_set(
                          settings,
                          '$.system_monitor_on_home',
                          CASE json_extract(settings, '$.show_subsystem_monitor')
                               WHEN 1 THEN 'always'
                               ELSE 'never'
                          END
                      ),
                      '$.show_subsystem_monitor'
                  );
