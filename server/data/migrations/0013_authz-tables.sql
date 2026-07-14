-- ============================================================================
-- 0013 — Authorization policy moves from authz.json to database tables.
--
-- Three tables mirror the JSON shape so Authz.load() is the only code that
-- changes. Loaded into memory once at startup (and re-loaded on policy save);
-- never queried at request time — same pattern as the *_dict tables.
--
-- Also collapses the role ladder to three human tiers:
--     user  →  admin (extends user)  →  dev (extends admin)
-- 'puser' is retired (its grants fold into admin). 'ai' remains as a
-- machine identity, excluded from the human role picker (is_assignable = 0).
--
-- The fail-closed default for unlisted commands ('system.admin') is a code
-- contract in Authz.js, deliberately NOT stored here — persisting it would
-- make the fail-closed invariant editable.
-- ============================================================================

CREATE TABLE authz_role (
    role_name     text PRIMARY KEY,
    extends_role  text,
    is_assignable integer DEFAULT 1 NOT NULL,
    sort_order    integer DEFAULT 0 NOT NULL
);

CREATE TABLE authz_role_grant (
    role_name  text NOT NULL,
    capability text NOT NULL,
    PRIMARY KEY (role_name, capability)
);

CREATE TABLE authz_command (
    command    text PRIMARY KEY,
    capability text NOT NULL
);

-- ── Roles ───────────────────────────────────────────────────────────────────

INSERT INTO authz_role (role_name, extends_role, is_assignable, sort_order) VALUES
    ('user',  NULL,    1, 1),
    ('admin', 'user',  1, 2),
    ('dev',   'admin', 1, 3),
    ('ai',    NULL,    0, 99);

-- ── Role grants (capabilities added at each tier) ───────────────────────────

INSERT INTO authz_role_grant (role_name, capability) VALUES
    ('user', 'read'),
    ('user', 'device.control'),
    ('user', 'routine.run'),
    ('user', 'favorite'),
    ('user', 'notes'),
    ('user', 'self'),

    ('admin', 'routine.author'),
    ('admin', 'watch.author'),
    ('admin', 'device.manage'),
    ('admin', 'system.admin'),
    ('admin', 'user.admin'),

    ('dev', 'dev.tools'),

    ('ai', 'read'),
    ('ai', 'notes'),
    ('ai', 'ai.tools');

-- ── Command → required capability ───────────────────────────────────────────
-- Unlisted commands fail closed to 'system.admin' (Authz.js code contract).
-- PUBLIC (no auth, never listed): user.login, user.setPassword, system.ping.

INSERT INTO authz_command (command, capability) VALUES
    -- read
    ('system.status',              'read'),
    ('node.getAll',                'read'),
    ('node.get',                   'read'),
    ('node.getDetails',            'read'),
    ('endpoint.getAll',            'read'),
    ('cluster.getCommands',        'read'),
    ('cluster.getEndpointCommands','read'),
    ('cluster.getArgSchema',       'read'),
    ('device.getAll',              'read'),
    ('device.get',                 'read'),
    ('device.getEvents',           'read'),
    ('device.syncState',           'read'),
    ('telemetry.getSeries',        'read'),
    ('location.getAll',            'read'),
    ('group.getAll',               'read'),
    ('group.get',                  'read'),
    ('mode.getAll',                'read'),
    ('automation.getAll',          'read'),
    ('automation.get',             'read'),
    ('favorite.getAll',            'read'),
    ('notification.sound.list',    'read'),
    ('timer.list',                 'read'),

    -- device.control
    ('cluster.toggle',             'device.control'),
    ('cluster.setState',           'device.control'),
    ('device.identify',            'device.control'),

    -- routine.run
    ('automation.run',             'routine.run'),
    ('automation.dryRun',          'routine.run'),

    -- favorite
    ('favorite.add',               'favorite'),
    ('favorite.remove',            'favorite'),
    ('favorite.saveOrder',         'favorite'),

    -- notes
    ('note.sync',                  'notes'),
    ('note.getArchived',           'notes'),
    ('note.getArchivedItems',      'notes'),
    ('note.unarchiveItem',         'notes'),
    ('chat.get',                   'notes'),
    ('chat.post',                  'notes'),

    -- self
    ('user.auth',                  'self'),
    ('user.get',                   'self'),
    ('user.update',                'self'),
    ('user.changePassword',        'self'),
    ('user.logout',                'self'),
    ('notification.inbox.list',    'self'),
    ('notification.inbox.ack',     'self'),
    ('notification.inbox.ackAll',  'self'),
    ('notification.channel.list',  'self'),
    ('notification.channel.set',   'self'),
    ('notification.pref.list',     'self'),
    ('notification.pref.set',      'self'),

    -- routine.author
    ('automation.getTriggers',        'routine.author'),
    ('automation.getEndpointActions', 'routine.author'),
    ('routine.getGroupActions',       'routine.author'),
    ('automation.create',             'routine.author'),
    ('automation.update',             'routine.author'),
    ('automation.delete',             'routine.author'),
    ('automation.actionUpsert',       'routine.author'),
    ('automation.actionReorder',      'routine.author'),
    ('automation.actionDelete',       'routine.author'),
    ('automation.toggle',             'routine.author'),
    ('mode.set',                      'routine.author'),
    ('mode.clear',                    'routine.author'),
    ('mode.create',                   'routine.author'),
    ('mode.update',                   'routine.author'),
    ('mode.delete',                   'routine.author'),
    ('mode.saveOrder',                'routine.author'),
    ('mode.getActions',               'routine.author'),
    ('mode.addAction',                'routine.author'),
    ('mode.removeAction',             'routine.author'),
    ('mode.reorderActions',           'routine.author'),

    -- watch.author
    ('trigger.getAll',             'watch.author'),
    ('trigger.get',                'watch.author'),
    ('trigger.getEndpointAttrs',   'watch.author'),
    ('trigger.getGroupAttrs',      'watch.author'),
    ('trigger.create',             'watch.author'),
    ('trigger.update',             'watch.author'),
    ('trigger.delete',             'watch.author'),
    ('trigger.toggle',             'watch.author'),
    ('trigger.hold.cancel',        'watch.author'),
    ('trigger.source.add',         'watch.author'),
    ('trigger.source.delete',      'watch.author'),
    ('trigger.source.reorder',     'watch.author'),
    ('schedule.getAll',            'watch.author'),
    ('schedule.get',               'watch.author'),
    ('schedule.status',            'watch.author'),
    ('schedule.create',            'watch.author'),
    ('schedule.update',            'watch.author'),
    ('schedule.delete',            'watch.author'),
    ('timer.set',                  'watch.author'),
    ('timer.cancel',               'watch.author'),
    ('timer.delete',               'watch.author'),
    ('alert.list',                 'watch.author'),
    ('alert.get',                  'watch.author'),
    ('alert.create',               'watch.author'),
    ('alert.update',               'watch.author'),
    ('alert.delete',               'watch.author'),
    ('alert.action.upsert',        'watch.author'),
    ('alert.action.delete',        'watch.author'),
    ('alert.action.toggle',        'watch.author'),
    ('alert.test',                 'watch.author'),
    ('notification.test',          'watch.author'),
    ('notification.trigger',       'watch.author'),

    -- device.manage
    ('matter.commission',          'device.manage'),
    ('matter.setWifi',             'device.manage'),
    ('node.remove',                'device.manage'),
    ('endpoint.rename',            'device.manage'),
    ('device.update',              'device.manage'),
    ('location.create',            'device.manage'),
    ('location.update',            'device.manage'),
    ('location.delete',            'device.manage'),
    ('location.move',              'device.manage'),
    ('calendar.getAll',            'device.manage'),
    ('calendar.addCustom',         'device.manage'),
    ('calendar.updateCustom',      'device.manage'),
    ('calendar.deleteCustom',      'device.manage'),
    ('group.create',               'device.manage'),
    ('group.update',               'device.manage'),
    ('group.delete',               'device.manage'),
    ('group.addMember',            'device.manage'),
    ('group.removeMember',         'device.manage'),
    ('group.reorderMembers',       'device.manage'),
    ('group.getCandidates',        'device.manage'),

    -- system.admin
    ('system.dump',                'system.admin'),
    ('system.config.get',          'system.admin'),
    ('system.config.set',          'system.admin'),
    ('system.env.set',             'system.admin'),
    ('system.email.test',          'system.admin'),
    ('system.bt.infoGet',          'system.admin'),
    ('system.otbr.datasetGet',     'system.admin'),
    ('system.piper.modelList',     'system.admin'),
    ('system.aplay.enumerate',     'system.admin'),
    ('system.geocode',             'system.admin'),
    ('matter.setThread',           'system.admin'),
    ('matter.setBtAdapter',        'system.admin'),

    -- user.admin
    ('user.getAll',                'user.admin'),
    ('user.create',                'user.admin'),
    ('user.updateRole',            'user.admin'),
    ('user.delete',                'user.admin'),
    ('user.forceReset',            'user.admin'),

    -- dev.tools
    ('node.getControl',            'dev.tools'),

    -- ai.tools
    ('mcp.getTools',               'ai.tools'),
    ('note.getFlagged',            'ai.tools'),
    ('note.getActive',             'ai.tools'),
    ('note.create',                'ai.tools'),
    ('note.addItems',              'ai.tools');

-- ── Remap existing accounts to the three tiers ──────────────────────────────
-- Order matters: dev wins over admin wins over everything else.
-- 'ai' is untouched (matches none of the patterns; excluded by the final IN).

UPDATE user_account SET role = 'dev'
 WHERE role LIKE '%dev%';

UPDATE user_account SET role = 'admin'
 WHERE (role LIKE '%admin%' OR role LIKE '%puser%')
   AND role <> 'dev';

UPDATE user_account SET role = 'user'
 WHERE role NOT IN ('user', 'admin', 'dev', 'ai');
