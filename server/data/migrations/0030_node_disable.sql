-- ============================================================================
-- 0030 — a device can be switched off without being decommissioned
-- ============================================================================
-- Until now the only way to stop a device participating was to remove it from
-- the fabric, which throws away everything built around it: its location, its
-- service names, its group and kit memberships, the watches that name it, the
-- routines that command it. Coming back means re-commissioning and rebuilding
-- all of it. For "this sensor is faulty until the replacement arrives" that is
-- a wildly disproportionate price, and the alternative people actually reach
-- for — disabling every watch that mentions it, one at a time — leaves the
-- device still commandable and still alarming when it drops off.
--
-- ★ THIS IS A NEW COLUMN AND NOT A NEW MEANING FOR `status`, which is the whole
-- point. They answer different questions and are owned by different parties:
--
--   node.status    what the DEVICE says. Protocol truth, written by the
--                  adapters and overwritten on every reconnect.
--   node.enabled   what the USER says. Intent, written only from the UI.
--
-- Fold them together and two things break immediately. First, the reconnect
-- path clobbers the flag — the device comes back, the adapter writes status = 1,
-- and the user's decision is gone with no record it ever existed. Second, and
-- worse, "off because I said so" and "off because it died" become
-- indistinguishable forever after, so the System Monitor cannot tell the user
-- which of their dark devices needs attention. 0015 is the standing lesson
-- here: one column carrying two independent facts, where each write erases the
-- other's meaning.
--
-- Three gates enforce it, and all three are places that were already the single
-- chokepoint for their direction, so nothing has to be caught in scattered
-- call sites:
--
--   Event._processEndpointAttributeChange   inbound — a disabled device's
--                                           reports still update state (the UI
--                                           should stay honest about what the
--                                           thing is doing) but fire no watch.
--   DeviceService.processClusterCommand     outbound — nothing commands it.
--   situationsForNode (shared/Severity.js)  it raises no node.offline.
--
-- That third gate is not a nicety. Without it, disabling a device in order to
-- stop it alarming PRODUCES the alarm — the device stops answering, status goes
-- to 0, and the offline situation fires on a device the user has just told the
-- system to ignore.
--
-- Disable is NOT a third spelling of the two mechanisms that already quiet a
-- device, and the difference is worth stating because all three will now sit
-- near each other in the Monitor:
--
--   importance = benign     it still works; its outages are not worth a word.
--   offline_acked_since     it is broken, the user has seen it, stop nagging.
--   enabled = 0             the user has taken it out of service. It does not
--                           report, cannot be commanded, and is not broken.
--
-- Only the third is a decision about the device's ROLE rather than about how
-- loudly to talk about it, which is why it needs a column of its own rather
-- than a fourth reading of `importance`.
--
-- NOT NULL DEFAULT 1 — every commissioned device is in service until somebody
-- says otherwise, which is true of all 38 live rows.
--
-- The authz row ships here rather than in a migration of its own because
-- Authz.requiredCap() is FAIL-CLOSED for anything unlisted: without it the new
-- command exists and refuses every caller, including an admin, which reads as a
-- broken button rather than as a permission. `device.manage` is the capability
-- device.update and device.ackCommission already use — taking a device out of
-- service is administration of the device, not control of it, so it sits with
-- renaming and re-siting rather than with switching it on.
-- ============================================================================

ALTER TABLE node ADD COLUMN enabled integer NOT NULL DEFAULT 1;

INSERT INTO authz_command (command, capability)
SELECT 'device.toggle', 'device.manage'
 WHERE NOT EXISTS (SELECT 1 FROM authz_command WHERE command = 'device.toggle');

-- The System Monitor's expanded inventory. 'read', matching system.status,
-- which already carries the counts this is the detail for — a list of what the
-- user switched off tells them nothing the summary above it did not.
INSERT INTO authz_command (command, capability)
SELECT 'system.disabledList', 'read'
 WHERE NOT EXISTS (SELECT 1 FROM authz_command WHERE command = 'system.disabledList');
