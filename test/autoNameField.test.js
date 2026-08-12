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

import { toggleAuto } from '../client/src/components/_autoNameFields.js';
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
