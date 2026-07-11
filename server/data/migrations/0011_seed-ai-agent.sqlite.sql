-- ============================================================================
-- 0011 — Seed the AI-agent identity used by the MCP bridge
-- ============================================================================
-- The MCP bridge (mcp-bridge/) authenticates to the command bus as a single,
-- well-known service account. Before this migration that identity existed only
-- on the developer DB (seeded by hand), so a fresh install had no account for a
-- local AI agent to connect as — the "Connect a local AI agent" path in the
-- README could never work out of the box. This ships it on every install.
--
-- Safety: the `ai` role is denied every elevated command by the central check
-- in Commands.handle(), and only a small, explicitly advertised tool set (notes
-- + chat in v1) is reachable. This row grants an IDENTITY, not capability.
--
-- No token is seeded here on purpose: a session token is a per-install secret
-- and must never be shared across installs via a committed migration. The token
-- is minted per box (server bootstrap / in-app AI card).
--
-- display_name is display-only — the bridge stamps the real agent label/model
-- onto each chat message per run — so a neutral 'AI Agent' is used here.
-- INSERT OR IGNORE makes this a no-op on any box already carrying the row
-- (e.g. the developer DB, whose display_name stays 'Claude Code').
-- ============================================================================

INSERT OR IGNORE INTO user_account (user_id, email, display_name, role, created_at)
VALUES ('User-ai-agent', 'ai-agent@local', 'AI Agent', 'ai', '2026-06-02T19:29:01.000Z');
