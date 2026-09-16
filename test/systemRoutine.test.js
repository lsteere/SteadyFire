// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// systemRoutine.test.js
// ============================================================================
// A system routine is reached by a STRING (system_key), so it may be neither
// deleted nor switched off, and the client must not offer either. Both rules
// below sweep client/src for the shapes that break that silently.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';
import fs     from 'node:fs';
import path   from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('★ every routine picklist asks — found by SCANNING, not by a list', () => {
    // Both pickers filtered for themselves once, and the run_routine one wrote
    // its self-exclusion twice: a rule applied at one site and not the other is
    // the shape in which two pickers quietly disagree.
    //
    // ⚠ THIS USED TO NAME ITS TWO FILES, which made it useless against the case
    // it exists for — a THIRD picker, written next year, passes a hardcoded list
    // by not being on it. The failure is silent (a system routine simply appears
    // in a picker), nothing else detects it, so the test has to sweep the tree.
    //
    // The detector is the shape a routine choice takes: an option whose `value:`
    // is built out of a routine_cid. It cannot see a picker that reaches the cid
    // through a helper — no regex can — so it is a floor, not a proof.
    const jsx = [];
    (function walk(dir) {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (entry.name.endsWith('.jsx') || entry.name.endsWith('.js')) jsx.push(full);
        }
    })(path.join(ROOT, 'client', 'src'));

    const builders = jsx.filter(file =>
        /value:\s*[^,\n]*routine_cid/.test(fs.readFileSync(file, 'utf8')));

    // If this ever hits zero the detector has stopped matching the code and the
    // sweep is passing by finding nothing — the exact way a scanner dies quietly.
    assert.ok(builders.length >= 2,
        `expected to find the routine pickers; matched ${builders.length}`);

    for (const file of builders) {
        assert.match(fs.readFileSync(file, 'utf8'), /pickableRoutines/,
            `${path.basename(file)} builds routine options without asking pickableRoutines`);
    }
});

// ★ NO DELETE SURFACE SWALLOWS A REFUSAL.
//
// This was a one-file assertion over pageRoutines while the probe→confirm→delete
// flow was written six times; five of those copies caught the refusal, opened an
// ordinary "Delete this?" confirm with an empty impact list, sent the delete and
// caught THAT error too. Nothing deleted, nothing said, gesture looked like it
// worked. The flow is now one hook, so the property is checkable across the
// whole tree instead of in the single copy that happened to be right.
//
// Silent by construction (a green build and a dialog that behaves normally),
// with no other detector: nothing types-checks a catch block.
test('★ no delete surface swallows a refusal', () => {
    const CLIENT = path.join(ROOT, 'client', 'src');
    const files  = [];
    (function walk(dir) {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            const p = path.join(dir, e.name);
            if (e.isDirectory()) walk(p);
            else if (/\.jsx?$/.test(e.name)) files.push(p);
        }
    })(CLIENT);

    // A hand-rolled flow names a delete command AND passes the force flag in the
    // same send; the hook does neither together (callers name the command, the
    // hook adds force). `force` alone is not the signature — NODE_REMAP and
    // NOTIFICATION_TEST take one too. So a seventh copy announces itself here.
    const owner = path.join(CLIENT, 'parts', 'editorFooter.jsx');
    const rolled = files.filter(f =>
        fs.readFileSync(f, 'utf8')
          .split('send(').slice(1)
          .some(call => {
              const args = call.slice(0, 300);
              return /force:/.test(args) && /COMMANDS\.\w*(?:_DELETE|_REMOVE)\b/.test(args);
          }));
    assert.deepStrictEqual(rolled, [],
        'a delete is probed/committed outside useDeleteConfirm — that copy carries ' +
        'its own error policy, which is the bug the hook exists to make unrepeatable');
    assert.ok(fs.existsSync(owner), 'editorFooter.jsx is where that flow lives');

    // And the one copy reports on BOTH paths. The probe's catch must also not
    // open the dialog: a probe that fails is an answer, never a reason to ask
    // the question anyway.
    const src = fs.readFileSync(owner, 'utf8');
    const hook = src.slice(src.indexOf('export function useDeleteConfirm'));
    assert.doesNotMatch(hook, /catch\s*(\([^)]*\))?\s*\{\s*\}/,
        'useDeleteConfirm has an empty catch — a server refusal reaches nobody');
    assert.match(hook, /catch \(err\) \{\s*report\(err\);/,
        'useDeleteConfirm no longer reports the refused probe');
    assert.match(hook, /if \(failure\) report\(failure\);/,
        'useDeleteConfirm no longer reports the refused delete');
});
