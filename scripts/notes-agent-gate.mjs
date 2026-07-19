// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// notes-agent-gate.mjs — cheap, non-LLM pre-check for the notes agent
// ============================================================================
// The notes agent (claude -p) is a COLD START every run: it re-ingests the
// system prompt, CLAUDE.md, the MCP tool catalogue and the agent prompt — all
// uncached. Spawning it for a wake that has nothing to do is pure wasted
// tokens. This script answers, over a plain WS call
// (no model), the same question the agent's prompt asks in Step 2:
//
//   Is there anything NEWER than the agent's last reply to act on?
//     • a `user` chat message after the last `ai` message, OR
//     • a flagged card updated after the last `ai` message.
//
// It prints ONE word to stdout, which the wrapper uses to decide whether — and
// with which model — to spawn claude:
//     idle     → nothing to do; skip the run entirely.
//     propose  → new flagged items only (no user approval possible) → the run
//                can only PROPOSE (read-only). Safe to use a cheaper model.
//     respond  → a new user message exists (possible "apply" approval) → use the
//                strong model, since this run may edit + commit code.
//
// The 'propose' tier can NEVER apply code (applies require a user approval,
// which always yields 'respond'), so routing it to a cheaper model is safe.
//
//   usage: node --env-file=.env notes-agent-gate.mjs
// ============================================================================
import { randomUUID } from 'crypto';

const URL   = process.env.AUTO_MCP_URL   || 'ws://localhost:8080';
const TOKEN = process.env.AUTO_MCP_TOKEN;
const OWNER = process.env.AUTO_MCP_OWNER;

// Fail SAFE: if we can't determine state, emit 'respond' so the agent still
// runs (never silently drop real work because the gate hiccuped).
function emit(tier) { process.stdout.write(tier); process.exit(0); }
if (!TOKEN || !OWNER) emit('respond');

const ws   = new WebSocket(URL);
const reqs = new Map();   // id → resolve

function call(command, params) {
    return new Promise((resolve) => {
        const id = randomUUID();
        reqs.set(id, resolve);
        ws.send(JSON.stringify({ id, command, params, token: TOKEN }));
    });
}

ws.addEventListener('message', (ev) => {
    let msg; try { msg = JSON.parse(ev.data.toString()); } catch { return; }
    if (msg.event) return;
    const r = reqs.get(msg.id);
    if (!r) return;
    reqs.delete(msg.id);
    r(msg.success ? (msg.data ?? {}) : null);
});
ws.addEventListener('error', () => emit('respond'));
// Watchdog: never hang the timer waiting on a wedged socket.
setTimeout(() => emit('respond'), 8000);

ws.addEventListener('open', async () => {
    try {
        const [chat, flagged] = await Promise.all([
            call('chat.get',        { user_id: OWNER, limit: 100 }),
            call('note.getFlagged', { user_id: OWNER }),
        ]);
        const messages = chat?.messages ?? [];
        const cards    = flagged?.cards  ?? [];

        // The agent only acts on input newer than its own last reply.
        const lastAi = messages
            .filter(m => m.sender === 'ai')
            .reduce((max, m) => Math.max(max, Number(m.created_at) || 0), 0);

        const hasNewUser = messages.some(
            m => m.sender === 'user' && (Number(m.created_at) || 0) > lastAi);
        const hasNewFlag = cards.some(
            c => (Number(c.updated_at) || 0) > lastAi);

        try { ws.close(); } catch { /* ignore */ }
        emit(hasNewUser ? 'respond' : hasNewFlag ? 'propose' : 'idle');
    } catch {
        emit('respond');
    }
});
