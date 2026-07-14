-- ============================================================================
-- 0015 — Seed authz_command rows for live commands the 0013 seed missed.
--
-- These commands have real handlers but no policy row, so they were riding
-- the fail-closed default (system.admin). That default is a safety net for
-- FUTURE unclassified commands, not a place for shipping features to live:
-- it silently made override-hold release and the temperature history chart
-- admin-only for plain users, and curves/kits invisible to the client-side
-- allowed-command gating introduced with these rows.
--
-- Capability choices mirror their existing siblings:
--   curve.*               → watch.author   (twin of schedule.*)
--   kit.*                 → device.manage  (twin of group.*)
--   override.hold.release → device.control (user-facing home/detail action)
--   telemetry.getRange    → read           (twin of telemetry.getSeries)
-- ============================================================================

INSERT INTO authz_command (command, capability) VALUES
    ('curve.getAll',          'watch.author'),
    ('curve.get',             'watch.author'),
    ('curve.create',          'watch.author'),
    ('curve.update',          'watch.author'),
    ('curve.delete',          'watch.author'),
    ('kit.create',            'device.manage'),
    ('kit.update',            'device.manage'),
    ('kit.delete',            'device.manage'),
    ('kit.addMember',         'device.manage'),
    ('kit.removeMember',      'device.manage'),
    ('kit.reorderMembers',    'device.manage'),
    ('override.hold.release', 'device.control'),
    ('telemetry.getRange',    'read');
