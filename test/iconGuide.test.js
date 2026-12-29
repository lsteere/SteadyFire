// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// iconGuide.test.js
// ============================================================================
// "Words and icons" (pageGlossary.jsx) is a list beside the icons themselves,
// so a new icon is missing from it with nothing to say so. Every icon and badge
// Icons.jsx exports must be drawn there, or be named below with why it is not.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';
import fs     from 'node:fs';
import path   from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '../client/src');

const LEFT_OUT = {
    // Only ever drawn beside its own name.
    AccountIcon: 'menu', ServerConfigIcon: 'menu', SystemMonitorIcon: 'menu', UserAdminIcon: 'menu',
    CopyIcon: 'Duplicate, in a menu', DeveloperIcon: 'a card heading', ServerIcon: 'a tab',
    // Decoration: points from a watch to the routine named after it.
    CornerDownRightIcon: 'pointer',
    // Up and down beside the setpoint each one moves.
    SetpointArrowIcon: 'thermostat arrows',
    // Means whatever the person who picked it says.
    ChosenIcon: 'picked by a person',
};

test('every icon is in the icon guide, or left out on purpose', () => {
    const icons = [...fs.readFileSync(path.join(SRC, 'utils/Icons.jsx'), 'utf8')
        .matchAll(/^export (?:const|function) ([A-Z]\w*(?:Icon|Badge|Indicator))\b/gm)].map(m => m[1]);
    assert.ok(icons.length > 50, 'the scan found too few icons to be reading Icons.jsx right');

    const guide = fs.readFileSync(path.join(SRC, 'pages/pageGlossary.jsx'), 'utf8');
    const drawn = new Set([...guide.matchAll(/<([A-Z]\w*)/g)].map(m => m[1]));

    const missing = icons.filter(name => !drawn.has(name) && !(name in LEFT_OUT));
    assert.deepEqual(missing, [], 'add these to pageGlossary.jsx, or to LEFT_OUT here with the reason');

    const stale = Object.keys(LEFT_OUT).filter(name => drawn.has(name) || !icons.includes(name));
    assert.deepEqual(stale, [], 'LEFT_OUT names icons that are in the guide or no longer exist');
});
