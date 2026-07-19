// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { manifestToMcpTool } from './_shared.js';
import { COMMANDS } from '../../../../shared/Shared.js';

// ============================================================================
// MCP HANDLERS — AI-agnostic interface meta commands
// ============================================================================
// Exposes the command manifests (filtered to what the caller's role permits) as
// MCP tool descriptors, so the standalone MCP bridge can advertise tools without
// duplicating any contract — the manifest is the single source of truth.

export function mcpHandlers(app) {
    return {
        [COMMANDS.MCP_GET_TOOLS]: {
            manifest: {
                description: 'List the command tools this caller may invoke, as MCP tool ' +
                    'descriptors derived from each command manifest.',
                effect: 'read',
                params: {},
                returns: { tools: 'array of MCP tool descriptors' },
            },
            handler: async (_params, user) => {
                const cmds  = app.Commands;
                const caps  = user?.caps ?? app.Authz.capsForRole(user?.role);
                const tools = [];
                for (const [command, manifest] of Object.entries(cmds.manifests)) {
                    if (!manifest) continue;
                    if (command === COMMANDS.MCP_GET_TOOLS) continue; // meta, not an AI tool
                    // Only advertise tools the caller can actually invoke.
                    if (!caps.has(app.Authz.requiredCap(command))) continue;
                    tools.push(manifestToMcpTool(command, manifest));
                }
                return { tools };
            },
        },
    };
}
