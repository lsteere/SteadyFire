// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// ChannelAvailability.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// ★ The bug these exist for: on a fresh install with no SMTP credentials, every
// alert carrying an email action was handed to the sender anyway. It threw,
// _dispatch caught it, and the result was an ERROR log line plus a `failed`
// outcome row — per alert, per action, forever. A new user's first look at a
// perfectly healthy system was a log full of email errors.
//
// ⚠ This file's ancestor imported Notification.js directly and PASSED locally
// while failing the release gate, which runs the suite against a staged archive
// with no node_modules — Notification imports nodemailer. The rule moved to
// shared/ so it could be tested at the one moment testing matters most. See
// .gitattributes for the general form of that trap.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { channelUnavailable } from '../shared/ChannelAvailability.js';

test('★ email with no transporter is unavailable, with a reason a person can read', () => {
    const why = channelUnavailable('email', { email_configured: false });
    assert.ok(why, 'unconfigured email reported itself as available');
    assert.match(why, /not configured/i);
});

test('email with a transporter is available — availability is not health', () => {
    // A built transporter means "set up", nothing more. Whether the far end
    // accepts us is Notification.emailHealthy(), and the two must not be
    // collapsed: a working config that starts failing has to be able to go DOWN
    // rather than silently fall back to "not configured".
    assert.equal(channelUnavailable('email', { email_configured: true }), null);
});

test('★ SMS is unavailable rather than failing — it was never built', () => {
    // _sendSms throws "not yet implemented". Routed through the sender that is
    // an ERROR and a `failed` row for a feature that does not exist yet.
    assert.match(channelUnavailable('sms', { email_configured: true }) ?? '', /not available/i);
});

test('a built channel reports nothing to say', () => {
    const configured = { email_configured: true };
    assert.equal(channelUnavailable('audio', configured), null);
    assert.equal(channelUnavailable('app_notification', configured), null);
});

test('missing facts never make a channel look available', () => {
    // Called with nothing at all, email must still read as unconfigured — the
    // default that errs toward `skipped` rather than toward a false failure.
    assert.ok(channelUnavailable('email'));
});
