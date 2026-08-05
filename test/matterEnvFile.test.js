// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// matterEnvFile.test.js — where BLUETOOTH_ADAPTER actually goes
// ============================================================================
// ★★ BLE commissioning was broken on EVERY released install because the picker
// wrote its answer to a path nothing read. The path was derived from this
// file's own location (`__dirname/../../..`), which is the repo root — and on a
// release install that is `<prefix>/current`, a symlink into `releases/<ver>/`.
// The unit reads `<prefix>/matter_data/matterjs.env`. Different directories.
//
// Nothing complained: `EnvironmentFile=-` makes systemd tolerate the missing
// file in silence, so matterjs-server simply started with no adapter, forever.
// And the readiness probe checked the SAME wrong path, found the file the
// picker had just written somewhere harmless, and reported `adapter_chosen:
// true` — so the one gap that would have named the problem never fired.
//
// It was invisible in development because there the repo root IS the prefix.
// The fix is to ask the unit, so these assertions cover the parse of systemd's
// answer — the one place a wrong path can now come from.
// ============================================================================

import { test } from 'node:test';
import assert    from 'node:assert/strict';

import { parseEnvironmentFiles, parseMainPid } from '../server/classes/Systemd.js';

test('the ignore_errors annotation is not part of the path', () => {
    // Verbatim from `systemctl show matterjs-server -p EnvironmentFiles --value`
    // on a real install. The `-` prefix in the unit becomes this annotation.
    const out = parseEnvironmentFiles('/opt/rapidfyer/matter_data/matterjs.env (ignore_errors=yes)\n');

    assert.equal(out, '/opt/rapidfyer/matter_data/matterjs.env');
});

test('a unit with no EnvironmentFile yields null, not a guess', () => {
    // null IS the answer: it means env_wired false, which raises NOT_WIRED and
    // makes the picker throw SETUP_REQUIRED. Substituting a plausible default
    // here would rebuild the original bug in a new place.
    assert.equal(parseEnvironmentFiles(''), null);
    assert.equal(parseEnvironmentFiles('\n\n'), null);
    assert.equal(parseEnvironmentFiles(undefined), null);
});

test('the LAST env file wins when a drop-in adds another', () => {
    // systemd applies them in order, so the later assignment of
    // BLUETOOTH_ADAPTER is the one in effect. Writing to the first would be
    // silently overridden — the same class of failure all over again.
    const out = parseEnvironmentFiles(
        '/opt/rapidfyer/matter_data/matterjs.env (ignore_errors=yes)\n'
        + '/etc/rapidfyer/override.env (ignore_errors=no)\n');

    assert.equal(out, '/etc/rapidfyer/override.env');
});

test('a path without an annotation still parses', () => {
    // A unit written by hand (no leading `-`) reports no annotation at all.
    assert.equal(parseEnvironmentFiles('/etc/default/matterjs\n'), '/etc/default/matterjs');
});

test('a path containing spaces survives', () => {
    const out = parseEnvironmentFiles('/opt/my server/matter.env (ignore_errors=yes)\n');

    assert.equal(out, '/opt/my server/matter.env');
});

test('a stopped unit has no main pid, and 0 is not one', () => {
    // systemd reports 0 for a stopped unit. Treating that as a pid would send
    // the capability probe to /proc/0/status and read "cannot determine" as a
    // verdict about the process — there is no process.
    assert.equal(parseMainPid('0\n'), null);
    assert.equal(parseMainPid(''), null);
    assert.equal(parseMainPid(null), null);
    assert.equal(parseMainPid('24551\n'), 24551);
});
