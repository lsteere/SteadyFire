// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// autoNameField.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// The Auto toggle on an auto-named field. The rules are stated in shared/Utils.js
// (AUTO_NAME_PREFIX) and in _autoNameFields.js's own header. Two bugs are already
// spent here: the branches were written inverted, so the control never toggled;
// and the first version destroyed the field's text to say it was auto-named,
// which needed a stash to undo and was wrong to use.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { toggleAuto, editAutoName, fieldText } from '../client/src/components/_autoNameFields.js';
import { isAutoName, stripAutoName, markAutoName, AUTO_NAME_PREFIX } from '../shared/Utils.js';

// The whole point of the button: it moves the marker, it does not edit the text.
test('switching Auto ON marks the wording and keeps it', () => {
    const next = toggleAuto({ auto: false, value: 'Tuna' });

    assert.equal(next.auto,  true);
    assert.equal(next.value, `${AUTO_NAME_PREFIX}Tuna`);
    assert.equal(isAutoName(next.value), true);
});

test('switching Auto OFF unmarks the wording and keeps it', () => {
    const derived = markAutoName('Motion Sensor (Kitchen)');
    const next    = toggleAuto({ auto: true, value: derived });

    assert.equal(next.auto,  false);
    assert.equal(next.value, 'Motion Sensor (Kitchen)');
    assert.equal(isAutoName(next.value), false);
});

// Nothing is destroyed, so the button is freely reversible — which is what
// retired the stash the first version needed to repair its own damage.
test('the toggle is lossless in both directions', () => {
    for (const original of ['Tuna', 'Contact Sensor 2 - Back Door', 'Näher (Küche)']) {
        const on  = toggleAuto({ auto: false,    value: original });
        const off = toggleAuto({ auto: on.auto,  value: on.value  });
        assert.equal(off.value, original, `lost text round-tripping "${original}"`);
        assert.equal(off.auto,  false);
    }
});

// ⚠ The marker must never stack. It cannot here — ON is only reachable when the
// field is unmarked — but this is the assertion that keeps a future "mark it
// again to be sure" from reintroducing "··Lamp", which is the failure that made
// the server own the whole string in the first place.
test('marking never doubles the marker', () => {
    const once  = toggleAuto({ auto: false, value: 'Lamp' }).value;
    const twice = markAutoName(stripAutoName(once));

    assert.equal(once, twice);
    assert.equal(once.startsWith(AUTO_NAME_PREFIX + AUTO_NAME_PREFIX), false);
    assert.equal(stripAutoName(once), 'Lamp');
});

// A record nobody has named has no text to mark, so ON produces the bare marker
// — which is exactly what AutoName.pending() stores as a placeholder. Coming back
// off leaves the field legitimately blank, and blank means auto on the wire, so
// the caller's `claimed` flag is the only thing holding it out of auto until
// something is typed. Documented in _autoNameFields.jsx; asserted here.
test('a never-named field marks to the bare marker and back to blank', () => {
    const on = toggleAuto({ auto: false, value: '' });
    assert.equal(on.value, AUTO_NAME_PREFIX);
    assert.equal(isAutoName(on.value), true);

    const off = toggleAuto({ auto: true, value: on.value });
    assert.equal(off.value, '');
    assert.equal(off.auto,  false);
});

// ============================================================================
// editAutoName — typing into an auto-named field takes it back
// ============================================================================

// The marker must not survive into text the user is typing: a marked name is one
// the server rewrites on save, so leaving it there loses the edit.
test('typing into an auto field drops the marker and claims the field', () => {
    const next = editAutoName({ auto: true, value: `${AUTO_NAME_PREFIX}Kitchen LampX` });

    assert.equal(next.auto,  false);
    assert.equal(next.value, 'Kitchen LampX');
    assert.equal(isAutoName(next.value), false);
});

// ⚠ THE ASSERTION THAT CATCHES AN INVERTED BRANCH. A single keystroke passes
// either way; it is the SECOND one — arriving with `auto` already false — that
// has to leave the text alone. Typing where the caret sits in front of the
// marker is what makes this reachable with a "·" still in the string.
test('a second keystroke leaves the text exactly alone', () => {
    const first  = editAutoName({ auto: true,       value: `${AUTO_NAME_PREFIX}Lamp` });
    const second = editAutoName({ auto: first.auto, value: `${first.value}s` });

    assert.equal(second.value, 'Lamps');
    assert.equal(second.auto,  false);

    const midName = editAutoName({ auto: false, value: `Volume ${AUTO_NAME_PREFIX} Loud` });
    assert.equal(midName.value, `Volume ${AUTO_NAME_PREFIX} Loud`);
});

// Every caret position lands in the same place, which is why there is one strip
// and not a case per gesture: in front of the marker it is no longer leading, and
// backspacing it away removes it outright. Both are already unmarked and claimed.
test('every caret position lands unmarked and claimed', () => {
    for (const typed of [`X${AUTO_NAME_PREFIX}Lamp`, 'Lam', `${AUTO_NAME_PREFIX}Lamp!`]) {
        const next = editAutoName({ auto: true, value: typed });
        assert.equal(isAutoName(next.value), false, `left a leading marker on "${typed}"`);
        assert.equal(next.auto, false);
    }
});

// ============================================================================
// fieldText — what the box shows, and why the caret stays put
// ============================================================================

// ⚠⚠ THE ASSERTION THAT WOULD HAVE CAUGHT THE CARET BUG. Place the caret
// mid-name in a derived name and type one character: what the box shows
// afterwards has to be byte-identical to what was typed. It was not — the marker
// came off on that first keystroke, so the string handed back was a character
// shorter, React rewrote the input, and the browser put the caret at the END.
// A caret cannot move across a value that did not change, so this equality IS
// the fix; there is no caret code anywhere to test.
test('★★ typing into an auto field never changes the text under the caret', () => {
    const stored = `${AUTO_NAME_PREFIX}Front Door`;
    const shown  = fieldText({ auto: true, value: stored });
    assert.equal(shown, 'Front Door');                  // no marker in the box

    // The user drops the caret after "Fr" and types "x".
    const typed = 'Frxont Door';
    const next  = editAutoName({ auto: true, value: typed });

    assert.equal(fieldText(next), typed, 'the box was rewritten under the caret');
    assert.equal(next.value.length, typed.length);
});

// Every keystroke after the first, which is the whole of an ordinary rename.
test('an unmarked field is shown exactly as it is', () => {
    // ⚠ NOT stripAutoName, which also TRIMS: a field that trimmed on every
    // keystroke would eat the space being typed between two words.
    assert.equal(fieldText({ auto: false, value: 'Front ' }), 'Front ');
    assert.equal(fieldText({ auto: false, value: `Volume ${AUTO_NAME_PREFIX} Loud` }),
                           `Volume ${AUTO_NAME_PREFIX} Loud`);
});

// A never-named record stores the bare marker as its placeholder, which must
// read as an empty box so the "the server will name this" placeholder shows.
test('a bare marker shows as an empty field', () => {
    assert.equal(fieldText({ auto: true, value: AUTO_NAME_PREFIX }), '');
    assert.equal(fieldText({ auto: true, value: '' }), '');
});

// Pressing Auto ON and then typing is the ordinary way to adopt a derived name
// and tweak it — the case the read-only field used to refuse outright.
test('adopting a derived name and editing it needs no second button press', () => {
    const adopted = toggleAuto({ auto: false, value: 'Motion Sensor (Kitchen)' });
    assert.equal(adopted.auto, true);

    const edited = editAutoName({ auto: adopted.auto, value: `${adopted.value} Ceiling` });
    assert.equal(edited.auto,  false);
    assert.equal(edited.value, 'Motion Sensor (Kitchen) Ceiling');
});
