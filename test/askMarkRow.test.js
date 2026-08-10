// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// askMarkRow.test.js
// ============================================================================
// See RoutineParam.test.js for the convention; this one reads source rather than
// importing it, like toggleSwitch.test.js, because the rule it enforces lives in
// .jsx.
//
// ★ THE "?" SHARES ITS ROW WITH THE INPUT AND NOTHING ELSE. _askMark.jsx puts
// the mark and its children in a `.row`, which centres the mark against its
// content — so a second line in there slides the "?" down off the box it
// governs and it starts reading as a question about the block instead of the
// value. This has come back on every field that grew a line: first a title left
// inside the input, then a hint sentence under it, then the "use default"
// checkbox over it.
//
// A <label> inside the mark's row is always one of those two — a field title or
// a checkbox's caption — and never the control itself. The control is a
// <button>, an <input> or a wheel. So: no <label> between <AskMark …> and
// </AskMark>. The field's title goes in the `label` prop and everything else in
// `under`, both of which AskMark lays out AROUND the row.
//
// The scan is deliberately dumb — literal JSX within one file — which is what
// the hand-assembled call sites are. It cannot see a label rendered by a child
// component; that half is held by ArgInput's `bare` mode, which returns the
// control alone precisely so there is nothing else to hand over.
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

// Every <AskMark …> … </AskMark> region in a file, as { from, to } offsets into
// the source. `from` is past the opening tag's own attributes, so the `label`
// and `under` props — which are the sanctioned places for these lines — are not
// themselves scanned.
function askMarkBlocks(src) {
    const blocks = [];
    for (const m of src.matchAll(/<AskMark\b/g)) {
        const open  = src.indexOf('>', m.index);
        const close = src.indexOf('</AskMark>', m.index);
        if (open === -1 || close === -1) continue;
        blocks.push({ from: open + 1, to: close });
    }
    return blocks;
}

test('the "?" mark shares its row with the control alone — no title, no checkbox', () => {
    const crowded = [];

    for (const file of sourceFiles(SRC)) {
        const src = fs.readFileSync(file, 'utf8');
        for (const block of askMarkBlocks(src)) {
            const inner = src.slice(block.from, block.to);
            for (const m of inner.matchAll(/<label\b/g)) {
                const at   = block.from + m.index;
                const line = src.slice(0, at).split('\n').length;
                crowded.push(`${path.relative(ROOT, file)}:${line} — <label> inside the mark's row; pass it as AskMark's \`label\` or \`under\``);
            }
        }
    }

    assert.deepEqual(crowded, [], `\n${crowded.join('\n')}\n`);
});
