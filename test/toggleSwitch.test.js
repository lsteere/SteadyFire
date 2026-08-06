// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// toggleSwitch.test.js
// ============================================================================
// See RoutineParam.test.js for the convention; this one reads source rather than
// importing it, like imports.test.js, because the rule it enforces lives in .jsx.
//
// ★ `.toggle-switch` is not a self-contained control. index.css hides its real
// <input> (opacity:0; width:0; height:0) and paints the visible switch with a
// sibling <span class="toggle-slider">. A span takes no clicks on the input's
// behalf, so the ONLY thing that makes the switch operable is a <label> around
// it — either the row (`<label className="drawer-item">`) or the switch itself
// (`<label className="toggle-switch">`).
//
// Nothing enforced that. The markup is hand-copied at ~20 call sites, and the
// one place it was pasted under a <div> — the Service Settings card's "In
// service" row — rendered a switch that looked perfectly normal and could not be
// clicked at all. No error, no console warning, no failed build: the user taps
// it and nothing happens.
//
// So: every `.toggle-switch` in the client must sit under a label. The scan is
// deliberately dumb — nearest preceding <label vs </label> — which is sound for
// the flat JSX these rows are written in, and a false positive is cheap next to
// another dead control.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';
import fs     from 'node:fs';
import path   from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC  = path.join(ROOT, 'client', 'src');

function sourceFiles(dir) {
    const out = [];
    if (!fs.existsSync(dir)) return out;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory())            out.push(...sourceFiles(p));
        else if (/\.jsx?$/.test(e.name)) out.push(p);
    }
    return out;
}

// Is the text at `at` inside an open <label>? Walk backwards to whichever comes
// first: an opening <label (yes) or a closing </label> (no — that one is shut).
function insideLabel(src, at) {
    const open  = src.lastIndexOf('<label', at);
    const close = src.lastIndexOf('</label>', at);
    return open !== -1 && open > close;
}

test('every toggle switch is clickable — it is, or sits inside, a label', () => {
    const dead = [];

    for (const file of sourceFiles(SRC)) {
        const src = fs.readFileSync(file, 'utf8');
        for (const m of src.matchAll(/<(\w+)[^>]*className=(?:"|\{`)toggle-switch\b/g)) {
            // `<label className="toggle-switch">` is its own label — the input
            // is nested inside it, which is all the association HTML needs.
            if (m[1] === 'label') continue;
            if (insideLabel(src, m.index)) continue;
            const line = src.slice(0, m.index).split('\n').length;
            dead.push(`${path.relative(ROOT, file)}:${line} — .toggle-switch with no <label> around it`);
        }
    }

    assert.deepEqual(dead, [], `\n${dead.join('\n')}\n`);
});
