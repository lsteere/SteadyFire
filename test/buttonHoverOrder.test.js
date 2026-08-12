// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// buttonHoverOrder.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// ★ THE BUG THIS EXISTS FOR. `.btn-icon:hover` was declared AFTER
// `.btn-primary:hover`. Both are one class plus one pseudo-class, so their
// specificity is identical and source order alone decides — the generic grey
// won, and every icon button carrying a colour variant was repainted grey while
// hovered.
//
// It surfaced as the Auto-name toggle looking dead: pressing it turned `auto`
// back on and re-applied .btn-primary, but the pointer was still over the button
// (and on a touch screen a tap leaves :hover asserted until you touch something
// else), so nothing appeared to happen. The STATE was correct the whole time —
// only the paint was wrong — which is the worst shape for a bug like this,
// because the control reads as broken rather than as mis-styled.
//
// ⚠ SPECIFICITY DOES NOT SAVE YOU HERE, so nothing in the rule itself signals
// the danger; only the ORDER carries the meaning. A base or shape modifier is a
// DEFAULT and a colour variant is an OVERRIDE, so every generic hover has to be
// written before every variant hover. Nothing about editing CSS makes that
// visible, which is exactly why it is asserted.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';
import fs     from 'node:fs';
import path   from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CSS  = path.join(ROOT, 'client/src/index.css');

// The colour variants — the ones that exist to OVERRIDE the base paint.
const VARIANTS = ['btn-primary', 'btn-danger', 'btn-secondary'];

test('a button colour variant is declared AFTER every generic button hover', () => {
    const css = fs.readFileSync(CSS, 'utf8');

    // Every `.btn…:hover` selector, in source order, with the offset it sits at.
    const hovers = [...css.matchAll(/^\.(btn[\w-]*):hover\b/gm)]
        .map(m => ({ cls: m[1], at: m.index }));

    const generic  = hovers.filter(h => !VARIANTS.includes(h.cls));
    const variants = hovers.filter(h =>  VARIANTS.includes(h.cls));

    assert.ok(generic.length  > 0, 'no generic .btn*:hover rules found — has the file moved?');
    assert.ok(variants.length > 0, 'no variant .btn*:hover rules found — has the file moved?');

    const shadowed = [];
    for (const v of variants) {
        for (const g of generic) {
            // A generic hover LATER in the file beats a variant hover at the same
            // specificity, so the variant's colour never paints while hovered.
            if (g.at > v.at) {
                const line = css.slice(0, g.at).split('\n').length;
                shadowed.push(`.${g.cls}:hover (line ${line}) overrides .${v.cls}:hover`);
            }
        }
    }

    assert.deepEqual(shadowed, [],
        `\nA generic button hover is declared after a colour variant's. They have ` +
        `equal specificity, so the generic one wins and the variant never paints ` +
        `while hovered:\n${shadowed.join('\n')}\n`);
});
