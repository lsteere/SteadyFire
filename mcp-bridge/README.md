# auto-mcp-bridge

Standalone MCP (Model Context Protocol) stdio server that exposes the home
server's command bus to AI agents. It connects to the running home server as an
ordinary WebSocket client (as the constrained `ai-agent` user) and forwards MCP
tool calls to `Commands.handle()`. The tool list is generated from the
server-side command **manifests** via the `mcp.getTools` command — nothing is
hardcoded here.

## One-time setup

1. Install deps (isolated from the home server core):
   ```bash
   cd mcp-bridge && npm install
   ```

2. Seed the AI identity + authorization (once):
   ```bash
   sudo -u postgres psql -d auto_db -f ../server/data/sql/seed_ai_agent.sql
   ```

3. Mint a long-lived token for the bridge and keep it secret. Generate a value
   (e.g. `uuidgen`) and insert it:
   ```sql
   -- expires_at / created_at are TEXT (ISO 8601) — plain string literals, DB-neutral.
   INSERT INTO session_token (token_id, user_id, expires_at, created_at)
   VALUES ('<SECRET-TOKEN>', 'User-ai-agent', '2099-01-01T00:00:00.000Z', '2026-06-02T00:00:00.000Z');
   ```

4. Find the `user_id` of the human whose notes the AI should manage:
   ```sql
   SELECT user_id, email, display_name FROM user_account WHERE role <> 'ai';
   ```

## Run / register

Configuration lives in the project `.env` (gitignored) so no secret ends up in
a committed file. Add:

```bash
AUTO_MCP_TOKEN=<SECRET-TOKEN>
AUTO_MCP_OWNER=User.019de1d4-...
# AUTO_MCP_URL=ws://localhost:8080      # optional; this is the default
# AUTO_MCP_INSECURE_TLS=1               # only for wss:// with a self-signed cert
```

The project `.mcp.json` (already created) launches the bridge with Node's
built-in `--env-file`, which loads `.env` into the bridge's environment:

```json
{
  "mcpServers": {
    "auto-home": {
      "command": "node",
      "args": [
        "--env-file=/home/lsteere/auto/.env",
        "/home/lsteere/auto/mcp-bridge/server.js"
      ]
    }
  }
}
```

Note: `--env-file` does not override variables already set in the environment,
so the bridge values must come from `.env` (not Claude Code's `${...}`
expansion, which would set an empty value that wins).

## Tools exposed (v1)

- `note_getFlagged` — list flagged notes/to-dos for the owner (read-only).
- `chat_get` — read recent messages in the AI conversation (read-only).
- `chat_post` — append a message to the AI conversation (the agent's reply).

Device-control commands are not advertised (no manifest) and the `ai` role is
denied every elevated command by the central check in `Commands.handle()`.
