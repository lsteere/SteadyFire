-- ============================================================================
-- 3062 — commands filed under the capability of the pages that send them
--                                                            (schema v3.62)
-- Each of these sat under a capability other than the one that opens the page
-- sending it. Nothing changes for today's roles (admin holds all four
-- capabilities involved); a role between user and admin would have found an
-- editor that cannot load, or a test button it could press without the page.
--
--   calendar.*        → watch.author   read by the watch and Allow editors; the
--                                      special dates are what an Allow schedule
--                                      runs on, so they are authored with it
--   matter.setWifi    → system.admin   beside matter.setThread on Matter Config
--   notification.test → system.admin   sent only from Server Config
--
-- Only a row still at its old capability moves, so an edit made on the
-- Security Policy page stands.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

UPDATE authz_command SET capability = 'watch.author'
 WHERE capability = 'device.manage'
   AND command IN ('calendar.getAll', 'calendar.addCustom', 'calendar.updateCustom', 'calendar.deleteCustom');

UPDATE authz_command SET capability = 'system.admin'
 WHERE capability = 'device.manage' AND command = 'matter.setWifi';

UPDATE authz_command SET capability = 'system.admin'
 WHERE capability = 'watch.author' AND command = 'notification.test';
