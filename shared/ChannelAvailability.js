// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// CHANNEL AVAILABILITY — the difference between "never set up" and "failed"
// ============================================================================
// ★ A CHANNEL THAT WAS NEVER SET UP HAS NOT FAILED.
//
// This exists because a fresh install with no SMTP credentials handed every
// email action to the sender anyway. It threw, dispatch caught it, and the
// result was an ERROR log line plus a `failed` outcome row — per alert, per
// action, forever. A new user's first look at a perfectly healthy system was a
// log full of email errors, and the outcome log recorded a delivery failure for
// a delivery nobody had asked for.
//
// The two states need different words because they need different responses:
//
//   not available — optional and absent, or not built yet. Nothing is wrong.
//                   The outcome is `skipped`, and the monitor reports
//                   not_configured. Nobody is paged.
//   failed        — configured, attempted, refused. Something IS wrong, and
//                   that is worth a red pip and a line in the log.
//
// ⚠ Availability is NOT health. A built transporter means "set up", nothing
// more; whether the far end accepts us is a separate question answered by real
// send outcomes. Collapse the two and a working config that starts failing
// quietly reads as "not configured" instead of going down.
//
// Lives in shared/ rather than on Notification for a mechanical reason worth
// knowing: `make-release.sh` runs the suite against the staged git archive,
// which has NO node_modules. Notification.js imports nodemailer at module top,
// so anything that reaches it is unreachable from the release gate. A rule with
// no third-party imports can be tested at the one moment testing matters most.
// Notification owns the FACTS; this owns the RULE. Same split as
// shared/CommissionReadiness.js.
// ============================================================================

/**
 * Why a channel cannot deliver right now, or null when it can.
 *
 * The reason is a sentence, not a code: it is written straight into the outcome
 * log and read by a person asking why they got no email.
 *
 * @param  {string} action_type   'email' | 'audio' | 'sms' | 'app_notification'
 * @param  {object} Facts
 *   email_configured  boolean   an SMTP transporter has been built
 * @returns {string|null}
 */
export function channelUnavailable(action_type, Facts = {}) {
    const { email_configured = false } = Facts;

    if (action_type === 'email' && !email_configured) {
        return 'Email is not configured on this server';
    }

    // Declared in the sender table and not implemented — _sendSms throws "not
    // yet implemented". Routed through the sender that is an ERROR and a
    // `failed` row on every fire, for a feature that does not exist yet.
    if (action_type === 'sms') {
        return 'SMS delivery is not available yet';
    }

    return null;
}
