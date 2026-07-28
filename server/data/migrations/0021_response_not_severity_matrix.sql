-- ---------------------------------------------------------------------------
-- 0021 — replace the severity matrix with a direct response choice
-- ---------------------------------------------------------------------------
-- Retires `severity_policy` (migration 0012). Severity is still derived and
-- still 0-3 internally; what changes is how a user CONFIGURES it.
--
-- WHY. The matrix asked `policy[situation][importance]` — 8 situations x 3
-- importances = 24 cells. Nobody could hold it in their head, including its
-- author, and measurement showed why it could not be rearranged into something
-- better:
--
--   * IMPORTANCE IS A PROPERTY OF A DEVICE, AND ONLY 2 OF THE 8 SITUATIONS WERE
--     ABOUT A DEVICE. The other six (subsystem.*, system.fault, record.*) have
--     no device to be important, so they were forced into a device-shaped frame.
--     That is why their columns were dead or set by a constant in HealthMonitor.
--   * 5 of 24 cells could never resolve at all. `system.fault` has exactly one
--     caller passing the literal 'critical', so two of its three cells were
--     unreachable; no alerting subsystem is declared benign, so that column was
--     unreachable on all three subsystem rows.
--   * The grid had ~8 real degrees of freedom, not 24: one number per situation
--     plus a fixed importance shift reproduced 20 of the 24 cells.
--   * ONLY 3 OF 8 SITUATIONS CAN NOTIFY (node.offline, subsystem.down,
--     system.fault). The other five can only tint something, so asking a user
--     how loudly to tint them is a question with no answer — the repair for a
--     dangling routine is to fix the routine, not to tune its colour.
--
-- The lesson, worth keeping: the internal model and the configuration surface
-- do not have to be the same shape. Unifying six status vocabularies onto one
-- 0-3 scale was right. Publishing the unification table as the settings screen
-- was the error.
--
-- WHAT REPLACES IT. Configuration now exists only where a choice changes
-- behaviour, and every setting reads as a sentence:
--
--   Per device   "If this device goes offline: Ignore / Just show it /
--                 Notify me / Wake me"          -> node.importance
--   Per subsystem "Network down: Wake me"       -> system_response
--   Everything else                             -> fixed, no knob
--
-- The four choices ARE the four severity levels, so there is no translation
-- step left to get wrong: what the user picks is what the system stores.
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- Device response
-- ---------------------------------------------------------------------------
-- The column keeps its name for now: every read already routes through
-- resolveImportance() in shared/Severity.js, so changing the VALUES changes
-- behaviour everywhere at once, while renaming the column would touch ~150
-- call sites for no user-visible gain. The rename is a separate, mechanical
-- cleanup.
--
-- Intent is preserved rather than the old numbers. Under the matrix a Normal
-- device resolved to level 1 for node.offline, which only tinted a card and
-- never told anyone -- the defect that started this whole review. 'notify' is
-- what a user marking a device Normal always meant.
UPDATE node SET importance = 'show'   WHERE importance = 'benign';
UPDATE node SET importance = 'notify' WHERE importance = 'non_critical';
UPDATE node SET importance = 'wake'   WHERE importance = 'critical';

-- Anything unrecognised lands on the documented default rather than silently
-- resolving to level 0 and going dark.
UPDATE node SET importance = 'notify'
 WHERE importance NOT IN ('ignore', 'show', 'notify', 'wake');

-- ---------------------------------------------------------------------------
-- System response
-- ---------------------------------------------------------------------------
-- One row per thing that can actually raise an alert, NOT one per situation.
-- A user reads this list as "how should the house react when X breaks", and
-- 'X' is a subsystem they can name -- not an abstract situation key.
--
-- Keyed by the same strings as HealthMonitor.SUBSYSTEMS so there is no mapping
-- table between declaring a subsystem and configuring it. `server_fault` is the
-- server itself failing at something it cannot retry (Notification.fireFault).
CREATE TABLE system_response (
    system_key text PRIMARY KEY,
    -- 0 ignore / 1 show / 2 notify / 3 wake -- the same scale a device carries,
    -- so one vocabulary covers both halves of the settings UI.
    level      integer NOT NULL DEFAULT 2,
    CONSTRAINT system_response_level_ck CHECK (level BETWEEN 0 AND 3)
);

-- Seeded to match what the retired matrix actually did, with one deliberate
-- correction. network and border_router were already the only subsystems
-- declared critical, and the reason is worth restating: level 3 has an audio
-- channel BECAUSE when the network is down email cannot be delivered and the
-- speaker is the only path left. Matter/YoLink outages do not block email, so
-- they notify rather than wake -- exactly the split migration 0018 settled.
INSERT OR IGNORE INTO system_response (system_key, level) VALUES
    ('network',       3),
    ('border_router', 3),
    ('matter',        2),
    ('yolink',        2),
    -- Status-only in HealthMonitor (alerting: false). They carry a row so the
    -- settings list can show them greyed with a reason, rather than leaving a
    -- user wondering why two subsystems they can see are absent from it.
    ('database',      0),
    ('bluetooth',     0),
    ('server_fault',  3);

-- ---------------------------------------------------------------------------
-- Retire the matrix
-- ---------------------------------------------------------------------------
-- Display-only situations (record.dangling, record.not_configured,
-- target.unavailable, subsystem.degraded, subsystem.not_configured) keep fixed
-- levels declared in shared/Severity.js. They cannot notify, so their level is
-- a presentation constant, and a constant belongs next to the code that renders
-- it rather than in a table nobody can answer questions about.
DROP TABLE IF EXISTS severity_policy;
