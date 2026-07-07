# Notes ↔ AI Agent — Chat Redesign

## Context / goal
Replace the per-card, single-value `status`/`reply` exchange with a single
**chat thread** between the user and the notes agent, shown as one collapsible
window at the top of the Notes page. Both sides post messages that **append**
(never overwrite) and scroll. **Posting a message wakes the agent** — there is no
"Run AI now" button. The conversation stays focused on software changes to flagged
items (a general-purpose assistant chat, if ever wanted, lives elsewhere).

Key model shift: the AI conversation becomes **server-authoritative, append-only**
(the headless agent writes server-side; the app writes from the client), while the
notes themselves stay local-first. This is the event-log shape that also sets up
future archival ([[project_notes_archive_scaling]]).

---

## 1. Data model
New table (server-authoritative, append-only). Migration `server/data/sql/add_note_message.sql`, DB-neutral:

```sql
CREATE TABLE IF NOT EXISTS note_message (
    message_id    TEXT    PRIMARY KEY,           -- uuid
    owner_user_id TEXT    NOT NULL,              -- whose conversation
    sender        TEXT    NOT NULL,              -- 'user' | 'ai'
    text          TEXT    NOT NULL,
    created_at    BIGINT  NOT NULL               -- epoch ms (ordering)
);
CREATE INDEX IF NOT EXISTS idx_note_message_owner ON note_message (owner_user_id, created_at);
```

- `note.status` / `status_at` / `reply` columns become **unused** (leave in place
  for now; optional follow-up migration to drop them). `note.flagged` and the flag
  affordances **stay** — flags are still how you point the agent at work.

---

## 2. Server — commands, event, trigger (Shared.js + Commands.js)

New commands (add to `COMMANDS`, with manifests so the MCP bridge auto-advertises them):
- **`CHAT_GET`** `{ user_id, limit? }` → `{ messages: [...] }` — recent messages for the owner, oldest→newest (default last ~100). effect `read`.
- **`CHAT_POST`** `{ text }` → `{ message }` — appends one message. **Sender is inferred from the caller's role**: a caller whose role includes `ai` posts as `sender='ai'`; everyone else posts as `sender='user'`. Broadcasts `CHAT_MESSAGE`. effect `write`.

New event:
- **`CHAT_MESSAGE`** `{ message }` — broadcast on every append so all clients append live (replaces `NOTE_STATUS_CHANGED`).

**Wake-on-post trigger (the heart of this):**
- In the `CHAT_POST` handler, **only when `sender==='user'`**, schedule the agent:
  a module-level debounce (`clearTimeout`+`setTimeout`, ~4s) calls an internal
  `_triggerNotesAgent(app)` that spawns `scripts/notes-agent.sh` detached
  (reuses today's `agentHandlers` spawn logic + the script's `flock`).
- **AI posts never trigger** → no agent self-loop. This is the critical guard.

Remove:
- `AGENT_RUN_NOTES` command + the "Run AI now" button path (posting replaces it).
  Keep the spawn logic, relocated into `_triggerNotesAgent`.
- `NOTE_SET_STATUS` command (agent now posts via `CHAT_POST`). `NOTE_GET_FLAGGED` stays.

Authz (`command_role`, via `seed_ai_agent.sql`): grant `chat.get`, `chat.post` to
role `ai`. `CHAT_GET`/`CHAT_POST` for humans are baseline `user`.

---

## 3. Agent — prompt + MCP tools (scripts/notes-agent.prompt.md)
The agent's MCP toolset becomes: `note_getFlagged` (unchanged), **`chat_get`**
(read recent conversation for context/approvals), **`chat_post`** (reply in the
thread; sender resolves to `ai`). Drop `note_setStatus`.

Rewrite the prompt loop:
1. `chat_get` (recent thread) + `note_getFlagged`.
2. Determine what's unaddressed: a flagged item with no agent message yet, or any
   **user** message newer than the agent's last `ai` message (approval, question,
   instruction).
3. For new flags / questions → investigate read-only, `chat_post` a concise
   proposal ending "reply `apply` and I'll implement & commit."
4. On a user `apply`/instruction → implement on `main`, one atomic commit per
   item (stage only changed files, never push), then `chat_post` the result with
   the commit hash. (Commit-to-main + clean-tree `APPLY_ALLOWED` gate unchanged.)
5. If nothing unaddressed, do nothing.

`scripts/notes-agent.sh`: swap the `note_setStatus` allowlist entry for
`chat_get`/`chat_post` (`mcp__auto-home__chat_get`, `mcp__auto-home__chat_post`).

---

## 4. Client (pageNotes.jsx + new component)
New **`NotesChat`** component — one collapsible window pinned at the top of the
Notes page:
- On open: `CHAT_GET` recent messages; render as a scrolling list (user vs ai
  styling), newest at bottom, auto-scroll on new.
- Input + send button. **Send → `CHAT_POST { text }`** (optimistic append, dedupe
  by `message_id`); the server-side trigger wakes the agent.
- **Collapse/expand toggle**, state persisted in localStorage (mirror the existing
  `loadCollapsed`/`saveCollapsed` pattern → a `chatCollapsed` key).
- Subscribe to `CHAT_MESSAGE` (rename/extend `NotesEventsContext`) to append AI
  and other-device messages live.

Remove from cards: the AI `status` badge, `ReplyLine`, the status show/hide
toggle (`hiddenStatus`), and the header "Run AI now" button (+ `runAgent`,
`agentNote`). **Keep**: flag (card + item) and the card body collapse/expand.

---

## 4a. Failure / out-of-tokens reporting (wrapper-level)
The agent can't report its own death (e.g. usage limit hit mid-run), so the
**wrapper** does it. `scripts/notes-agent.sh`:
- Capture `claude -p` exit code + output (already tee'd to the log).
- On **non-zero exit**, post a chat message *independently of the agent* via a
  tiny WS call using `AUTO_MCP_TOKEN` (same path as the round-trip demo) →
  `CHAT_POST`:
  - output matches `usage limit` / `rate limit` / `limit reached` / `quota`
    → "⚠️ Stopped — Claude usage limit looks reached. Check `/usage`; re-run
    after it resets."
  - otherwise → "⚠️ Run failed (exit N): \<last output line\>."
- Posted as sender `ai` (or a dedicated `system` sender, styled distinctly).
  **Loop-safe:** only `sender==='user'` posts trigger a run, so this notice never
  re-fires the agent.
- Best-effort: if the WS post fails (server down) it just logs — same as today.

This solves the "job silently stopped, had to log into Claude Code to discover
the limit was exhausted" problem: the reason now shows up in the app chat.

## 5. Edge cases / decisions
- **No agent self-loop:** AI posts don't trigger (sender check). Essential.
- **Rapid posts:** server debounce (~4s after last user post) → one run that
  `chat_get`s the whole recent thread. `flock` is the backstop.
- **Message posted while a run is active:** V1 — it's stored; the agent reads the
  full recent thread next run, so the next user post (or a later trigger) catches
  it. Possible enhancement: re-run if unaddressed user messages exist at run end.
- **History growth:** append-only; `CHAT_GET` caps to recent N. Real archival/
  windowing is the deferred [[project_notes_archive_scaling]] effort.
- **Sharing:** chat is per-owner (`owner_user_id`); not shared like notes.

---

## 6. Verification
1. Run `add_note_message.sql` + updated `seed_ai_agent.sql`; **restart Server.js**;
   rebuild client.
2. Flag an item, post "work on this" in the chat → agent wakes, a proposal appears
   as an AI post (no overwrite; it scrolls).
3. Post `apply` → agent implements, commits to `main`, posts the result + hash.
4. Confirm an **AI post does NOT** spawn another run (no loop) — check
   `logs/notes-agent.log` shows runs only after user posts.
5. Collapse/expand persists across reloads; messages survive reload (server-backed).
6. Failure reporting: force a failed run (e.g. an invalid model / revoked token to
   simulate) → confirm a ⚠️ message posts to the chat and does NOT trigger another run.

## Out of scope (future)
- General-purpose assistant chat (separate surface).
- Dropping the now-unused `note.status/status_at/reply` columns.
- Archival/windowing of the message log.
- Per-message item tagging (decided against — freeform).
