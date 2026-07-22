// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { CommandError, ROOT_PATH } from './_shared.js';
import { COMMANDS, ERRORS, EVENTS } from '../../../../shared/Shared.js';
import { buildCid, log } from '../../../../shared/Utils.js';
import { ENTITY } from '../../../../shared/cid.js';
import { spawn } from 'child_process';
import path from 'path';

// ============================================================================
// CHAT HANDLERS — the AI conversation thread (server-authoritative, append-only)
// ============================================================================
// A user post wakes the notes agent (debounced). The agent posts back via the
// same command (sender resolved from its 'ai' role), which does NOT wake it —
// preventing a self-loop. The wrapper can post 'system' notices (e.g. failures).

// Debounced watch so a burst of user posts results in ONE run that reads the
// whole recent thread. The script's own flock is the backstop against overlap.
let _agentTimer = null;
function _fireNotesAgent(app) {
    clearTimeout(_agentTimer);
    _agentTimer = setTimeout(() => {
        const script = path.join(ROOT_PATH, 'scripts', 'notes-agent.sh');
        const child  = spawn('bash', [script], {
            cwd: ROOT_PATH, detached: true, stdio: 'ignore',
        });
        child.unref();
        log(app, 'INFO', 'Commands', 'Notes agent woken by chat post');
    }, 4000);
}

export function chatHandlers(app) {

    function _deserialize(row) {
        return {
            message_id:  row.message_id,
            sender:      row.sender,
            text:        row.text,
            created_at:  Number(row.created_at),
            agent_label: row.agent_label ?? null,   // which service produced an 'ai' message
            agent_model: row.agent_model ?? null,   // ...and which model (display-only)
        };
    }

    // Resolve who is posting: callers holding the 'ai' role (the agent via the
    // bridge, and the wrapper) post as the AI side; everyone else as the user.
    function _isAgent(user) {
        return user?.role === 'ai';
    }

    return {

        [COMMANDS.CHAT_GET]: {
            manifest: {
                description: 'Recent messages in the AI conversation for the owner, oldest first. ' +
                    'Page back through history with the `before` cursor.',
                effect: 'read',
                params: {
                    user_id: { type: 'string', description: 'Owner id (agent only; humans use their token)' },
                    limit:   { type: 'integer', min: 1, max: 500 },
                    before:  { type: 'integer', description: 'Only messages older than this epoch-ms cursor (scroll-back)' },
                },
                returns: { messages: 'array of { message_id, sender, text, created_at, agent_label, agent_model }' },
            },
            handler: async (params, user) => {
                const owner  = _isAgent(user) ? params.user_id : user.user_id;
                const limit  = Math.min(params.limit ?? 100, 500);
                const before = params.before;
                // Newest `limit` rows (optionally older than the cursor), then
                // reverse to oldest-first for display.
                const rows = before != null
                    ? await app.Database.all(
                        `SELECT * FROM note_message WHERE owner_user_id = ? AND created_at < ?
                          ORDER BY created_at DESC LIMIT ?`,
                        [owner, before, limit])
                    : await app.Database.all(
                        `SELECT * FROM note_message WHERE owner_user_id = ?
                          ORDER BY created_at DESC LIMIT ?`,
                        [owner, limit]);
                return { messages: rows.map(_deserialize).reverse() };
            },
        },

        [COMMANDS.CHAT_POST]: {
            manifest: {
                description: 'Append a message to the AI conversation. A user post wakes the agent; ' +
                    'agent/system posts do not. Sender is set from the caller (humans=user).',
                effect: 'write',
                params: {
                    text:        { type: 'string', required: true, description: 'Message body' },
                    user_id:     { type: 'string', description: 'Owner id (agent only)' },
                    sender:      { type: 'string', enum: ['ai', 'system'], description: 'Agent only; default ai' },
                    agent_label: { type: 'string', description: 'Agent only; service name, injected by the bridge (e.g. "Claude Code")' },
                    agent_model: { type: 'string', description: 'Agent only; model name, injected by the bridge (e.g. "Opus 4.8")' },
                },
                returns: { message: '{ message_id, sender, text, created_at, agent_label, agent_model }' },
            },
            handler: async (params, user) => {
                const isAgent = _isAgent(user);
                const owner   = isAgent ? params.user_id : user.user_id;
                const sender  = isAgent ? (params.sender === 'system' ? 'system' : 'ai') : 'user';
                if (!owner) throw new CommandError(ERRORS.MISSING_PARAMS, 'owner user_id required');

                // Identity is display-only attribution for 'ai' replies. Trusted
                // only from an agent caller (the bridge stamps it from its env) and
                // only meaningful on 'ai' messages — never on user/system rows.
                const message = {
                    message_id:  buildCid(ENTITY.MESSAGE),
                    sender,
                    text:        String(params.text),
                    created_at:  Date.now(),
                    agent_label: (isAgent && sender === 'ai' && params.agent_label) ? String(params.agent_label) : null,
                    agent_model: (isAgent && sender === 'ai' && params.agent_model) ? String(params.agent_model) : null,
                };
                await app.Database.run(
                    `INSERT INTO note_message (message_id, owner_user_id, sender, text, created_at, agent_label, agent_model)
                     VALUES (?, ?, ?, ?, ?, ?, ?)`,
                    [message.message_id, owner, message.sender, message.text, message.created_at,
                     message.agent_label, message.agent_model]
                );
                app.broadcastEvent(EVENTS.CHAT_MESSAGE, { owner_user_id: owner, message });

                // Only a human post wakes the agent — never an ai/system post.
                if (sender === 'user') _fireNotesAgent(app);

                return { message };
            },
        },

    };
}
