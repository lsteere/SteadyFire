-- ============================================================================
-- 2006 — drop the seeded AI agent account   (schema v2.6)
-- Hand-written data/schema migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- 2002_seed shipped a 'Claude Code' machine account (User-ai-agent, role 'ai')
-- captured from the development box. Every fresh install therefore came up with
-- a second user nobody created, in the user admin list, for an AI agent that
-- install has no way to reach.
--
-- ⚠ 2002 CANNOT BE EDITED — the Migrator checksum-verifies applied migrations
-- and hard-fails on drift, and every existing box has already applied it. The
-- seed is corrected forward, here, like any other shipped mistake.
--
-- ★ THE session_token GUARD IS THE WHOLE POINT. The mcp-bridge authenticates as
-- this account with a session token (AUTO_MCP_TOKEN), so on a box where an agent
-- HAS been wired up, deleting the row would silently break it — and there is no
-- supported way to recreate an 'ai' account (authz_role.is_assignable = 0, so
-- USER_UPDATE_ROLE refuses the role). A token is the only durable evidence that
-- someone actually connected an agent, as opposed to inheriting the seed row.
--
-- ⚠ Deliberately does NOT check expiry, unlike UserService.hasActiveAiAgent().
-- The two ask different questions: that one asks "can an agent talk to us right
-- now" (so it must be current), this one asks "did anyone ever wire one up" —
-- and an expired token answers yes. Deleting an account over a lapsed token
-- would destroy a setup that only needed a new one.
--
-- Fresh installs and boxes that never used it: gone.
-- Boxes with a live agent: untouched.
DELETE FROM user_account
 WHERE user_id = 'User-ai-agent'
   AND NOT EXISTS (
       SELECT 1 FROM session_token WHERE user_id = 'User-ai-agent'
   );
