// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// AUDIO RULES
// ============================================================================
// The two decisions a player has to make before it opens a sound device:
// HOW MANY times to play, and whether an arriving sound may interrupt the one
// already sounding.
//
// Both live here rather than in the player because they are pure, they are
// stated as rules elsewhere (docs/annunciators-and-sirens.md), and shared/ is
// what the test suite can load. The player owns processes and buffers; this
// file owns the arithmetic.
//
// Used by the server's AudioPlayer today. A protocol adapter that delegates to
// a device with its own repeat semantics (YoLink's SpeakerHub counts a repeat
// of 0 as "play once") converts at its own edge — this is the canonical form
// those adapters convert FROM, and it must not learn any device's dialect.
// ============================================================================

import { LEVEL } from './Severity.js';

/**
 * How long a play request should sound.
 *
 * ⚠ DURATION BELONGS TO LOOPABLE SOUNDS ONLY. Looping is a property of the
 * SOUND, not of the request: a siren is authored to loop seamlessly (continuous
 * phase across its own seam, and edges that are never faded) and can honestly
 * run for ten minutes; a struck chime cannot, and asking it to would just
 * replay the strike with a seam every time. So a duration on a non-loopable
 * sound is IGNORED rather than rejected — the editor does not offer the field
 * for such a sound, and a stale value arriving from an older routine must not
 * fail the play.
 *
 * A loopable sound with no duration plays a COUNT like anything else, which is
 * what keeps an existing alert that plays alarm.wav sounding exactly once — and
 * what a loopable sound falls back to now that the editor offers it no Repeat
 * to set (LocalAdapter.getArgApplies), so an absent duration is the only way one can
 * arrive.
 *
 * @param   {object}  Request_
 * @param   {boolean} Request_.is_loopable  the sound loops seamlessly
 * @param   {number}  [Request_.repeat]     EXTRA plays; absent/invalid means 0
 * @param   {number}  [Request_.duration_ms] loopable sounds only
 * @returns {{ mode: 'count'|'until', count: number, duration_ms: number|null }}
 */
export function playPlan({ is_loopable = false, repeat = null, duration_ms = null } = {}) {
    const ms = Number(duration_ms);
    if (is_loopable && Number.isFinite(ms) && ms > 0) {
        return { mode: 'until', count: 0, duration_ms: Math.round(ms) };
    }
    return { mode: 'count', count: playCount(repeat), duration_ms: null };
}

/**
 * Turn a Repeat argument into a number of plays.
 *
 * ⚠ REPEAT COUNTS REPEATS, NOT PLAYS — so a Repeat of 0 sounds it once, 1
 * sounds it twice, and the word means what it says. It counted PLAYS until
 * migration 2018, which made 0 and 1 the same request and left no way to spell
 * "just once" that read like once. The honest reading is also the one YoLink
 * already documents for its SpeakerHub ("0 or null means not repeat"), so the
 * canonical form and that adapter's dialect are now the same number and the
 * conversion at its edge is gone.
 *
 * ⚠ ZERO MEANS ONCE, and so does absent, negative and unparseable. Nothing in
 * this system asks to play a sound zero times — a request to make a noise is
 * already the decision to make it — so clamping up is the reading that cannot
 * silently swallow an alarm.
 */
export function playCount(repeat) {
    const n = Number(repeat);
    if (!Number.isFinite(n) || n < 0) return 1;
    return Math.floor(n) + 1;
}

/**
 * The extension the player can actually open.
 *
 * ⚠ WAV ONLY, AND THAT IS NOT AN OVERSIGHT. AudioPlayer parses RIFF/WAVE itself
 * to learn the sample rate and clip length (see loopCount), so a .mp3 dropped in
 * the sounds directory is not a sound this system can play. Offering it in the
 * picker would be a lie the user only discovers when the alarm stays silent.
 */
const _SOUND_EXTENSION = '.wav';

/** The `_loop` marker, kept in one place because three functions read it. */
const _LOOP_SUFFIX = '_loop';

/**
 * Is this directory entry a sound the system can offer?
 *
 * Dotfiles are excluded so an editor's `.chime.wav.swp` and a synced
 * `._chime.wav` never reach the picker.
 */
export function isSoundFile(file_name) {
    const s = String(file_name ?? '');
    return !s.startsWith('.') && s.toLowerCase().endsWith(_SOUND_EXTENSION);
}

/**
 * Does a file copied in by hand loop seamlessly? Its FILENAME says so.
 *
 * ★ READ ONCE, WHEN THE FILE IS REGISTERED. Since migration 5021 a sound's
 * looping is its row's (sound.is_loopable): the shipped sounds are seeded with
 * it, and a sound the app adds sets it. This marker is how a .wav dropped into
 * a library by hand says what it is, because a row cannot travel with a file —
 * so `siren_loop.wav` registers as a loop, and renaming the file afterwards
 * changes nothing (the row keeps its cid, its name and its loop).
 */
export function soundLoops(file_name) {
    return _soundStem(file_name).endsWith(_LOOP_SUFFIX);
}

/**
 * What a person should see in the picker: no extension, no `_loop`, no
 * underscores.
 *
 * The marker is machinery, not vocabulary — a user who named a file
 * `front_door_loop.wav` meant "front door", and showing them "front door loop"
 * would make them think the loop was part of the name and rename it away.
 */
export function soundLabel(file_name) {
    const stem = _soundStem(file_name);
    const bare = stem.endsWith(_LOOP_SUFFIX) ? stem.slice(0, -_LOOP_SUFFIX.length) : stem;
    const words = bare.replace(/[_-]+/g, ' ').trim();
    if (!words) return String(file_name ?? '');
    return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * The headings a sound can be listed under, in the order the list shows them.
 *
 * ★ A SOUND'S HEADING IS ITS ROW'S (sound.heading), not its folder's. A folder
 * only SEEDS it, once, when the scan registers a file it has no row for (a
 * sound copied in by hand) — see soundCategory. A heading not named here (a
 * house folder somebody made) sorts after these, and 'other' — a file at the
 * top of the shipped library — last of all.
 */
export const SOUND_HEADINGS = Object.freeze([
    'attention', 'arrival', 'confirmation', 'reminder', 'warning', 'emergency', 'wake', 'mine',
]);

/** Where a heading sorts: SOUND_HEADINGS order, then any other, then 'other'. */
export function soundHeadingRank(key) {
    if (key === 'other') return SOUND_HEADINGS.length + 2;
    const i = SOUND_HEADINGS.indexOf(key);
    return i >= 0 ? i : SOUND_HEADINGS.length + 1;
}

/**
 * The heading a folder's name gives a newly registered sound, and its words.
 *
 * A leading number is ordering for the person browsing the files and is not
 * part of the heading: `10_attention` is "attention". `label` is the folder's
 * own words, for a heading no translation names (option_group.<key>).
 *
 * @param   {string|null} dir_name  null for a file at the top of its library
 * @param   {string}      top       the heading such a file gets
 * @returns {{ key: string, label: string }}
 */
export function soundCategory(dir_name, top = 'other') {
    const raw   = dir_name ? dir_name.replace(/^\d+_/, '') : top;
    const key   = raw.toLowerCase();
    return { key, label: headingLabel(key) };
}

/** A heading's own words — "my_sounds" → "My sounds". */
export function headingLabel(key) {
    const words = String(key ?? '').replace(/[_-]+/g, ' ').trim();
    return words ? words.charAt(0).toUpperCase() + words.slice(1) : '';
}

/** Filename minus its extension, lowercased — the form both readers above want. */
function _soundStem(file_name) {
    const s = String(file_name ?? '').toLowerCase();
    return s.endsWith(_SOUND_EXTENSION) ? s.slice(0, -_SOUND_EXTENSION.length) : s;
}

/**
 * Normalize a Play command's Urgency argument to a LEVEL.
 *
 * ⚠ EVERY ANNUNCIATOR MUST READ AN URGENCY THE SAME WAY. A group action sends
 * one params object to every member, so two private clamps that drift by one
 * rung would sound two different alarms for one request.
 *
 * Its readers are now the SpeakerHub — which has four fixed tones and no
 * filesystem, so an urgency really is the only thing it can be told — and
 * arbitration, which needs a number whether or not anyone typed one. A Pi
 * annunciator names a file instead and does not come through here.
 *
 * ★ ABSENT MEANS SERIOUS, not nothing and not emergency. A play request with no
 * urgency is still a decision to make a noise, so it cannot fall to the bottom
 * of the ladder and become the quietest thing in the house; and it must not
 * reach EMERGENCY either, because that rung is what preempts a sound already
 * playing (see preempts). The rung below is the one that is honest about an
 * unstated intent.
 */
export function playLevel(urgency) {
    // ⚠ ABSENT IS NOT ZERO, though JavaScript will happily say it is:
    // Number(null) and Number('') are both 0, which is NOMINAL — the quietest
    // rung. A routine param stored as JSON null, or an untouched picklist
    // sending '', would land there and make the softest sound in the house out
    // of a request whose urgency was never stated. Only a real 0 means Nominal.
    if (urgency == null || urgency === '') return LEVEL.SERIOUS;
    const n = Number(urgency);
    if (!Number.isFinite(n)) return LEVEL.SERIOUS;
    return Math.max(LEVEL.NOMINAL, Math.min(LEVEL.EMERGENCY, Math.round(n)));
}

/**
 * What a Play request actually produces on an output: an alert sound, spoken
 * words, or both — the sound first, then the words.
 *
 * ★ ONLY AN EMPTY SOUND IS SILENCE. An ABSENT sound is the default sound, with
 * or without a message — the Sound picker shows the default for an untouched
 * field, so reading absent as "no sound" played nothing under a picker that
 * said "Chime". '' (LocalAdapter.SOUND_NONE) is what an unticked Sound toggle sends,
 * and it is the one way to ask for words alone.
 *
 * A request with neither still makes a noise, even with an empty sound: `On` is
 * Play with everything defaulted, and a Play that neither plays nor speaks would
 * do nothing. WHICH sound belongs to the output (it owns the directory); this
 * only answers whether there is one.
 *
 * ⚠ THE LEVEL IS NOT A THING THE USER TYPES ANY MORE. Naming a file said nothing
 * about how urgent the occasion was — the same klaxon is a smoke alarm at 3am
 * and a doorbell test at noon — so urgency stopped being a Play argument and
 * everything a routine sounds now arbitrates at the default rung. `level` stays
 * a parameter because arbitration still reads it (see preempts) and the alert
 * path is where a real one will come from: an alert already knows its own
 * priority. Until that lands, nothing preempts, and that is a deliberate,
 * recorded loss rather than an oversight.
 *
 * @param   {object} Request_
 * @param   {*}      [Request_.sound]    Play's Sound argument, absent or ''
 * @param   {*}      [Request_.message]  Play's Message argument, absent or ''
 * @param   {*}      [Request_.level]    caller's urgency; absent means SERIOUS
 * @returns {{ sound: boolean, speech: boolean, level: number }}
 */
export function playParts({ sound = null, message = null, level = null } = {}) {
    const has_message = message != null && String(message).trim() !== '';
    const has_sound   = sound == null || String(sound).trim() !== '';
    return {
        sound:  has_sound || !has_message,
        speech: has_message,
        level:  playLevel(level),
    };
}

/**
 * How many whole clips fill a duration.
 *
 * ⚠ A LOOP MUST BE BOUNDED BY A COUNT, NOT BY A CLOCK ALONE. Writing clips
 * "until the deadline passes" paces itself only on the sound device pushing
 * back, so an output that swallows data faster than real time — a null sink, a
 * heavily buffered mixer — spins the loop and writes hundreds of megabytes of
 * PCM for a one-second request. Deriving the count from the clip's own length
 * makes the plan the same on every device; a wall-clock check then survives only
 * as an early exit for a device that runs SLOW.
 *
 * Rounds UP, so a duration that is not a whole number of clips finishes its last
 * cycle rather than cutting it. A seamless loop cut mid-cycle is heard as a
 * fault, and overshooting by part of one clip is not.
 *
 * A clip of no length would divide to Infinity and hang the loop forever, so it
 * yields a single play — a malformed WAV must fail as one quiet sound, never as
 * a spin.
 */
export function loopCount(duration_ms, clip_ms) {
    const ms   = Number(duration_ms);
    const clip = Number(clip_ms);
    if (!Number.isFinite(ms) || ms <= 0)     return 1;
    if (!Number.isFinite(clip) || clip <= 0) return 1;
    return Math.max(1, Math.ceil(ms / clip));
}

/** What identifies a config.audio_devices entry; null when nothing does. */
export function outputId(Device_) {
    return Device_?.id ?? Device_?.alsa_device ?? null;
}

/** What a speaker is called: the name a person gave it, else the hardware's. */
export function outputName(Device_) {
    return Device_?.user_name || Device_?.name || outputId(Device_) || '';
}

/**
 * Is this entry one of this machine's own outputs? device_type defaults to
 * 'local'; anything else (a Chromecast) cannot be sounded yet.
 */
export function isLocalOutput(Device_) {
    return (Device_?.device_type ?? 'local') === 'local' && outputId(Device_) !== null;
}

/**
 * The server's default speaker: the one chosen, else the first.
 *
 * ★ WITH A SPEAKER SET UP THERE IS ALWAYS A DEFAULT. Left to a person to tick,
 * a server with one speaker and no default skipped every step that speaks on
 * the default speaker. The server and the Speakers card both ask here, so the
 * speaker the card names is the one that sounds.
 *
 * @param   {object[]} Devices_   config.audio_devices, in order
 * @param   {string}   chosen_id  config.default_audio_device, or null
 * @returns {object|null} the entry, or null with no speaker at all
 */
export function defaultOutput(Devices_, chosen_id) {
    const Local_ = (Devices_ ?? []).filter(isLocalOutput);
    return Local_.find(Device_ => outputId(Device_) === chosen_id) ?? Local_[0] ?? null;
}

/**
 * The endpoint_id an audio output gets on the Host node.
 *
 * ⚠ THIS FUNCTION IS FROZEN. Its output is baked into every endpoint_cid the
 * Host adapter produces, and those cids are stored — a watch source, a routine
 * action, a group member, a service setting. Changing the arithmetic silently
 * re-points all of them at a speaker that may not be the one the user chose,
 * with nothing to detect it: every cid still parses, still resolves, and now
 * means something else.
 *
 * ★ WHY A HASH RATHER THAN THE POSITION IN THE CONFIG. endpoint_id has to be a
 * number (parseId parses it), and config.audio_devices is an ordered list a
 * human edits. Numbering by position means deleting the first entry renumbers
 * the second, so every routine aimed at "the USB speaker" would start sounding
 * the HDMI monitor — an operator edit, in a file with no mention of cids,
 * re-aiming a siren. Deriving from the output's own id makes reordering,
 * inserting and deleting other entries all harmless.
 *
 * FNV-1a over the id, into 1000-9999. A collision would put two outputs on one
 * endpoint; at a handful of devices in 9000 slots that is vanishingly unlikely,
 * and the adapter checks for it at load rather than trusting the odds.
 */
export function outputEndpointId(output_id) {
    const s = String(output_id ?? '');
    let h = 0x811c9dc5;                       // FNV offset basis
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h  = Math.imul(h, 0x01000193) >>> 0;  // FNV prime, kept unsigned 32-bit
    }
    return 1000 + (h % 9000);
}

/**
 * The outputs ALSA reports, parsed out of `aplay -l`.
 *
 * Lives here rather than beside the exec that produces the text because the
 * PARSE is the part that can be wrong, and shared/ is what the test suite can
 * load. Two callers need the answer — the System Settings picker offering devices
 * to add, and the Local adapter deciding which of the configured ones are still
 * plugged in — and a second regex would be a second set of speakers.
 *
 * ★ THE CARD IS NAMED, NEVER NUMBERED. Linux numbers cards in the order it finds
 * them, so `hw:3,0` could be another speaker after a restart. The name is the
 * card's own (`vc4hdmi0`), and ALSA takes it wherever it takes the number. Two
 * identical USB cards are still named in the order found (`Device`, `Device_1`).
 *
 * ⚠ THE `alsa_device` IT BUILDS IS AN IDENTITY, NOT A DESCRIPTION. It is the
 * exact string config.audio_devices entries carry, which is what makes
 * presence a set membership test. Change the shape here and every configured
 * device reads as unplugged.
 *
 * Lines that are not device declarations (the "**** List of PLAYBACK Hardware
 * Devices ****" banner, the indented Subdevice lines) simply do not match and
 * are skipped — the format has been stable for two decades, but an unparseable
 * line must never become a missing speaker.
 *
 * @param {string} stdout - raw `aplay -l` output
 * @returns {{card_num: number, device_num: number, name: string, alsa_device: string}[]}
 */
export function parseAplayOutputs(stdout) {
    // card N: id [Friendly Card Name], device M: id [Friendly Device Name]
    const line_re = /^card\s+(\d+):\s+(\S+)\s+\[([^\]]+)\],\s+device\s+(\d+):/;
    const devices = [];
    for (const line of String(stdout ?? '').split('\n')) {
        const m = line.match(line_re);
        if (!m) continue;
        const card_num   = parseInt(m[1], 10);
        const device_num = parseInt(m[4], 10);
        devices.push({
            card_num,
            device_num,
            name:        m[3].trim(),
            alsa_device: `hw:CARD=${m[2]},DEV=${device_num}`,
        });
    }
    return devices;
}

const _NUMBERED = /^(?:plug)?hw:(\d+)(?:,(\d+))?$/;

/**
 * config.audio_devices with every card NUMBER replaced by the card's name, or
 * null when nothing changes. Speakers were saved by number through v0.23.
 *
 * ★ ONLY WHAT IS CERTAIN. A number is believed only while the card there still
 * has the name saved with the speaker; otherwise the one unclaimed card of that
 * name is taken. Failing both, the entry keeps its number, which matches no
 * output and so shows as not connected — never as somebody else's speaker.
 *
 * ★ `id` NEVER CHANGES: it is what the speaker's cid is made from
 * (outputEndpointId), so everything aimed at the speaker still is.
 *
 * @param {object[]} Devices_  config.audio_devices
 * @param {object[]} outputs   parseAplayOutputs
 * @returns {object[]|null}
 */
export function nameOutputCards(Devices_, outputs) {
    const List_   = Devices_ ?? [];
    const claimed = new Set(List_.map(Device_ => Device_.alsa_device));
    const named   = new Map();   // position in the list -> the address it takes
    const take    = (i, Output_) => { named.set(i, Output_.alsa_device); claimed.add(Output_.alsa_device); };

    const numbered = List_.flatMap((Device_, i) => {
        const m = String(Device_.alsa_device ?? '').match(_NUMBERED);
        return m ? [{ i, name: Device_.name, card: Number(m[1]), dev: Number(m[2] ?? 0) }] : [];
    });
    // Every number that still holds first, so a search by name cannot take a
    // card that another speaker's number names.
    for (const { i, name, card, dev } of numbered) {
        const At_ = outputs.find(o => o.card_num === card && o.device_num === dev);
        if (At_ && (!name || At_.name === name) && !claimed.has(At_.alsa_device)) take(i, At_);
    }
    for (const { i, name, dev } of numbered) {
        if (named.has(i) || !name) continue;
        const free = outputs.filter(o => o.name === name && o.device_num === dev && !claimed.has(o.alsa_device));
        if (free.length === 1) take(i, free[0]);
    }

    if (named.size === 0) return null;
    return List_.map((Device_, i) => (named.has(i) ? { ...Device_, alsa_device: named.get(i) } : Device_));
}

/**
 * The card an ALSA device string lives on, as amixer's `-c` wants it.
 *
 * Accepts the name form parseAplayOutputs builds (`hw:CARD=Device,DEV=0`), the
 * number form (`hw:0,0`) and either as `plughw:`. Anything else — `default`, a
 * PCM defined in asound.conf — names no card we can see, so it answers null
 * and the caller leaves that output's mixer alone.
 *
 * @param {string|null} alsa_device
 * @returns {string|null}
 */
export function cardOfDevice(alsa_device) {
    const m = String(alsa_device ?? '').match(/^(?:plug)?hw:(?:CARD=)?([^,]+)/);
    return m ? m[1] : null;
}

// The PCMs that take a card and a device and nothing else.
const _CARD_PCMS = '(?:plug)?hw|default|sysdefault|front|hdmi|iec958|dmix|usbstream|surround\\d\\d';
const _OUTPUT_DEVICE = new RegExp(`^(?:[A-Za-z0-9_.-]+|(?:${_CARD_PCMS}):[A-Za-z0-9_=,-]+)$`);

/**
 * Is this the ADDRESS of a sound output — a card and device (`hw:0,0`,
 * `plughw:CARD=Device,DEV=0`, `sysdefault:CARD=Headphones`), or a bare PCM name
 * the operator defined in asound.conf?
 *
 * ★★ `aplay -D` TAKES MORE THAN ADDRESSES. ALSA's own `file` and `tee` PCMs
 * write the sound to a file named in the string, and a file name beginning
 * with `|` is run as a shell command — so `file:'|anything',raw` ran as the
 * service account, from the speaker-test button's own parameter. A character
 * check cannot close that (`file:/any/path,raw` needs no quote and no pipe),
 * so what is allowed is stated by SHAPE: arguments only on the PCMs that
 * address a card, and a bare name carries no arguments at all.
 *
 * Asked at save (Config.write) and again at use (AudioPlayer), since
 * config.json can be edited by hand and a test names its device itself.
 *
 * @param {*} alsa_device
 * @returns {boolean}
 */
export function isOutputDevice(alsa_device) {
    return typeof alsa_device === 'string' && _OUTPUT_DEVICE.test(alsa_device);
}

/**
 * Which of a card's mixer controls set how loud its OUTPUT is, parsed out of
 * `amixer -c N scontents`.
 *
 * ★ NOT EVERY PLAYBACK VOLUME IS THE OUTPUT. A USB speaker with a microphone
 * reports 'Mic' with a playback volume too — that is the mic looped back into
 * the speaker, and raising it is feedback, not loudness. A control that also
 * has a capture side, or is named for an input, is an input's monitor level
 * and is skipped.
 *
 * @param {string} stdout - raw `amixer -c N scontents` output
 * @returns {string[]} simple control names
 */
export function outputLevelControls(stdout) {
    const controls = [];
    let name = null;
    for (const line of String(stdout ?? '').split('\n')) {
        const head = line.match(/^Simple mixer control '(.+)',\d+$/);
        if (head) { name = head[1]; continue; }
        const caps = line.match(/^\s+Capabilities:\s+(.*)$/);
        if (!caps || name === null) continue;
        const set = new Set(caps[1].split(/\s+/));
        const is_input = set.has('cvolume') || /\b(mic|line|capture|input)\b/i.test(name);
        if (set.has('pvolume') && !is_input) controls.push(name);
        name = null;
    }
    return controls;
}

/**
 * The pad a newly added output starts with, in ms.
 *
 * ★ A NEW SPEAKER STARTS PADDED, NOT BARE. Zero is what every scanned device
 * used to get, and zero is silently wrong on real hardware — the failure is a
 * clipped opening that a person has to notice, diagnose and then find a setting
 * for. The failure in the other direction is a sound that starts a beat late,
 * which is visible, harmless, and one field away from being tuned down.
 *
 * ⚠ MEASURED AT THIS LENGTH, with the lead-in tone below: the first word
 * survives on hardware whose amplifier un-mutes out of standby. A quieter pad
 * needed longer — noise at -35 dBFS took about 500ms to wake the same amplifier
 * — but the tone trips its detector fast enough that 500ms is whole. Raising
 * this would delay every announcement to buy margin nothing has asked for.
 *
 * It is only a STARTING point: the Speakers card edits it per speaker, and
 * an entry that already carries a value is never overwritten by it.
 */
export const DEFAULT_START_SILENCE_MS = 500;

/** The longest pad the Speakers card offers, in ms. */
export const MAX_START_SILENCE_MS = 3000;

// The lead-in tone. 35 Hz is below what a small speaker reproduces, so the level
// can sit far above the detector's threshold and still go unheard. The fade keeps
// a tone this loud from arriving as a click. ⚠ Do not lower the frequency to make
// it safer on big speakers: everything ahead of the detector is AC-coupled, so a
// lower tone reaches it weaker. At 10 Hz some amplifiers never woke at all.
const _LEAD_IN_HZ      = 35;
const _LEAD_IN_LEVEL   = 0.09;   // ≈ -21 dBFS
const _LEAD_IN_FADE_MS = 80;

/**
 * The lead-in an output needs before its first real sample.
 *
 * ★ SOUND HARDWARE IS NOT READY WHEN ALSA ACCEPTS THE FIRST BYTE. An HDMI sink
 * negotiates its signal path and a powered speaker's amplifier un-mutes itself
 * out of idle; both take a fraction of a second, during which the samples handed
 * to them are simply lost. So the opening of the first sound after a device has
 * been quiet gets eaten — a chime that starts mid-tone, a sentence missing its
 * first syllable.
 *
 * ★★ THE LEAD-IN IS NOT SILENCE, AND MUST NEVER BE PUT BACK TO SILENCE. It was
 * silence for exactly as long as it took to test it properly, and it did not
 * work: an amplifier with auto-standby cannot be woken by digital zeros, because
 * zeros are indistinguishable from no stream at all. It sleeps through the whole
 * pad and starts un-muting only when the first real sample arrives, so the words
 * are lost exactly as before — just later. MEASURED on this machine, by ear,
 * with the first word of a counting phrase as the probe:
 *
 *     2500ms of zeros ............... still clipped
 *     noise at -50 dBFS ............. still clipped
 *     noise at -42 dBFS ............. still clipped
 *     noise at -38 dBFS ............. clean, but the hiss is audible
 *     35 Hz tone at -21 dBFS ........ clean, and nothing is heard
 *     10 Hz tone at -21 dBFS ........ clean here, clipped on other speakers
 *
 * The detector answers to broadband ENERGY rather than to anything in the speech
 * band, which is what makes the last rows possible: a tone below the speaker's
 * reproduction range carries far more energy than the noise floor that worked,
 * and costs the listener nothing. Anything quieter stops waking the amplifier;
 * anything in the audible band is heard before every announcement.
 *
 * ★★ 35 Hz, NOT 10 Hz. This was 10 Hz for a while, because no driver reproduces
 * that at any volume, and it woke a USB dongle's powered speaker and an HDMI
 * display. It did NOT wake USB-powered speakers on a Pi's headphone jack, at 500ms
 * or at 1500ms: the first word was often cut. The same level at 35 Hz was
 * whole there and still not heard. A large speaker may play it as a faint hum,
 * which costs less than a lost word.
 *
 * ⚠ IT IS A PROPERTY OF THE OUTPUT, NOT OF THE SOUND — hence `start_silence_ms`
 * on the config's audio_devices entry, and hence this being asked at the moment
 * the device is opened rather than by whoever chose the file. Every path that
 * opens an output must ask, or the lead-in protects speech and not chimes, which
 * is exactly the state this function was extracted to end.
 *
 * Returns a spec rather than a buffer because this file is loaded by the client
 * too, where there is no Buffer. The caller renders the samples.
 *
 * @returns {{frames: number, bytes: number, channels: number, bit_depth: number,
 *            sample_rate: number, hz: number, level: number, fade_frames: number}}
 */
export function leadInSpec({ sample_rate, channels = 1, bit_depth = 16, ms } = {}) {
    const rate = Number(sample_rate);
    const chan = Number(channels);
    const bits = Number(bit_depth);
    const pad  = Number(ms);

    const None_ = { frames: 0, bytes: 0, channels: 0, bit_depth: 0, sample_rate: 0,
                    hz: _LEAD_IN_HZ, level: _LEAD_IN_LEVEL, fade_frames: 0 };
    if (![rate, chan, bits, pad].every(Number.isFinite)
        || pad <= 0 || rate <= 0 || chan <= 0 || bits <= 0) {
        return None_;
    }

    // Rounded up to a whole FRAME: a partial frame would shift every sample that
    // follows it across the channels, which is the same one-byte skew that makes
    // gained speech come out as static.
    const frames = Math.ceil(rate * pad / 1000);
    return {
        frames,
        bytes:       frames * chan * Math.ceil(bits / 8),
        channels:    chan,
        bit_depth:   bits,
        sample_rate: rate,
        hz:          _LEAD_IN_HZ,
        level:       _LEAD_IN_LEVEL,
        // Never more than half the pad, or a short lead-in would be fading in
        // and out at once and never reach the level that does the waking.
        fade_frames: Math.min(Math.floor(frames / 2),
                              Math.ceil(rate * _LEAD_IN_FADE_MS / 1000)),
    };
}

/**
 * One frame of the lead-in, as a level in -1..1. Out of range answers 0, so a
 * caller that miscounts writes silence rather than noise.
 */
export function leadInSample(i, Spec_) {
    const { frames, fade_frames, hz, level, sample_rate } = Spec_ ?? {};
    if (!frames || !sample_rate || i < 0 || i >= frames) return 0;
    const fade = fade_frames > 0
        ? Math.min(1, (i + 1) / fade_frames, (frames - i) / fade_frames)
        : 1;
    return level * fade * Math.sin(2 * Math.PI * hz * i / sample_rate);
}

/**
 * May an arriving sound cut off the one already playing on this output?
 *
 * ⚠ ONLY AN EMERGENCY PREEMPTS, AND NEVER ANOTHER EMERGENCY. Two emergencies
 * are both worth hearing, so the second queues behind the first instead of
 * truncating it — a siren cut off mid-cycle by a second siren is heard as a
 * fault, not as two warnings. Everything below emergency waits its turn.
 *
 * A user-initiated Stop is not routed through here. Stop always wins; that is
 * the one thing a person must be able to count on while something is shrieking.
 */
export function preempts(incoming_level, current_level) {
    return Number(incoming_level) >= LEVEL.EMERGENCY
        && Number(current_level)  <  LEVEL.EMERGENCY;
}
