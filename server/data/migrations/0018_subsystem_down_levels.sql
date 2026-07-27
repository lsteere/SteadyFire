-- ---------------------------------------------------------------------------
-- 0018 — subsystem.down: let importance mean something again
-- ---------------------------------------------------------------------------
-- 0012 seeded subsystem.down as benign=1 / non_critical=2 / critical=2, which
-- collapses the importance axis at the top: declaring a subsystem non_critical
-- bought nothing, because it resolved to the same level as critical. Its
-- sibling subsystem.degraded never had this problem (0/1/1) — down was the
-- outlier.
--
-- 0017 un-muted matter and yolink, which is what made the flattening audible:
-- both are declared non_critical in HealthMonitor.SUBSYSTEMS, so a YoLink cloud
-- blip resolved to level 2, and level 2 routes audio on BOTH phases with
-- bypass_quiet_hours. One 3am reconnect therefore spoke twice out loud —
-- "YoLink Cloud Unreachable", then "YoLink Cloud Restored" — over quiet hours.
--
-- ★ The reason level 2 has an audio channel at all is that when the NETWORK is
-- down, email cannot be delivered and the speaker is the only path left (see
-- the note above HealthMonitor.SUBSYSTEMS). That argument covers exactly the
-- two subsystems declared critical — network and border_router. A Matter or
-- YoLink outage does not block email, so audio there buys nothing and costs an
-- announcement in the middle of the night.
--
-- So the levels move to match the distinction the registry already draws:
--
--   network, border_router  critical      → 2   audio + email, bypasses quiet hours
--   matter, yolink          non_critical  → 1   email + in-app, quiet hours honoured
--
-- The alert_action rows seeded in 0017 are deliberately left alone, including
-- the tts ones. Action rows say what is POSSIBLE; config.severity_routing says
-- what is CHOSEN at fire time. Raising a subsystem to critical later should
-- make it speak without needing another migration to re-add the channel.
-- ---------------------------------------------------------------------------

-- non_critical: worth an email and an in-app record, not worth waking the house.
UPDATE severity_policy
   SET level = 1
 WHERE situation_key = 'subsystem.down'
   AND importance    = 'non_critical';

-- benign: worth recording, not worth interrupting anyone for. Unreachable today
-- (bluetooth is the only benign subsystem and it is alerting=false), but the
-- cell is what a future benign+alerting subsystem would land on, and leaving it
-- equal to non_critical would rebuild the same collapse one rung down.
--
-- This is also what makes subsystem.down mirror system.fault exactly — 0/1/2,
-- the same shape for the same kind of question. Two health situations differing
-- only by accident of which migration seeded them is not a distinction worth
-- keeping.
UPDATE severity_policy
   SET level = 0
 WHERE situation_key = 'subsystem.down'
   AND importance    = 'benign';
