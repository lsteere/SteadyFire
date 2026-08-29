// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// commandWiring.test.js
// ============================================================================
// Every COMMANDS entry must have a handler, and every handler must be keyed on
// a real COMMANDS entry. Both halves fail silently: a command with no handler
// builds clean, passes every test, and only fails when somebody triggers the
// one path that sends it — where it surfaces as UNKNOWN_COMMAND, an error about
// our wiring wearing the costume of a device fault.
//
// Found six on the day it was written. Five were dead constants nobody called;
// the sixth, `endpoint.setLocation`, had a live `send()` in App.jsx that could
// never have succeeded — reachable only because the function holding it was
// itself dead, which is the kind of luck a test should not depend on.
//
// ⚠ IT DOES NOT ASSERT THE OTHER DIRECTION — that every command has a caller.
// That is not detectable here and the attempt would be wrong: Mcp.js turns every
// registered command into an MCP tool descriptor, so a handler with no
// `COMMANDS.X` reference anywhere in the client is still perfectly reachable by
// an AI caller. 24 commands are in exactly that state today and all of them
// work. A command that is REDUNDANT rather than unreachable — the real reason
// node.checkFirmware was retired — is a design judgement no scanner can make.
//
// Reads the source as text rather than importing it, so it covers .jsx that
// `node --test` could never load.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';
import fs     from 'node:fs';
import path   from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT        = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HANDLER_DIR = path.join(ROOT, 'server/classes/client/command');

// The COMMANDS block, read as text. Importing it would give the values but not
// let us tell a declaration from a use, and the handler side is keyed on the
// NAME (COMMANDS.FOO) rather than the value.
function commandKeys() {
    const src   = fs.readFileSync(path.join(ROOT, 'shared/Shared.js'), 'utf8');
    const start = src.indexOf('export const COMMANDS');
    assert.notEqual(start, -1, 'COMMANDS block not found in shared/Shared.js');
    const block = src.slice(start, src.indexOf('\n};', start));
    return [...block.matchAll(/^\s{4}([A-Z][A-Z0-9_]*):\s*'([^']+)'/gm)]
        .map(m => ({ key: m[1], value: m[2] }));
}

// `[COMMANDS.FOO]: async (…)` — the one registration form every handler module
// uses. A new form would read as "no handler" here, which is the safe direction
// to be wrong in: it fails loudly and gets this regex updated.
function registeredKeys() {
    const found = new Map();   // key → file
    for (const file of fs.readdirSync(HANDLER_DIR).filter(f => f.endsWith('.js'))) {
        const src = fs.readFileSync(path.join(HANDLER_DIR, file), 'utf8');
        for (const m of src.matchAll(/\[COMMANDS\.([A-Z][A-Z0-9_]*)\]\s*:/g)) {
            found.set(m[1], file);
        }
    }
    return found;
}

test('every command constant has a handler', () => {
    const registered = registeredKeys();
    const missing = commandKeys()
        .filter(c => !registered.has(c.key))
        .map(c => `${c.key} ('${c.value}')`);

    assert.deepEqual(missing, [],
        `COMMANDS entries with no handler in server/classes/client/command/ — ` +
        `either wire one up or delete the constant:\n  ${missing.join('\n  ')}`);
});

test('every handler is keyed on a real command constant', () => {
    const known = new Set(commandKeys().map(c => c.key));
    const stale = [...registeredKeys()]
        .filter(([key]) => !known.has(key))
        .map(([key, file]) => `${file}: COMMANDS.${key}`);

    // A handler keyed on a constant that no longer exists registers under
    // `undefined` and answers nothing — and the module still loads.
    assert.deepEqual(stale, [],
        `handlers keyed on a COMMANDS entry that does not exist:\n  ${stale.join('\n  ')}`);
});
