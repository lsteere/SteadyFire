// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// RUN REPORT
// ============================================================================
// What went wrong in a run: the sentences for the person who started it, and —
// when nobody did — the material for the one `run.failed` notice that
// Notification.closeRunReport sends.
//
// ★★ ONE LIST FOR BOTH READERS. Each problem is an ENTRY, not a sentence: the
// sentence the toast shows, plus what the notice needs to decide whether to
// speak and how loudly — the devices involved, whether a safety interlock
// refused, whether the cause is one that persists. The client reads `text`
// and nothing else.
//
// ★ WHOEVER CREATES A REPORT CLOSES IT. The report is shared down the whole
// chain (Run Routine steps, a mode's routines), so the creator is the only
// party that knows the run is over: executeRoutine when it was handed none, a
// timer, the schedule engine, the interlock with nobody to answer, and the app
// commands for a run somebody started by hand.
//
// Also home to the step-failure rules the routine engine and the timer share:
// what counts as a failed command, a group's settled results, and the offline
// skip that is expected rather than a failure.
// ============================================================================

import { log, cidName, scrubCids } from '../../../shared/Utils.js';
import { baseCid } from '../../../shared/cid.js';
import { SITUATIONS, LEVEL } from '../../../shared/Severity.js';
import { COMMAND_STATUS, isStepFailure, REQUEST_TIMEOUT_MS } from '../../../shared/Shared.js';

/**
 * An empty run report, shared by reference down the whole chain.
 *
 * ★ `watched` SAYS SOMEONE WILL READ IT. Only the callers that hand the report
 * back to a person (Run, a dry run, a mode switched from the app) set it; every
 * other run is reported by notice when it closes.
 *
 * ★ `stopped` SAYS SOMEONE ENDED THE CHAIN BY HAND (Routine.stopRoutine). The
 * report is the one object the whole chain shares, which is what makes it the
 * chain's stop flag: every routine in it, and a mode switch it is making, reads
 * it here.
 *
 * ★ `worked` HOLDS THE KEYS OF WHAT DID SUCCEED — the same keys problems carry.
 * It is what ends a lasting problem: the step that kept failing has now worked,
 * so failing again is news (Notification.closeRunReport).
 *
 * @param {{watched?: boolean}} [options]
 * @returns {{problems: object[], worked: Set<string>, watched: boolean, stopped: boolean}}
 */
export function newRunReport({ watched = false } = {}) {
    return { problems: [], worked: new Set(), watched, stopped: false };
}

/**
 * Add one problem to a report. Identical sentences are kept once — a 30-second
 * repeat of a blink with one bulb offline would otherwise say the same thing a
 * few hundred times.
 *
 * @param {object|null} report
 * @param {object} entry
 * @param {string}   entry.text        the sentence, naming devices, never cids
 * @param {string}   [entry.key]       where it happened ("routine_cid|step") —
 *                                     half of the repeat-suppression key
 * @param {boolean}  [entry.notify]    false: the toast shows it, no notice ever
 * @param {string[]} [entry.cids]      devices whose importance sets how loud
 * @param {boolean}  [entry.interlock] a safety interlock refused — never below Notify
 * @param {string}   [entry.cause]     set for a cause that PERSISTS (offline,
 *                                     deleted, refused): emailed and spoken at
 *                                     most once a day while it lasts
 * @param {object[]} [entry.confirm]   {cid, expected} — an unconfirmed state; the
 *                                     entry is dropped if it has arrived by close
 */
export function addProblem(report, entry) {
    const problems = report?.problems;
    if (!problems || problems.some(P_ => P_.text === entry.text)) return;
    problems.push({
        key: '', notify: true, cids: [], interlock: false, cause: null, confirm: null,
        ...entry,
    });
}

// Failures whose cause stays true until something changes: the device is still
// offline, the interlock's condition still holds.
const _STANDING = new Set(['NODE_OFFLINE', 'INTERLOCK']);

/**
 * What a failed step's error tells the notice: the devices involved, whether an
 * interlock refused, whether the cause persists, and what would confirm it late.
 *
 * A group's error carries its failed members (settleGroupResults), so a group
 * step is as loud as its loudest failed member and persists only if every one
 * of its failures does.
 *
 * @param {Error}  error
 * @param {string} [fallback_cid] - the step's target, for an error that names none
 * @returns {object} entry fields for addProblem
 */
export function failureFields(error, fallback_cid = null) {
    // The called routine's own entries already say why; this adds only who stopped.
    if (error?.code === 'CALLEE_STOPPED') return { notify: false };

    const Parts_ = error?.members
        ?? [{ cid: error?.cid ?? fallback_cid, code: error?.code, confirm: error?.confirm }];
    const standing = Parts_.length > 0 && Parts_.every(P_ => _STANDING.has(P_.code));
    return {
        cids:      Parts_.map(P_ => P_.cid).filter(Boolean),
        interlock: Parts_.some(P_ => P_.code === 'INTERLOCK'),
        cause:     standing ? Parts_.map(P_ => `${P_.code}:${P_.cid}`).sort().join(',') : null,
        confirm:   Parts_.every(P_ => P_.confirm) ? Parts_.map(P_ => P_.confirm) : null,
    };
}

/**
 * Turn a failing command outcome into a rejection.
 *
 * ⚠ THE CALLERS ONLY LEARN ABOUT FAILURES THAT THROW. The routine engine
 * classifies a step by whether it rejected, and settleGroupResults counts only
 * rejected members. Both are blind to a resolved object no matter what it says —
 * which is how a refused interlock came to read as a lock that latched.
 *
 * The message is the device's own reason ("Blocked by a safety interlock on
 * Front Door Contact"), because the report is where a person goes to ask why
 * the server did not do what they told it to.
 *
 * @param {{status?: string, message?: string}|null|undefined} result
 * @param {string} what        - human label for the step
 * @param {string} target_cid
 */
export function throwIfStepFailed(result, what, target_cid) {
    if (!isStepFailure(result?.status)) return;
    const error = new Error(
        `${what} on ${target_cid} did not run — ${result.message ?? result.status}`);
    error.code = result.status === COMMAND_STATUS.SUPPRESSED_INTERLOCK ? 'INTERLOCK' : result.status;
    error.cid  = target_cid;
    throw error;
}

/**
 * Whether a rejection is an EXPECTED offline skip rather than a real failure:
 * does this node being offline carry any severity at its importance?
 *
 * A missing Severity manager returns false (treat as a real failure): losing
 * the policy should make the system noisier, never quieter.
 *
 * @param {object}       app
 * @param {Error|object} error - a rejection, possibly tagged NODE_OFFLINE
 * @returns {boolean}
 */
export function isExpectedOfflineSkip(app, error) {
    if (error?.code !== 'NODE_OFFLINE') return false;
    const severity = app.Severity?.resolve([SITUATIONS.NODE_OFFLINE], error.importance);
    // ★ Below SERIOUS, not just at 0. 'Just show it' means "I know this drops
    // off and I don't want to hear about it" — failing a routine over it would
    // contradict the words on the setting.
    return severity != null && severity.level < LEVEL.SERIOUS;
}

/**
 * Send one step to every member of a group, in parallel, and settle as one —
 * the routine engine's command and write steps, and the timer's. Only the
 * per-member body and the wording differ between them.
 *
 * ⚠ IN PARALLEL, AND THAT IS THE POINT. A group of annunciators has to sound
 * TOGETHER; sending one after another staggers a siren across the house. The
 * step ends with the last member, the rule a single target follows.
 *
 * ⚠ THE TWO WORDINGS ARE NOT ONE STRING. `settled` builds the Error a failed
 * group throws, which reaches a person through the step's "If this fails";
 * `skipped` is a log line. Passed separately so tidying one cannot reword the
 * other.
 *
 * @param {object}   app
 * @param {string}   group_cid
 * @param {Function} perMember - cluster_cid → Promise, rejecting on failure
 * @param {object}   labels
 * @param {string}   labels.skipped  - log wording for an empty group
 * @param {string}   labels.settled  - error wording (settleGroupResults)
 * @param {Function} labels.onEmpty  - group → void, says so in the caller's report
 * @param {string}   [labels.source] - log source
 * @returns {Promise<false|undefined>} false when the group has no members
 */
export async function fanOutToGroup(app, group_cid, perMember, { skipped, settled, onEmpty, source = 'Routine' }) {
    const group = app.Group.getGroup(group_cid);
    if (!group) throw new Error(`Group not found: ${group_cid}`);

    if (group.members.length === 0) {
        log(app, 'WARN', source, `Group "${group.name}" has no members — skipping ${skipped}`);
        onEmpty(group);
        return false;
    }

    const results = await Promise.allSettled(group.members.map(perMember));
    await settleGroupResults(app, results, group, settled, source);
}

/**
 * Tally a group fan-out's settled results — the routine engine's command and
 * write paths, and the timer's (fanOutToGroup).
 *
 * Members offline at an importance that gives it no severity are expected
 * skips, not failures. Any other rejection fails the group, and the error NAMES
 * each failed member and its reason: "1/2 member(s) failed" says neither which
 * lock nor why. It carries the members for failureFields.
 *
 * @param {object} app
 * @param {Array}  results  Promise.allSettled results, parallel to group.members
 * @param {object} group
 * @param {string} what     operation description for log/error messages
 * @param {string} [source] log source
 */
export async function settleGroupResults(app, results, group, what, source = 'Routine') {
    const Failed_ = [];
    let benignSkips = 0;

    for (let i = 0; i < results.length; i++) {
        if (results[i].status !== 'rejected') continue;
        const reason = results[i].reason;
        const cid    = group.members[i];

        if (isExpectedOfflineSkip(app, reason)) {
            benignSkips++;
            log(app, 'WARN', source,
                `${what} skipped on group member ${cid} — offline (no severity at its importance, expected)`);
            continue;
        }

        log(app, 'WARN', source, `${what} failed on group member ${cid}: ${reason?.message ?? reason}`);
        Failed_.push({ cid, code: reason?.code, confirm: reason?.confirm,
                       message: reason?.message ?? String(reason) });
    }

    if (Failed_.length > 0) {
        const Said_ = [];
        for (const F_ of Failed_) {
            const name = await cidName(app, baseCid(F_.cid));
            const why  = await scrubCids(app, F_.message);
            // Most reasons already name the member; say it once.
            Said_.push(why.includes(name) ? why : `${name}: ${why}`);
        }
        // Only unconfirmed members? Then nothing is known to have failed.
        const unconfirmed = Failed_.every(F_ => F_.code === 'UNCONFIRMED');
        const error = new Error(
            `${what} ${unconfirmed ? 'could not be confirmed' : 'failed'} on ` +
            `${Failed_.length}/${group.members.length} member(s) of group "${group.name}" — ${Said_.join('; ')}`);
        if (Failed_.every(F_ => F_.code === 'NODE_OFFLINE')) error.code = 'NODE_OFFLINE';
        if (unconfirmed) error.code = 'UNCONFIRMED';
        error.members = Failed_;
        throw error;
    }

    const reached = group.members.length - benignSkips;
    const skipped = benignSkips > 0 ? ` (${benignSkips} benign-offline skipped)` : '';
    log(app, 'INFO', source,
        `${what} sent to ${reached}/${group.members.length} member(s) of group "${group.name}"${skipped}`);
}

/**
 * Did the answer to a hand-started run fail to reach the person who started it?
 *
 * "Watched" means someone was there when they pressed Run — not that they are
 * there when it finishes. A routine with a ten-minute delay outlives the app's
 * wait for its reply, or the phone that asked. Either way nobody reads the
 * toast, so the run is reported like any other nobody watched.
 *
 * @param {{isOpen?: () => boolean}|undefined} connection - from Commands.handle;
 *        absent for a caller with no socket (the REST twin), which is waiting
 * @param {number} started_at - Date.now() when the run began
 * @returns {boolean}
 */
export function replyLost(connection, started_at) {
    return connection?.isOpen?.() === false || Date.now() - started_at > REQUEST_TIMEOUT_MS;
}
