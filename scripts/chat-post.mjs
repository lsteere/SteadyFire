// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// Post a single message to the AI conversation from the wrapper (e.g. a
// failure / out-of-tokens notice) — independent of the agent process, which may
// have died. Uses the ai-agent token from .env via `node --env-file`.
//   usage: node --env-file=.env chat-post.mjs "<text>" [sender]
import { randomUUID } from 'crypto';

const URL    = process.env.AUTO_MCP_URL   || 'ws://localhost:8080';
const TOKEN  = process.env.AUTO_MCP_TOKEN;
const OWNER  = process.env.AUTO_MCP_OWNER;
const text   = process.argv[2] || '';
const sender = process.argv[3] || 'system';

if (!TOKEN || !OWNER || !text) process.exit(0);

const ws = new WebSocket(URL);
const id = randomUUID();
const done = () => { try { ws.close(); } catch {} process.exit(0); };

ws.addEventListener('open', () => {
    ws.send(JSON.stringify({
        id, command: 'chat.post',
        params: { text, user_id: OWNER, sender },
        token: TOKEN,
    }));
});
ws.addEventListener('message', done);
ws.addEventListener('error', done);
setTimeout(done, 5000);
