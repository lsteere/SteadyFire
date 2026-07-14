-- ============================================================================
-- 0014 — Roles gain an explicit numeric TIER (ladder rank).
--
-- role_name is just a label; tier is the real ladder position, 1 = most
-- privileged:  dev=1  →  admin=2  →  user=3.
-- Off-ladder machine identities (is_assignable = 0, e.g. 'ai') carry a high
-- sentinel tier and never match ladder comparisons — they are exact-match
-- only (see Authz.roleAtLeast()).
--
-- Enforcement stays capability-set membership (authz_role_grant /
-- authz_command); tier exists for ladder comparisons — "admin or above"
-- alert targeting, display ordering — never string-matching role names.
--
-- 0013 shipped this column as display-oriented sort_order (user=1 … dev=3);
-- it is renamed and renumbered here to privilege rank.
-- ============================================================================

ALTER TABLE authz_role RENAME COLUMN sort_order TO tier;

UPDATE authz_role SET tier = 1 WHERE role_name = 'dev';
UPDATE authz_role SET tier = 3 WHERE role_name = 'user';
-- admin stays 2; 'ai' keeps the off-ladder sentinel 99.
