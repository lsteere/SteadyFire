-- ============================================================================
-- 0022 — Drop system_response: the alert already says how loudly it speaks
-- ============================================================================
-- Migration 0021 replaced the 24-cell severity matrix with a direct RESPONSE,
-- and gave the SYSTEM half of that choice its own table and settings page: one
-- row per subsystem (network, matter, yolink, border_router, server_fault,
-- database, bluetooth) saying Ignore / Just show it / Notify me / Wake me.
--
-- It was still a duplicate control surface, just a smaller one. Every subsystem
-- it covered already has its OWN editable system alert — "Matter Server
-- Unreachable", "Network Restored", "System Fault" — and that alert already
-- carries an on/off switch (is_active), a channel list (alert_action), targets,
-- a sound, a volume and a priority. The table could only ever contradict the
-- alert, from a settings page the alert's author never sees.
--
-- Two rows made that plainest: `database` and `bluetooth` have NO alert at all
-- and never could (a database outage cannot be reported through a notification
-- stack that reads its own rows out of that database). Their setting gated
-- something that could not happen.
--
-- So loud-or-quiet is now said once, in the place that names the thing: the
-- alert. A subsystem you do not want to hear about is one whose alert you turn
-- off. `subsystem.down` and `system.fault` become fixed display levels in
-- shared/Severity.js, since their only remaining job is to tint a status row.
--
-- ⚠ Behaviour change: nothing is silenced by this table any more. Previously
-- `database` and `bluetooth` were set to Ignore — which changed nothing, since
-- neither has an alert — and matter/yolink to Notify me. Every alerting
-- subsystem now fires its alert exactly as that alert is written.
--
-- The per-DEVICE response (node.importance) is UNTOUCHED and stays a setting.
-- It passes the test this one failed: no alert can know that this lamp is not
-- worth mentioning while that freezer is.
-- ============================================================================

DROP TABLE IF EXISTS system_response;

-- The two commands that served the retired settings page.
DELETE FROM authz_command WHERE command IN ('severity.policy.get', 'severity.policy.update');
