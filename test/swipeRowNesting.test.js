// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// swipeRowNesting.test.js
// ============================================================================
// See RoutineParam.test.js for the convention; this one reads source rather than
// importing it, like imports.test.js — useSwipeRow pulls in React and cannot
// load under plain node, and the rule it needs enforced lives in .jsx anyway.
//
// ★ TWO SWIPEROWS INSIDE ONE ANOTHER ARM ON THE SAME PRESS unless the outer one
// is scoped by `handle`. pointerdown bubbles, both hooks see it, both start
// their hold timer, and one drag moves both rows. There is no error and no
// warning — the card just behaves as though it had two minds.
//
// The device card nests deliberately: the whole card slides for the device, and
// a service row inside it slides for that service. What makes that safe is that
// the outer gesture is restricted to the header (`handle="[data-device-handle]"`)
// so the two read DISJOINT regions of the card. Drop the handle and the
// arbitration is gone — silently.
//
// So: any SwipeRow with another inside it must carry a `handle`. The inner one
// needs nothing; it is the ancestor that would otherwise claim presses that
// aren't its own.
//
// The scan is a bracket-matcher over the two tags, which is sound for the
// well-formed JSX these files are. Finding where one tag ENDS needs brace
// tracking rather than a search for the first `>`: the props are full of arrow
// functions (`onDelete={() => …}`) whose `>` would end the tag early — and a
// window that overshoots swallows the children, where a self-closing `<Foo />`
// then makes the tag itself look self-closing. That is not hypothetical; it is
// how the first version of this test passed while the property was broken.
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
        if (e.isDirectory())             out.push(...sourceFiles(p));
        else if (/\.jsx?$/.test(e.name)) out.push(p);
    }
    return out;
}

// Where the tag starting at `from` ends: the first `>` sitting at brace depth 0.
// Anything inside {…} is a JS expression, and its `>` (arrow functions,
// comparisons) is not the tag's.
function tagEnd(src, from) {
    let depth = 0;
    for (let i = from; i < src.length; i++) {
        const c = src[i];
        if      (c === '{') depth++;
        else if (c === '}') depth--;
        else if (c === '>' && depth === 0) return i + 1;
    }
    return src.length;
}

// Every <SwipeRow …> / </SwipeRow> in source order, each carrying its own tag
// text — the tag ONLY, never its children.
function tags(src) {
    const found = [];
    for (const m of src.matchAll(/<\/?SwipeRow\b/g)) {
        const open = !m[0].startsWith('</');
        const text = src.slice(m.index, tagEnd(src, m.index));
        found.push({
            open,
            at:   m.index,
            text,
            // `<SwipeRow … />` opens and closes in one tag — never an ancestor.
            selfClosing: open && /\/>\s*$/.test(text),
        });
    }
    return found;
}

test('a SwipeRow containing another SwipeRow is scoped by a handle', () => {
    const unscoped = [];

    for (const file of sourceFiles(SRC)) {
        const src   = fs.readFileSync(file, 'utf8');
        const stack = [];

        for (const tag of tags(src)) {
            if (!tag.open) { stack.pop(); continue; }
            if (tag.selfClosing) continue;
            // Everything already open is an ancestor of this one, and every one
            // of them would arm on a press that belongs to this inner row.
            for (const ancestor of stack) {
                if (/\bhandle\s*=/.test(ancestor.text)) continue;
                const line = src.slice(0, ancestor.at).split('\n').length;
                const key  = `${path.relative(ROOT, file)}:${line}`;
                if (!unscoped.includes(key)) unscoped.push(key);
            }
            stack.push(tag);
        }
    }

    assert.deepEqual(unscoped, [],
        `\nSwipeRow(s) with a nested SwipeRow inside and no handle — one drag ` +
        `will arm both:\n${unscoped.join('\n')}\n`);
});
