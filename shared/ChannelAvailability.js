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
// Notification owns the FACTS; this owns the RULE. Same split as
// shared/CommissionReadiness.js.
// ============================================================================

import { NOTIFY_CHANNELS, SPEAKER_CHANNELS } from './Notify.js';

/**
 * Why a channel cannot deliver right now, or null when it can.
 *
 * The reason is a sentence, not a code: it is written straight into the outcome
 * log and read by a person asking why they got no email.
 *
 * ★★ ALL FOUR CHANNELS ANSWER HERE NOW, not two. `sound` and `tts` leave
 * Notification._dispatch entirely — they become a Play on an annunciator — so
 * they were the two channels with no way to say "never set up", and they were
 * also the two whose absence is INVISIBLE: a silent house looks exactly like a
 * house with nothing to say. A fresh install with no speaker skipped them in a
 * WARN line naming the wrong sentinel, and one with no Piper threw a good
 * sentence that was swallowed by the detached play. Same fault email had before
 * `2f1d586`, two channels later.
 *
 * @param  {string} action_type   'email' | 'sound' | 'tts' | 'sms' |
 *                                'app_notification'
 * @param  {object} Facts
 *   email_configured    boolean   an SMTP transporter has been built
 *   speaker_configured  boolean   the announcement's annunciator resolves to a
 *                                 real output (the '@speaker' sentinel included)
 *   speech_installed    boolean   this host HAS a speech service (NOT whether
 *                                 it is answering — see the ⚠ below)
 * @returns {string|null}
 */
export function channelUnavailable(action_type, Facts = {}) {
    const {
        email_configured   = false,
        speaker_configured = true,
        speech_installed   = true,
    } = Facts;

    if (action_type === 'email' && !email_configured) {
        return 'Email is not configured on this server';
    }

    // ⚠ BOTH SPEAKER CHANNELS FAIL ON A MISSING SPEAKER, and `tts` additionally
    // on a missing speech service — a house can own a speaker and still be
    // unable to put words through it, which is the ordinary state of a box that
    // has never run setup-tts.sh.
    //
    // ⚠ THIS IS "NOT SET UP", NEVER "OFFLINE". A speaker someone unplugged is a
    // DIFFERENT fact with a different repair, answered by isTargetAvailable
    // before this is asked. Merging them would send a user to install software
    // because a cable came out.
    if (SPEAKER_CHANNELS.includes(action_type) && !speaker_configured) {
        return 'No speaker is set up on this server';
    }
    // ⚠⚠ INSTALLED, NOT WORKING — the two need OPPOSITE handling and this asks
    // only the first. A host that never ran setup-tts.sh skips, because optional
    // software nobody asked for has not failed. A host whose speech service is
    // installed and CRASHED must attempt and fail: it IS set up, so skipping it
    // with this sentence would send the user to install what they already have,
    // and the failure would never reach the System Fault that a dead speaker
    // raises. Same split email has had all along — a transporter that was never
    // built skips; one that is refused fails.
    if (action_type === 'tts' && !speech_installed) {
        return 'Text-to-speech is not set up on this server';
    }

    // Declared in the sender table and not implemented — _sendSms throws "not
    // yet implemented". Routed through the sender that is an ERROR and a
    // `failed` row on every fire, for a feature that does not exist yet.
    if (action_type === 'sms') {
        return 'SMS delivery is not available yet';
    }

    return null;
}

/**
 * Which of a step's channels cannot deliver, as { channel: reason }.
 *
 * ★ ONE CALL FOR A WHOLE ANNOUNCEMENT, because every reader of this asks about
 * a SET: the executor deciding which halves of a Play to build, the Broken rule
 * asking whether anything at all still reaches a person, and the editor
 * annotating four buttons. Three loops over the singular form is three places
 * for a channel to be forgotten.
 */
export function unavailableChannels(channels, Facts = {}) {
    const out = {};
    for (const channel of channels ?? []) {
        const why = channelUnavailable(channel, Facts);
        if (why) out[channel] = why;
    }
    return out;
}

/**
 * Does this step still reach SOMEBODY?
 *
 * ★★ THE GUARD THAT KEEPS "NOT SET UP" FROM BEING REPORTED AS BROKEN. A Tell
 * Someone step listing app_notification, email and tts on a box with no Piper
 * still puts the sentence on every screen in the house — nothing a person needed
 * was lost, and flagging it would put seventeen faults on a fresh install for a
 * feature nobody asked for. That exact mistake is what `2f1d586` was written to
 * undo. A step whose channels are ALL unavailable is a different thing: it is
 * live, and it does nothing, which is Broken.js's own definition.
 */
export function reachesNobody(channels, Facts = {}) {
    const list = channels ?? [];
    if (list.length === 0) return false;   // structural emptiness is not this fault
    return list.every(channel => channelUnavailable(channel, Facts) !== null);
}

/**
 * Which SERVER SETTING a step's silence points at, or null when nothing is
 * missing — one of 'speaker', 'tts', 'email'.
 *
 * ★ The token is a System Settings CARD, not a channel, because that is what the
 * answer is FOR: Broken.js turns it into `broken.no_<gap>`, REASON_FIX turns
 * that into the card, and the Monitor gathers every record stopped by the same
 * unset thing under its name. A reason nobody can act on is just a complaint.
 *
 * ⚠ THE SPEAKER OUTRANKS THE VOICE. A `tts` channel on a box with no speaker at
 * all is repaired on the Audio Devices card, not by installing Piper — sending
 * that user to run setup-tts.sh would cost them twenty minutes and a 190MB
 * download and leave them exactly as silent.
 *
 * Walked in NOTIFY_CHANNELS order rather than the order the step happens to
 * store its channels in, so two identically-broken steps cannot name two
 * different cards.
 */
export function notifyGap(channels, Facts = {}) {
    const list = channels ?? [];
    for (const channel of NOTIFY_CHANNELS) {
        if (!list.includes(channel)) continue;
        if (!channelUnavailable(channel, Facts)) continue;
        if (SPEAKER_CHANNELS.includes(channel) && Facts.speaker_configured === false) return 'speaker';
        if (channel === 'tts')   return 'tts';
        if (channel === 'email') return 'email';
    }
    return null;
}

/**
 * Why a channel will not deliver RIGHT NOW, or null when it will.
 *
 * ★★ THE DISPLAY QUESTION, AND IT IS BROADER THAN THE DISPATCH ONE ABOVE.
 * `channelUnavailable` asks "may we skip this?" and deliberately answers NO for
 * a channel that is set up and merely broken, because such a step must be
 * attempted so it fails loudly and raises a System Fault. A person BUILDING a
 * routine needs the other answer: whether the thing they just ticked is going
 * to work. Same facts, two questions, and folding them into one is how a
 * crashed service came to be reported as one that was never installed.
 *
 * ⚠ ONLY THE `false` HEALTH FACTS COUNT. `undefined`/absent means the health
 * poll has not reached that channel yet, and an editor must never accuse a
 * service it has no evidence against.
 */
export function channelNotWorking(action_type, Facts = {}) {
    const unavailable = channelUnavailable(action_type, Facts);
    if (unavailable) return unavailable;

    if (action_type === 'email' && Facts.email_healthy === false) {
        return 'Email is set up but the server is refusing our messages';
    }
    if (action_type === 'tts' && Facts.speech_working === false) {
        return 'Text-to-speech is installed but not responding';
    }
    return null;
}

/** The display counterpart of unavailableChannels — { channel: reason }. */
export function notWorkingChannels(channels, Facts = {}) {
    const out = {};
    for (const channel of channels ?? []) {
        const why = channelNotWorking(channel, Facts);
        if (why) out[channel] = why;
    }
    return out;
}
