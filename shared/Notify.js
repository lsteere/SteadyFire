// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// TELL SOMEONE — THE RULES
// ============================================================================
// One routine step, four ways out of the server. `notify` used to mean the two
// channels that need no hardware (the app inbox and an email) while anything
// SPOKEN or SOUNDED was a separate `command` step aimed at a speaker — so
// announcing one thing took two rows that always moved together, and on the
// live database they always did: every Play sat immediately after a notify, in
// the same routine, nine times out of ten as steps #1 and #2.
//
// The two rows also disagreed. The notify carried is_parallel=1 and its paired
// Play carried 0, in every single pair, because those were the two defaults —
// nobody chose it. That is what an accidental split looks like.
//
// ⚠ `Play` IS NOT REPLACED BY ANY OF THIS. It stays exactly what it was: a
// device command on an annunciator, reachable from the card and from a Control
// step. This action COMPOSES it — one of the ways of reaching a person is to
// make the server emit something — the same way the email channel composes SMTP
// without being a second mail client.
//
// Pure rules only, so the suite can load them and both halves can agree by
// construction rather than by whoever remembers. The editor decides what to
// SHOW from these; the executor decides what to SEND from the same ones.
// ============================================================================

/**
 * Every way a Tell Someone step can reach a person, in the order the editor
 * lists them under "How".
 *
 * ⚠ THESE STRINGS REACH THE SENDERS. `app_notification` and `email` ARE the
 * action_type values Notification._dispatch keys its senders off, which is why
 * they are spelled the server's way rather than given friendlier names. The two
 * speaker channels never reach _dispatch at all — they become a Play — so they
 * are spelled the way a person would say them.
 */
export const NOTIFY_CHANNELS = ['app_notification', 'email', 'sound', 'tts'];

/**
 * The channels that reach a person through an annunciator rather than a screen.
 *
 * ★ SOUND AND TTS ARE SEPARATE ANSWERS TO ONE QUESTION, and splitting them is
 * what let the Sound picklist drop its "None (message only)" row: unticking
 * `sound` IS that answer now, and a list offering both would be two spellings
 * of one state. See soundArg for the value that unticking actually stores —
 * the row went away, the VALUE it carried did not.
 */
export const SPEAKER_CHANNELS = ['sound', 'tts'];

/** The channels that put a sentence in front of a person. */
const _MESSAGE_CHANNELS = ['app_notification', 'email', 'tts'];

const _has = (channels, name) => Array.isArray(channels) && channels.includes(name);

/** Does this step reach an annunciator at all? Decides Annunciator + Volume. */
export function usesSpeaker(channels) {
    return SPEAKER_CHANNELS.some(c => _has(channels, c));
}

/**
 * Does this step need a sentence?
 *
 * ⚠ NOT ALWAYS, WHICH IS THE POINT OF SPLITTING SOUND OUT. A siren announces
 * something without saying anything — on the live database exactly one step
 * does that, the 120-second intruder siren — so demanding a message would make
 * the one genuinely wordless announcement unsaveable.
 */
export function needsMessage(channels) {
    return _MESSAGE_CHANNELS.some(c => _has(channels, c));
}

/** Only the email has an audience — see the ⚠ in Routine._executeNotify. */
export function needsAudience(channels) {
    return _has(channels, 'email');
}

/**
 * The `Sound` argument a Play should carry for these channels.
 *
 * ⚠ UNTICKING `sound` WRITES THE EMPTY ANSWER, IT DOES NOT OMIT THE FIELD, and
 * the difference is load-bearing rather than tidy. `LocalAdapter.getArgApplies` decides
 * Repeat-vs-Duration from the Sound VALUE: the empty string is on the Repeat
 * side deliberately ("a Play that only speaks can still be asked to say it
 * twice"), while an ABSENT Sound resolves to the configured default and lands on
 * whichever side that sound is on. Omitting it would make "say it twice" appear
 * and disappear according to which .wav happens to be the server default.
 *
 * '' is `LocalAdapter.SOUND_NONE` — the empty answer playParts already reads as "no
 * sound". Stated there, spelled here, never redefined.
 *
 * ⚠ TICKED BUT NEVER PICKED STAYS ABSENT, never ''. The picker shows the default
 * for an untouched Sound, so absent must mean the default; coercing it to ''
 * played no sound under a picker reading "Chime".
 */
export function soundArg(channels, picked_sound) {
    return _has(channels, 'sound') ? picked_sound : '';
}

/**
 * Which Play arguments this step is allowed to carry.
 *
 * ⚠ ONLY THE OUTER GATE. Repeat-vs-Duration is NOT decided here and must never
 * be copied here: `LocalAdapter.getArgApplies` already answers it from the live sounds
 * directory, ships the answer as an `applies_when` rule on the arg schema, and
 * the editor's generic `argApplies` honours it. Drop a `siren_loop.wav` in and
 * Duration starts being offered with nothing in this file to update. A second
 * copy of that rule is exactly the drift the one-predicate note warns about.
 *
 * ⚠⚠ `Message` IS A REAL Play ARGUMENT AND MUST NEVER BE OFFERED HERE. It is
 * what the `tts` channel IS — the executor fills it from this step's own
 * sentence — so rendering it put a SECOND message box on the form, below the
 * annunciator, and anything typed into it was silently overwritten on the way
 * out. Two boxes for one sentence, one of them inert.
 *
 * ★ `Urgency` IS YoLink's SPELLING OF `Sound`, so it is gated with it rather
 * than shown alongside. An output with a filesystem names a FILE; one without
 * keeps the urgency rung, and that rung is what selects the tone (migration
 * 2020 retired the ladder only where files replaced it). Either way it answers
 * "what noise", so a step that is not making one must not be asked.
 */
const _PLAY_ARG_NEVER = ['Message'];
const _PLAY_ARG_SOUND = ['Sound', 'Urgency'];

/** Is this Play argument the one that chooses WHAT sounds — a Pi speaker's
 *  Sound file, a SpeakerHub's Urgency tone? The editor's sample button rides on
 *  exactly these. */
export function isSoundArg(arg_name) {
    return _PLAY_ARG_SOUND.includes(arg_name);
}

export function playArgApplies(channels, arg_name) {
    if (!usesSpeaker(channels))            return false;
    if (_PLAY_ARG_NEVER.includes(arg_name)) return false;
    if (_PLAY_ARG_SOUND.includes(arg_name)) return _has(channels, 'sound');
    return true;
}

/**
 * The Play arguments carried on a Tell Someone step, read off its args (a
 * loaded step's `args`, or the editor's draft).
 *
 * ★★ THEY RIDE AT THE TOP LEVEL, AND THEY HAVE TO. They were nested under a
 * `play` object at first, which read tidily and quietly broke parameterization:
 * RoutineParam._marksIn is DELIBERATELY shallow ("every argument the editors can
 * write is a leaf of this object", so a curve's rows can never be mistaken for a
 * mark), so a "?" inside `play` was invisible to the binder. The
 * step could not ask for its own volume the way a Play always could. Flattening
 * restores the invariant instead of weakening the scanner. Migration 2040.
 *
 * ★ THE TWO KINDS OF KEY ARE TOLD APART BY CASE, which is the project's own
 * naming law rather than a convention invented here: data elements are
 * snake_case (channels, message, audience, annunciator_cid) and protocol
 * arguments arrive from the command dictionary PascalCase (Sound, Volume,
 * Repeat, Duration). So no list has to be kept in sync with the dictionary, and
 * a protocol that adds an argument gets it for nothing.
 *
 * ⚠ WHICH IS ALSO WHY NO ACTION FIELD HERE MAY EVER BE PascalCase. One would be
 * silently sent to a speaker as an argument.
 */
export function playArgsOf(params) {
    return Object.fromEntries(Object.entries(params ?? {})
        .filter(([k]) => /^[A-Z]/.test(k)));
}

/**
 * What stops this step from being saveable — a key, or null when it is fine.
 *
 * One function so the editor's Save button and the executor's validation cannot
 * drift: the editor asks it to decide whether to enable Save, the server asks it
 * before sending anything, and a row written by a stale tab hits the same rule.
 *
 * @param {object} spec
 * @param {string[]} spec.channels
 * @param {string[]} [spec.audience]
 * @param {string}   [spec.annunciator_cid]
 * @param {string}   [spec.message]
 * @returns {string|null}
 */
export function notifyProblem({ channels, audience, annunciator_cid, message } = {}) {
    if (!Array.isArray(channels) || channels.length === 0) return 'no_channel';
    if (channels.some(c => !NOTIFY_CHANNELS.includes(c)))   return 'unknown_channel';
    if (needsAudience(channels) && !(audience?.length))     return 'no_audience';
    if (usesSpeaker(channels)  && !annunciator_cid)         return 'no_annunciator';
    if (needsMessage(channels) && !String(message ?? '').trim()) return 'no_message';
    return null;
}

// ── Audience ────────────────────────────────────────────────────────────────
// One flat multi-select, grouped for reading: Everyone, then roles, then named
// people. Stored as prefixed tokens rather than three columns so the list the
// user picked round-trips as the list they picked.

export const AUDIENCE_EVERYONE = 'all';
export const AUDIENCE_ROLE_PREFIX = 'role:';
export const AUDIENCE_USER_PREFIX = 'user:';

/**
 * ★ EVERYONE IS A SUPERSET, NOT A PEER. Picking it alongside "Larry" promises a
 * narrowing that does not happen, so choosing it clears the rest and the editor
 * disables them. Enforced here rather than in the picker so a stale tab, an API
 * write and the resolver all collapse it the same way.
 */
export function normalizeAudience(audience) {
    const list = Array.isArray(audience) ? audience.filter(Boolean) : [];
    if (list.includes(AUDIENCE_EVERYONE)) return [AUDIENCE_EVERYONE];
    return [...new Set(list)];
}

/** Split an audience list into the three things a resolver has to look up. */
export function readAudience(audience) {
    const list = normalizeAudience(audience);
    return {
        everyone: list.includes(AUDIENCE_EVERYONE),
        roles:    list.filter(a => a.startsWith(AUDIENCE_ROLE_PREFIX)).map(a => a.slice(AUDIENCE_ROLE_PREFIX.length)),
        user_ids: list.filter(a => a.startsWith(AUDIENCE_USER_PREFIX)).map(a => a.slice(AUDIENCE_USER_PREFIX.length)),
    };
}
