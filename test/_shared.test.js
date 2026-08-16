// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _shared.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// ★ isNewerVersion is the whole update badge. It has no output of its own —
// a wrong answer is a badge that stays dark, which looks exactly like "you are
// up to date". There is no log line, no error, and nothing to notice, so it can
// be wrong for an entire release cycle and only be found by someone asking why
// nobody upgraded. That is what happened: every version we ship is a
// prerelease, and the old X.Y.Z parser read "0-alpha" as NaN, so a patch-level
// alpha bump compared as not-newer.
//
// These assert semver §11 precedence directly, because the failure mode is
// silence and the only defence against silence is a test.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { isNewerVersion } from '../server/classes/client/command/_shared.js';

test('a newer release is newer at every level, prerelease or not', () => {
    assert.equal(isNewerVersion('0.2.0', '0.2.1'), true);
    assert.equal(isNewerVersion('0.2.0', '0.3.0'), true);
    assert.equal(isNewerVersion('0.2.0', '1.0.0'), true);

    // ★ THE BUG. Both sides carry "-alpha", so the patch field is the only one
    // that differs — and it is the one the old parser turned into NaN.
    assert.equal(isNewerVersion('0.2.0-alpha', '0.2.1-alpha'), true);
    assert.equal(isNewerVersion('0.2.0-alpha', '0.3.0-alpha'), true);
});

test('an older or identical release is never newer', () => {
    assert.equal(isNewerVersion('0.2.1', '0.2.0'), false);
    assert.equal(isNewerVersion('0.2.0', '0.2.0'), false);
    assert.equal(isNewerVersion('0.2.1-alpha', '0.2.0-alpha'), false);
    assert.equal(isNewerVersion('0.2.0-alpha', '0.2.0-alpha'), false);
    assert.equal(isNewerVersion('1.0.0', '0.9.9'), false);
});

test('a git tag\'s leading v is not part of the version', () => {
    // GitHub hands back tag_name ("v0.2.1"); package.json holds a bare version.
    assert.equal(isNewerVersion('0.2.0-alpha', 'v0.2.1-alpha'), true);
    assert.equal(isNewerVersion('v1.2.6', 'v1.2.6'), false);
    assert.equal(isNewerVersion('v1.2.6', 'v1.2.7'), true);
});

test('a prerelease ranks below the release it leads to', () => {
    // The rule that makes 1.0.0 an upgrade from every alpha of 1.0.0 — and
    // stops 1.0.0 from offering its own alpha back as an update.
    assert.equal(isNewerVersion('1.0.0-alpha', '1.0.0'), true);
    assert.equal(isNewerVersion('1.0.0', '1.0.0-alpha'), false);
    assert.equal(isNewerVersion('1.0.0-alpha', '1.0.1-alpha'), true);
});

test('prerelease identifiers order by the semver rules, not as text', () => {
    assert.equal(isNewerVersion('1.0.0-alpha', '1.0.0-beta'), true);   // ASCII
    assert.equal(isNewerVersion('1.0.0-beta', '1.0.0-alpha'), false);
    assert.equal(isNewerVersion('1.0.0-alpha', '1.0.0-alpha.1'), true); // longer wins a tie
    assert.equal(isNewerVersion('1.0.0-alpha.1', '1.0.0-alpha'), false);
    assert.equal(isNewerVersion('1.0.0-alpha.2', '1.0.0-alpha.10'), true); // numeric, not text
    assert.equal(isNewerVersion('1.0.0-alpha.10', '1.0.0-alpha.2'), false);
    assert.equal(isNewerVersion('1.0.0-1', '1.0.0-alpha'), true);       // numeric < alphanumeric
});

test('build metadata carries no precedence', () => {
    assert.equal(isNewerVersion('1.0.0+aaa', '1.0.0+bbb'), false);
    assert.equal(isNewerVersion('1.0.0+aaa', '1.0.1+bbb'), true);
    assert.equal(isNewerVersion('0.2.0-alpha+sha', '0.2.1-alpha+sha'), true);
});

test('a missing or unreadable version offers no update rather than a wrong one', () => {
    // getLatestRelease() returns null when GitHub is unreachable or the repo is
    // private; matterjs_server_version is null while the middleware is down.
    assert.equal(isNewerVersion(null, '9.9.9'), false);
    assert.equal(isNewerVersion('0.2.0-alpha', null), false);
    assert.equal(isNewerVersion('', ''), false);
    assert.equal(isNewerVersion(undefined, undefined), false);

    // Garbage parses as 0.0.0 instead of NaN — comparable, and never newer than
    // a real version.
    assert.equal(isNewerVersion('0.2.0-alpha', 'main'), false);
    assert.equal(isNewerVersion('0.2.0-alpha', 'not-a-version'), false);
});

// ============================================================================
// ROUTINE PARAMETER DESCRIPTOR
// ============================================================================
// ★ THE FAILURE MODE IS AN EMPTY BOX, WHICH IS WHY THIS IS TESTED. A descriptor
// of null is a legitimate answer ("this routine asks nothing"), so a marked row
// that fails to describe itself does not error — the prompt shows its loading
// line for a moment and then renders nothing at all, and the run is refused for
// a value the user was never given a way to type. A Tell Someone step did
// exactly that: it carries no target_cid and no command, so the cluster-command
// path resolved an empty protocol and fell out with null.

import { _buildRoutineParam } from '../server/classes/client/command/_shared.js';

/** An app whose only job is to hand back one routine's action rows. */
function appWith(actions) {
    return { Database: { all: async () => actions } };
}

test('★ a marked SENTENCE describes the message control, not nothing', async () => {
    const param = await _buildRoutineParam(appWith([{
        action_type: 'notify',
        target_cid:  null,
        command:     null,
        params: JSON.stringify({
            channels: ['sound', 'tts'], message: '?',
            annunciator_cid: 'Local.host.server.5787.6',
        }),
    }]), 'Rout.test');

    assert.notEqual(param, null);
    // 'message', not 'text': the answer is a template, so it is written with the
    // same token picker the routine editor offers for the same field.
    assert.equal(param.input_type, 'message');
});

test('a routine that marks nothing still describes nothing', async () => {
    const param = await _buildRoutineParam(appWith([{
        action_type: 'notify',
        params: JSON.stringify({ channels: ['tts'], message: 'The door is open' }),
    }]), 'Rout.test');

    assert.equal(param, null);
});
