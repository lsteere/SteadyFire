# Notes agent

Runs Claude Code **headless** on the Pi to converse about flagged notes.
**Triggered by chat:** when the user posts a message in the Notes chat
(`chat.post`), the server wakes this script (debounced ~4s; `flock` prevents
overlapping runs). The chat post is the only trigger — the agent comes alive
when you talk to it, and idles otherwise.

The loop (all via the chat thread — `chat_get` to read, `chat_post` to reply):

1. **Propose:** for a newly flagged item or a user question, investigate the code
   read-only and post a concise proposal ending *"Reply `apply` and I'll
   implement & commit."*
2. **You reply** `apply` (or `yes`, or a specific instruction) in the chat.
3. **Apply (gated):** implements the change per `CLAUDE.md` directly on `main`,
   **one atomic commit per note** (stages only the files it changed; never
   pushes), then posts the result + commit hash.

The agent only acts on input newer than its last message, so answered items
aren't re-processed. No branches, no merges — each approved note is a small,
revertable commit on `main`, the same way you commit interactively.

## Files
- `notes-agent.prompt.md` — the agent's instructions (its behavior spec).
- `notes-agent.sh` — wrapper: lock, PATH, clean-tree gate, logging, runs `claude -p`;
  on failure (e.g. usage limit) posts a ⚠️ notice to the chat via `chat-post.mjs`.
- `chat-post.mjs` — tiny WS helper the wrapper uses to post a failure/notice
  message independent of the (possibly dead) agent.

## Safety
- **Tools are restricted** (note_getFlagged + chat_get/chat_post + Read/Grep/Glob/
  Edit/Write + a small git allowlist: status/diff/add/commit/log). No `git push`,
  no arbitrary shell.
- **One atomic commit per note**, staging only the files it changed — so each
  change is small and easy to `git revert`, and unrelated work is never bundled.
- **Applies require a clean tree on `main`.** If the repo has uncommitted work
  (e.g. mid-development), the wrapper sets `APPLY_ALLOWED=false` and the agent
  only reports — it will not commit on top of your in-progress edits. Commit or
  stash your own work before a run if you want it to apply.
- A `flock` prevents overlapping runs; the wrapper skips if the home server
  (port 8080) is down.

## Prerequisites
- The MCP bridge works (`.mcp.json`, `.env` with `AUTO_MCP_TOKEN` /
  `AUTO_MCP_OWNER`, `mcp-bridge` deps installed). See `../mcp-bridge/README.md`.
- The `claude` CLI is logged in as user `lsteere`.

## Test by hand
Run the wrapper directly and watch the log:
```bash
/home/lsteere/auto/scripts/notes-agent.sh
tail -n 50 /home/lsteere/auto/logs/notes-agent.log
```

## Tuning
- **Model/cost:** the wrapper picks the model per run from the gate tier
  (`notes-agent-gate.mjs`) — a cheaper model when a run can only propose, the
  strong model when it may apply. Adjust the `MODEL_ID` choices in
  `notes-agent.sh` to change which models are used.
