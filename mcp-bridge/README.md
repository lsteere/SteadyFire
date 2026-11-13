# auto-mcp-bridge

Standalone MCP (Model Context Protocol) stdio server that exposes the home
server's command bus to AI agents. It connects to the running home server as an
ordinary WebSocket client (as the constrained `ai-agent` user) and forwards MCP
tool calls to `Commands.handle()`. The tool list is generated from the
server-side command **manifests** via the `mcp.getTools` command — nothing is
hardcoded here.

## One-time setup

The examples below use the default **SQLite** database (`config.json` → `db.path`,
`./data/auto.db` in a source checkout, `/opt/steadyfire/data/auto.db` on an
install) via the `sqlite3` CLI. For a PostgreSQL install run the same SQL through
`psql` instead — the statements are DB-neutral.

1. Install deps (isolated from the home server core):
   ```bash
   cd mcp-bridge && npm install
   ```

2. **The `ai-agent` identity is seeded automatically** by migration
   `0011_seed-ai-agent`, applied at server startup — there is nothing to run.
   It creates the constrained service account `User-ai-agent` (role `ai`) the
   bridge authenticates as. (Older hand-provisioned boxes already carry this row;
   the migration is a no-op there.)

3. Mint a long-lived token for the bridge and keep it secret. Generate a value
   and insert it against the running server's database:
   ```bash
   TOKEN=$(openssl rand -hex 32)
   DIGEST="sha256:$(printf %s "$TOKEN" | sha256sum | cut -d' ' -f1)"
   sqlite3 ./data/auto.db "INSERT INTO session_token (token_id, user_id, expires_at, created_at)
     VALUES ('$DIGEST', 'User-ai-agent', '2099-01-01T00:00:00.000Z', '2026-06-02T00:00:00.000Z');"
   echo "AUTO_MCP_TOKEN=$TOKEN"   # copy this into .env (step below)
   ```
   `token_id` / `expires_at` / `created_at` are TEXT (ISO 8601) — plain string
   literals, DB-neutral. `token_id` holds the token's DIGEST, never the token,
   so the database (and every backup of it) holds no working sign-in. A raw
   token inserted by mistake still works after the next restart, which digests
   it.

4. Find the `user_id` of the human whose organizer the AI should manage — its
   `AUTO_MCP_OWNER`. On a single-user home this is just your admin account:
   ```bash
   sqlite3 -header ./data/auto.db "SELECT user_id, email, display_name FROM user_account WHERE role <> 'ai';"
   ```

## Run / register

Configuration lives in the project `.env` (gitignored) so no secret ends up in
a committed file. Add:

```bash
AUTO_MCP_TOKEN=<SECRET-TOKEN>
AUTO_MCP_OWNER=User.019de1d4-...
# AUTO_MCP_URL=ws://localhost:8443      # optional; this is the default (pwaPort)
# AUTO_MCP_INSECURE_TLS=1               # only for wss:// with a self-signed cert
```

If the server has `tls` set in `config.json`, 8443 speaks only HTTPS: use
`AUTO_MCP_URL=wss://localhost:8443` with `AUTO_MCP_INSECURE_TLS=1` (the
certificate names the server's host, not `localhost`).

The project `.mcp.json` (already created) launches the bridge with Node's
built-in `--env-file`, which loads `.env` into the bridge's environment:

```json
{
  "mcpServers": {
    "auto-home": {
      "command": "node",
      "args": [
        "--env-file=/path/to/auto/.env",
        "/path/to/auto/mcp-bridge/server.js"
      ]
    }
  }
}
```

Note: `--env-file` does not override variables already set in the environment,
so the bridge values must come from `.env` (not Claude Code's `${...}`
expansion, which would set an empty value that wins).

## Tools exposed

Whatever `mcp.getTools` returns for the `ai` role — every command with a
manifest whose capability the role holds. Today that is the organizer tools
(`organizer_getActive`, `organizer_getArchived`, `organizer_create`,
`organizer_addItems`). They were `note_*` before migration 5005;
update any `AUTO_MCP_TOOLS` allowlist that still names the old tools.

Device-control commands are not advertised (no manifest) and the `ai` role is
denied every elevated command by the central check in `Commands.handle()`.
