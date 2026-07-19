#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// AUTO MCP BRIDGE
// ============================================================================
// Standalone stdio MCP server that exposes the home-automation command bus to
// AI agents. It connects to the running home server as an ordinary WebSocket
// client (authenticated as the constrained 'ai-agent' user) and forwards each
// MCP tool call to Commands.handle() over that connection.
//
// The tool catalogue is NOT hardcoded: the bridge calls the mcp.getTools
// command, which returns MCP tool descriptors derived from each command's
// server-side manifest (filtered to what the ai-agent role permits). The
// manifest is the single source of truth — new manifest-backed, role-granted
// commands appear here automatically.
//
// Environment:
//   AUTO_MCP_URL           WebSocket URL of the home server (default ws://localhost:8080)
//   AUTO_MCP_TOKEN         session token for the ai-agent user (required)
//   AUTO_MCP_OWNER         user_id whose notes the AI manages; injected as
//                          user_id into tool calls that declare it
//   AUTO_MCP_AGENT_LABEL   service name shown for this agent's chat replies (e.g.
//                          "Claude Code"); injected as agent_label where declared
//   AUTO_MCP_AGENT_MODEL   model name shown for this agent's chat replies (e.g.
//                          "Opus 4.8"); injected as agent_model where declared
//   AUTO_MCP_INSECURE_TLS  set to '1' to accept self-signed certs (wss://localhost)
// ============================================================================

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import WebSocket from 'ws';
import { randomUUID } from 'crypto';

const SERVER_URL = process.env.AUTO_MCP_URL   || 'ws://localhost:8080';
const TOKEN      = process.env.AUTO_MCP_TOKEN || '';
const OWNER      = process.env.AUTO_MCP_OWNER || '';

// Optional per-consumer tool allowlist (comma-separated MCP tool names, e.g.
// "note_getFlagged,chat_get,chat_post"). The server's manifest advertises every
// role-granted command, but a narrow consumer (the notes agent uses just 3) pays
// for all those schemas in its context on every cold-start run. When set, the
// bridge advertises ONLY these tools — a big per-run token saving. Unset = the
// full catalogue (unchanged behaviour for the interactive / claude.ai path).
const TOOL_ALLOW = new Set(
    (process.env.AUTO_MCP_TOOLS || '')
        .split(',').map(s => s.trim()).filter(Boolean)
);

function warn(msg) { process.stderr.write(`[auto-mcp-bridge] ${msg}\n`); }

if (!TOKEN) {
    warn('AUTO_MCP_TOKEN is required');
    process.exit(1);
}

// Params the bridge supplies itself (and therefore hides from the AI's schema).
// Each maps to an env-backed value; a tool receives an injected param only if it
// declares that param in its manifest AND the value is non-empty. This is the
// trust boundary for agent identity: agent_label/agent_model come from this
// process's env, never from anything the LLM wrote.
const INJECTED = new Map([
    ['user_id',     OWNER],
    ['agent_label', process.env.AUTO_MCP_AGENT_LABEL || ''],
    ['agent_model', process.env.AUTO_MCP_AGENT_MODEL || ''],
]);

// ----------------------------------------------------------------------------
// Minimal request/response WebSocket client for the home command bus.
// Envelope matches ClientConnector: send { id, command, params, token },
// receive { id, success, data } | { id, success:false, error:{code,message} }.
// ----------------------------------------------------------------------------

class HomeClient {
    constructor(url) {
        this._url     = url;
        this._ws      = null;
        this._pending = new Map();   // id → { resolve, reject }
        this._ready   = null;
    }

    connect() {
        if (this._ready) return this._ready;
        this._ready = new Promise((resolve, reject) => {
            const opts = process.env.AUTO_MCP_INSECURE_TLS === '1'
                ? { rejectUnauthorized: false } : {};
            this._ws = new WebSocket(this._url, opts);
            this._ws.on('open', () => resolve());
            this._ws.on('error', (err) => { reject(err); this._failAll(err); });
            this._ws.on('close', () => {
                this._ready = null;                       // allow reconnect on next send
                this._failAll(new Error('connection closed'));
            });
            this._ws.on('message', (buf) => this._onMessage(buf));
        });
        return this._ready;
    }

    _onMessage(buf) {
        let msg;
        try { msg = JSON.parse(buf.toString()); } catch { return; }
        if (msg.event) return;                            // server-pushed event — ignore
        const p = this._pending.get(msg.id);
        if (!p) return;
        this._pending.delete(msg.id);
        if (msg.success) p.resolve(msg.data ?? {});
        else p.reject(new Error(msg.error?.message || msg.error?.code || 'command failed'));
    }

    _failAll(err) {
        for (const p of this._pending.values()) p.reject(err);
        this._pending.clear();
    }

    async send(command, params = {}) {
        await this.connect();
        const id = randomUUID();
        return new Promise((resolve, reject) => {
            this._pending.set(id, { resolve, reject });
            this._ws.send(JSON.stringify({ id, command, params, token: TOKEN }));
        });
    }
}

const home = new HomeClient(SERVER_URL);

// ----------------------------------------------------------------------------
// Tool catalogue, fetched from the server manifest via mcp.getTools.
// ----------------------------------------------------------------------------

const toolCommands = new Map();   // mcp tool name → command string
const toolInjected = new Map();   // mcp tool name → injected param keys it declares

function stripInjected(inputSchema) {
    const properties = { ...(inputSchema?.properties ?? {}) };
    const injected = [];   // injected keys this tool declares (to fill in at call time)
    for (const k of INJECTED.keys()) {
        if (k in properties) injected.push(k);
        delete properties[k];
    }
    const required = (inputSchema?.required ?? []).filter(k => !INJECTED.has(k));
    return { schema: { type: 'object', properties, required }, injected };
}

async function loadTools() {
    const { tools = [] } = await home.send('mcp.getTools', {});
    toolCommands.clear();
    toolInjected.clear();
    const advertised = TOOL_ALLOW.size ? tools.filter(t => TOOL_ALLOW.has(t.name)) : tools;
    return advertised.map(t => {
        const { schema, injected } = stripInjected(t.inputSchema);
        toolCommands.set(t.name, t.command);
        if (injected.length) toolInjected.set(t.name, injected);
        return { name: t.name, description: t.description, inputSchema: schema };
    });
}

// ----------------------------------------------------------------------------
// MCP server (stdio).
// ----------------------------------------------------------------------------

const mcp = new Server(
    { name: 'auto-home', version: '0.1.0' },
    { capabilities: { tools: {} } }
);

mcp.setRequestHandler(ListToolsRequestSchema, async () => {
    return { tools: await loadTools() };
});

mcp.setRequestHandler(CallToolRequestSchema, async (req) => {
    const { name, arguments: args = {} } = req.params;

    if (!toolCommands.has(name)) await loadTools();      // refresh if unseen
    const command = toolCommands.get(name);
    if (!command) {
        return { isError: true, content: [{ type: 'text', text: `Unknown tool: ${name}` }] };
    }

    const params = { ...args };
    for (const k of toolInjected.get(name) ?? []) {
        delete params[k];                 // drop any value the LLM tried to smuggle
        const v = INJECTED.get(k);
        if (v) params[k] = v;             // stamp the trusted env value
    }

    try {
        const data = await home.send(command, params);
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
    } catch (err) {
        return { isError: true, content: [{ type: 'text', text: `Error: ${err.message}` }] };
    }
});

async function main() {
    await home.connect();
    await mcp.connect(new StdioServerTransport());
    warn(`connected to ${SERVER_URL}`);
}

main().catch((err) => {
    warn(`fatal: ${err.message}`);
    process.exit(1);
});
