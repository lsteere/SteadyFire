// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// Notification.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// ★ The bug these exist for: on a fresh install with no SMTP credentials, every
// alert carrying an email action was handed to the sender anyway. It threw,
// _dispatch caught it, and the result was an ERROR log line plus a `failed`
// outcome row — per alert, per action, forever. A new user's first look at a
// perfectly healthy system was a log full of email errors.
//
//   ★ A CHANNEL THAT WAS NEVER SET UP HAS NOT FAILED. Optional and absent is
//     `skipped`; configured and refusing us is `failed`. Collapsing the two
//     costs the word that tells a user which of the two they have.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { Notification } from '../server/classes/notification/Notification.js';

function notifier() {
    return new Notification({ config: {} });
}

test('★ email with no transporter is unavailable, with a reason a person can read', () => {
    const N = notifier();
    const why = N.channelUnavailable('email');
    assert.ok(why, 'unconfigured email reported itself as available');
    assert.match(why, /not configured/i);
});

test('email with a transporter is available — availability is not health', () => {
    // A built transporter means "set up", nothing more. Whether the far end
    // accepts us is emailHealthy(), and the two must not be collapsed: a working
    // config that starts failing has to be able to go DOWN rather than silently
    // fall back to "not configured".
    const N = notifier();
    N._emailTransporter = { sendMail: async () => {} };
    assert.equal(N.channelUnavailable('email'), null);
});

test('★ SMS is unavailable rather than failing — it was never built', () => {
    // _sendSms throws "not yet implemented". Routed through the sender that is
    // an ERROR and a `failed` row for a feature that does not exist yet.
    const N = notifier();
    assert.match(N.channelUnavailable('sms') ?? '', /not available/i);
});

test('a built channel reports nothing to say', () => {
    const N = notifier();
    assert.equal(N.channelUnavailable('audio'), null);
    assert.equal(N.channelUnavailable('app_notification'), null);
});

// ── health vs. configuration ────────────────────────────────────────────────

test('★ email is healthy until something actually refuses it', () => {
    // Configured-but-never-exercised must read healthy. The alternative — verify
    // on every health poll — is a real SMTP connection every 30s to answer a
    // question whose answer almost never changes.
    const N = notifier();
    assert.equal(N.emailHealthy(), true);

    N._emailHealthy = false;      // a verify or a send was refused
    assert.equal(N.emailHealthy(), false);

    N._emailHealthy = true;       // a later send got through
    assert.equal(N.emailHealthy(), true);
});
