// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// editorSaves.test.js — design/Save_Rules_Design.md §4.7
// ============================================================================
// An EDITOR is a page with a header Save (it renders parts/buttonSave.jsx):
// nothing on it is kept until Save. Its failures here are silent — the build
// is green and every write succeeds; the page just lies about what is kept.
//
//   1. No editor reaches a module that writes on its own. The Group page did:
//      its sheets saved at once under a Discard prompt that said otherwise.
//      A write an editor's parts may send is a READ or one of rule 6's
//      ACTIONS, which happen at once on every page by design.
//   2. An editor has the leave-page guard, or Back drops its draft unasked.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';
import fs     from 'node:fs';
import path   from 'node:path';
import { fileURLToPath } from 'node:url';
import { isReadCommand } from '../shared/Shared.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC  = path.join(ROOT, 'client', 'src');
const SAVE_BUTTON = path.join(SRC, 'parts', 'buttonSave.jsx');

function sourceFiles(dir = SRC, out = []) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) sourceFiles(p, out);
        else if (/\.jsx?$/.test(e.name)) out.push(p);
    }
    return out;
}

const _text = new Map();
const text = f => {
    if (!_text.has(f)) {
        _text.set(f, fs.readFileSync(f, 'utf8')
            .replace(/\/\*[\s\S]*?\*\//g, '')
            .replace(/(^|[^:'"`])\/\/.*$/gm, '$1'));
    }
    return _text.get(f);
};

function localImports(f) {
    const out = [];
    for (const m of text(f).matchAll(/from\s+'(\.[^']+)'/g)) {
        const p = path.resolve(path.dirname(f), m[1]);
        if (fs.existsSync(p)) out.push(p);
    }
    return out;
}

// Wire names, from the one COMMANDS table.
const WIRE = Object.fromEntries([...fs.readFileSync(path.join(ROOT, 'shared', 'Shared.js'), 'utf8')
    .matchAll(/^\s+([A-Z_]+):\s+'([^']+)'/gm)].map(m => [m[1], m[2]]));

// Rule 6: these happen at once, in an editor too.
const ACTIONS = [
    /^routine\.(run|stop)$/,                                      // run a routine
    /^(cluster\.(toggle|setState)|device\.toggle|kit\.operate)$/, // operate a device
    /\.toggle$/,                                                  // enable / disable
    /\.delete$/, /^node\.remove$/,                                // delete
    /^(notification|system\.email)\.test$/,                       // Test
    /^(node\.updateFirmware|system\.firmwareSweep)$/,             // firmware
    /^node\.remap$/,                                              // re-commission
    /^(network\.(select|switchBorderRouter|start|setRadio|moveAll|stopMoveAll|installBorderRouter)|node\.moveNetwork)$/, // choose or start a network, its radio, move a device or the border router onto it
    /^user\.forceReset$/,                                         // force a password reset
    /^system\.setBtAdapter$/,                                     // apply a Bluetooth adapter
    /^system\.remote\.(redeem|connect|disconnect|rotate|acceptName|remove)$/, // remote access
    /^session\.handoff$/,                                         // open the remote address signed in
    /^system\.reboot$/,                                           // reboot (a WiFi scan that did not run)
    /^sound\.(add|update)$/,                                      // a sound into the library (user, 2026-11-26)
];
const allowed = wire => isReadCommand(wire) || ACTIONS.some(re => re.test(wire));

// Only a module that SENDS can write. In it, every command named counts — a
// send hidden in a ternary still names its command — except a permission
// check, which names one without sending it.
const SENDS = /\b(send|write|start|fetchInto)(\?\.)?\(/;
function commandsSent(f) {
    const s = text(f);
    if (!SENDS.test(s)) return [];
    return [...s.replace(/\b(canRun|userCan)\([^)]*\)|\brun=\{COMMANDS\.[A-Z_]+\}/g, '')
        .matchAll(/COMMANDS\.([A-Z_]+)/g)].map(m => m[1]);
}

// The Quick Note button rides on every header, editors' too. It writes a note
// to the Organizer from its own sheet with its own Save — never the editor's
// record — so, like another page, it is not the editor's.
const QUICK_NOTE = path.join(SRC, 'parts', 'buttonQuickNote.jsx');

const files   = sourceFiles();
const editors = files.filter(f => f !== SAVE_BUTTON && localImports(f).includes(SAVE_BUTTON));

test('editors exist to check', () => {
    assert.ok(editors.length >= 10, `found ${editors.length} editors`);
});

test('no editor reaches a module that saves on its own', () => {
    const bad = [];
    for (const ed of editors) {
        // Another page is its own page; everything else it pulls in is its own.
        const seen  = new Set();
        const stack = localImports(ed);
        while (stack.length) {
            const f = stack.pop();
            if (seen.has(f) || f === QUICK_NOTE || f.includes(`${path.sep}pages${path.sep}`)) continue;
            seen.add(f);
            stack.push(...localImports(f));
        }
        for (const f of seen) {
            for (const c of commandsSent(f)) {
                const wire = WIRE[c] ?? c;
                if (!allowed(wire)) bad.push(`${path.relative(SRC, ed)} → ${path.relative(SRC, f)} sends ${wire}`);
            }
        }
    }
    assert.deepEqual([...new Set(bad)], []);
});

test('every editor guards its draft', () => {
    const unguarded = editors.filter(f => !/\buseDirtyNavGuard\(/.test(text(f)));
    assert.deepEqual(unguarded.map(f => path.relative(SRC, f)), []);
});
