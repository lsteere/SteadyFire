// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// EVENT HANDLER
// ============================================================================
// Central handler for all incoming events — protocol-agnostic.
// Receives already-translated events from protocol adapters
//
// Event sources:
//   - Protocol adapters: device attribute changes, node add/remove/update
//   - Future: Scheduled events, sunrise/sunset events
//
// IMPORTANT: All state changes flow through DeviceService.processAttributeChange().
// This class does NOT update endpoint state or broadcast to clients directly.
// It routes protocol events to the device service and evaluates watches.
//
// State change flows:
//
//   UI/API command:
//     Command → DeviceService.setEndpointState()
//       → sends protocol command → updates state → broadcasts
//       → Event.evaluateWatches()
//
//   Protocol event (e.g. Matter attribute_updated):
//     Matter → Event.onEndpointAttributeChange()
//       → DeviceService.processAttributeChange()
//         → updates state → broadcasts
//         → Event.evaluateWatches()
//
//   Routine action:
//     Routine → DeviceService.processClusterCommand()
//       → sends protocol command → updates state → broadcasts
//       (no watch evaluation — prevents cascade)
//
//   Node structural changes (add/update/remove):
//     Matter → Event.onNodeChange()
//       node_added/updated → SyncService.syncNodeById()
//       node_removed       → SyncService.removeNode()
//
// This class does NOT know about Matter endpoints, clusters, or attribute
// paths. Protocol adapters translate their wire formats before calling here.
// Normalized events arrive as plain objects — this class routes them without
// inspecting their contents.
// ============================================================================

import { EVENTS, ORIGIN, LOG_EVENT } from '../../../shared/Shared.js';
import { log, buildCid, cidName } from '../../../shared/Utils.js';
import { buildId, parseId, ENTITY } from '../../../shared/cid.js';
import { cidExists, danglingIfDeleted } from '../storage/CidReferences.js';

// How long an origin stamp waits for the echo it expects before expiring. A
// command's success is the adapter ack (see DeviceService.processClusterCommand),
// NOT this — the stamp only labels the eventual state-change echo with the actor
// that caused it (for the event log + user-override), and suppresses our own
// echo from being misread as a physical user action. If the echo never comes
// (device dropped it, coalesced it, rate-limited it) the stamp simply expires;
// nothing fails. Generous because some adapters report state seconds later.
const ORIGIN_STAMP_TTL_MS = 15000;

// How long after a command an UNDECLARED change on the same endpoint is still
// read as that command's doing. A command declares the attribute it sets, but a
// device moves more than that: on a dimmable light bound to LevelControl, Off
// ramps CurrentLevel down and back as part of going off, and On/Toggle do the
// same. Nothing stamps that ramp, so it fell through to the user_interactive
// fallback below and every mode-driven Off logged a phantom "someone moved the
// dimmer" a second later. Far shorter than the stamp TTL: a stamp waits for an
// echo that may be seconds out, while collateral movement begins immediately
// (measured at ~26ms) — and every extra second here is a second in which a real
// physical touch would be miscredited to us.
const COLLATERAL_ORIGIN_WINDOW_MS = 3000;

// How long after a device restarts its first reading of each measurement is
// still read as a placeholder and dropped (see onNodeRebooted). Long enough to
// cover the report the device sends on rejoining; short enough that a sensor
// silent for hours does not lose a real reading when it finally speaks.
// config.reboot_settle_seconds overrides it.
const REBOOT_SETTLE_SECONDS_DEFAULT = 60;

export class Event {
    constructor(app) {
        this.app = app;
        // Origin stamps — the attribution half of the command lifecycle (the other
        // half, success, is the adapter ack in DeviceService). When we send a
        // command we stamp the attribute(s) it will change with the actor that
        // caused it; the eventual state-change echo reads the stamp to label itself
        // and to tell the user-override layer "this wasn't the user", then clears
        // it. Value-agnostic (no value to match — survives protocol rounding),
        // overwrite-on-restamp (a newer command wins, so coalesced slider sends
        // don't pile up), and self-expiring (a never-arriving echo just lets the
        // stamp lapse — nothing fails). It never gates command success.
        // Key:   `${cluster_cid}.${attribute_id}`
        // Value: { origin: string, source: string, command_event_id: string|null,
        //         loop_event_id: string|null, timer: Timeout }
        this._originStamps = new Map();
        // Per-attribute FIFO chains. Attribute reports arrive fire-and-forget from
        // the adapter, so two rapid changes to the same attribute (e.g. a hold
        // condition going true then false) would otherwise process concurrently
        // and reorder — a falling edge could read a stale old_value or cancel a
        // hold countdown the rising edge hasn't started yet. Keyed by attribute_cid
        // so same-attribute events serialize while different attributes stay
        // concurrent. Entries are dropped once their tail settles.
        // Value: Promise (the tail of that attribute's chain)
        this._attributeQueues = new Map();
        // State-verification waiters — the opt-in "Layer 3". When a verified
        // service sends a command, DeviceService registers a waiter here for the
        // attribute+value it expects; the state-change echo that commits a matching
        // value resolves it (the command is confirmed), otherwise the timeout
        // resolves it false (unconfirmed). Sits alongside origin stamps because
        // it's the same echo, read in the same _processEndpointAttributeChange.
        // Key:   `${cluster_cid}.${attribute_id}`
        // Value: { expected_value: string, resolve: fn, timer: Timeout }
        this._verifyWaiters = new Map();
        // Command marks — the companion to the origin stamps above. A stamp claims
        // ONE attribute, the one the command declared; a mark records that we
        // commanded the CLUSTER at all, so an undeclared change the same command
        // physically caused (a fade ramp on a sibling cluster, a colour command's
        // ColorMode flip) can be credited to it instead of being guessed at.
        // Unlike a stamp it is never claimed — one command can cause several
        // collateral changes — it only expires, and fast (COLLATERAL_ORIGIN_WINDOW_MS).
        // Key:   cluster_cid
        // Value: { origin: string, command_event_id: string|null, loop_event_id: string|null,
        //          undeclared: boolean, at: number, timer: Timeout }
        this._commandMarks = new Map();
        // Devices that just restarted, and which of their measurements have
        // since been heard. See onNodeRebooted.
        // Key:   node_cid
        // Value: { at: number, heard: Set<target_cid> }
        this._rebootedNodes = new Map();
    }

    // ========================================================================
    // ORIGIN STAMPS
    // ========================================================================

    /**
     * Stamp the attribute a command is about to change with the actor that caused
     * it, so the eventual echo is attributed to that actor instead of being misread
     * as a physical user action. Overwrites any existing stamp on the same
     * attribute (a newer command supersedes an older one) and (re)arms the TTL.
     *
     * @param {string} cluster_cid     - Composite cluster ID
     * @param {number} attribute_id    - Attribute ID
     * @param {string} origin          - initiated_by actor (ui/timer/watch/routine/mode/curve…)
     * @param {string} source          - command mechanism ('routine' | 'client' | …)
     * @param {object} [Stamp_]
     * @param {string} [Stamp_.command_event_id] - the command log row (audit chain)
     * @param {string} [Stamp_.loop_event_id]    - the Repeat the command was sent
     *   from, whose settled row the echo is folded into (see EventLog)
     * @param {number} [Stamp_.transition_ms]    - how long the command's fade runs
     */
    stampOrigin(cluster_cid, attribute_id, origin, source, Stamp_ = {}) {
        const commandEventId = Stamp_.command_event_id ?? null;
        const loopEventId    = Stamp_.loop_event_id ?? null;
        const key      = `${cluster_cid}.${attribute_id}`;
        const existing = this._originStamps.get(key);
        if (existing) clearTimeout(existing.timer);

        const timer = setTimeout(() => this._originStamps.delete(key), ORIGIN_STAMP_TTL_MS);
        if (timer.unref) timer.unref();   // a pending stamp must not keep the process alive

        this._originStamps.set(key, { origin, source, command_event_id: commandEventId,
                                      loop_event_id: loopEventId, timer });
        this._markCommand(cluster_cid, origin, Stamp_, false);
    }

    /**
     * Mark a command that declares NO result on the cluster it was sent to —
     * every Color Control command, a Move or a Step. With no stamp to claim its
     * echo, that echo fell through to 'device': unchained, and never folded into
     * the Repeat it came from, so a colour loop logged every pass.
     *
     * @param {string} cluster_cid - the cluster the command went on the wire to
     * @param {string} origin
     * @param {object} [Stamp_]    - see stampOrigin
     */
    markUndeclaredCommand(cluster_cid, origin, Stamp_ = {}) {
        this._markCommand(cluster_cid, origin, Stamp_, true);
    }

    /**
     * Record that we just commanded this cluster, so a change the command caused
     * but never declared can still be credited to it. Re-arms on every command;
     * the newest command owns the window.
     */
    _markCommand(cluster_cid, origin, Stamp_, undeclared) {
        const existing = this._commandMarks.get(cluster_cid);
        if (existing) clearTimeout(existing.timer);

        // ★ A FADE IS OURS FOR AS LONG AS IT RUNS. The stamp is claimed by the
        // first report, so the rest of a ramp is credited by this mark alone —
        // and a flat window shorter than the fade let its tail fall through to
        // the user_interactive guess: a routine's 5-second fade logged as a
        // person at the dimmer, and reached watches as if it were one. The
        // command says how long it runs; the window is that plus the usual
        // margin.
        const fade_ms = Number(Stamp_.transition_ms) > 0 ? Number(Stamp_.transition_ms) : 0;
        const timer = setTimeout(() => this._commandMarks.delete(cluster_cid), fade_ms + COLLATERAL_ORIGIN_WINDOW_MS);
        if (timer.unref) timer.unref();   // a pending mark must not keep the process alive

        this._commandMarks.set(cluster_cid, { origin, command_event_id: Stamp_.command_event_id ?? null,
                                              loop_event_id: Stamp_.loop_event_id ?? null,
                                              undeclared, at: Date.now(), timer });
    }

    /**
     * Find the live command mark that explains an unstamped change, by two rules:
     *
     * 1. SAME CLUSTER, UNDECLARED COMMAND — any attribute. A command that named
     *    no result on its own cluster left nothing to claim its echo, so a change
     *    there inside the window is its doing. Only undeclared: after a command
     *    that DID declare (Toggle), its stamp has already claimed the echo, and a
     *    second flip is a person.
     * 2. SAME ENDPOINT, TRANSITIONING ATTRIBUTE — one flagged
     *    coalesce_transitions, the schema's word for "this value ramps through
     *    intermediate readings". That is the class of change any command causes
     *    as collateral (Off ramping CurrentLevel), and it excludes the discrete
     *    ones (OnOff above all) where an unstamped change really is a person and
     *    MUST stay attributed to them: physical is what arms the user override,
     *    and a mislabeled OnOff would let a routine countermand a hand on the
     *    switch. So a ramp inside the window is ours; a flip never is.
     *
     * @returns {{origin, command_event_id, loop_event_id}|null}
     */
    _collateralOrigin(cluster_cid, attrDef) {
        const own = this._commandMarks.get(cluster_cid);
        if (own?.undeclared) return own;
        if (attrDef?.coalesce_transitions !== 1) return null;

        // The newest command anywhere on the endpoint owns the ramp.
        const { endpoint_cid } = parseId(cluster_cid);
        let newest = null;
        for (const [markCid, mark] of this._commandMarks) {
            if (parseId(markCid).endpoint_cid !== endpoint_cid) continue;
            if (!newest || mark.at > newest.at) newest = mark;
        }
        return newest;
    }

    /** Drop a cluster's command mark — the send failed, so nothing it would explain happened. */
    clearCommandMark(cluster_cid) {
        const mark = this._commandMarks.get(cluster_cid);
        if (mark) {
            clearTimeout(mark.timer);
            this._commandMarks.delete(cluster_cid);
        }
    }

    /**
     * Stamp every attribute a command drives in one call. Each effect carries its
     * own origin, so a single command can attribute its outcomes to different
     * actors — e.g. a curve-driven On→MoveToLevelWithOnOff records the brightness
     * change as 'curve' while the on/off change stays the routine/watch.
     *
     * @param {Array<{cluster_cid, attribute_id, initiated_by}>} effects
     * @param {string} source
     * @param {object} [Stamp_] - see stampOrigin
     */
    stampEffects(effects, source, Stamp_ = {}) {
        for (const e of effects) {
            this.stampOrigin(e.cluster_cid, e.attribute_id, e.initiated_by, source, Stamp_);
        }
    }

    /**
     * Drop the stamp on an attribute. Used when a send fails before the echo could
     * arrive, so a stale stamp can't mislabel an unrelated later report.
     */
    clearStamp(cluster_cid, attribute_id) {
        const key   = `${cluster_cid}.${attribute_id}`;
        const stamp = this._originStamps.get(key);
        if (stamp) {
            clearTimeout(stamp.timer);
            this._originStamps.delete(key);
        }
    }

    /** Drop the stamps for a whole effect set (e.g. the send failed). */
    clearStampEffects(effects) {
        for (const e of effects) {
            this.clearStamp(e.cluster_cid, e.attribute_id);
            this.clearCommandMark(e.cluster_cid);
        }
    }

    // ========================================================================
    // STATE VERIFICATION WAITERS (opt-in "Layer 3")
    // ========================================================================

    /**
     * Wait for the state-change echo confirming a verified command reached its
     * commanded value — and STAYED there. Registered by
     * DeviceService.processClusterCommand BEFORE the send. Value-matched (unlike
     * the value-agnostic origin stamp), because verification's whole job is to
     * prove the specific commanded value landed.
     *
     * ★ REACHING THE VALUE IS NOT PROOF. An ULTRALOQ Bolt reports Locked 16ms
     * after LockDoor — before the bolt can have moved — and, when the bolt jams,
     * reverses to Unlocked ~3.4s later without sending any jam event. Settling on
     * the first match called that jam verified. So a match only starts the HOLD:
     * the value must stay put for `holdMs`, and moving off it inside the hold is
     * a failure. A holdMs of 0 settles on the first match.
     *
     * A second waiter on the same attribute supersedes the first, so a rapid
     * re-command can't leave the older promise dangling to its timeout.
     *
     * @param {string} cluster_cid
     * @param {number} attribute_id
     * @param {string} expected_value  - the strict expected value (String domain)
     * @param {number} timeoutMs       - how long the value has to first arrive
     * @param {number} holdMs          - how long it must then stay
     * @returns {Promise<{result: 'verified'|'timeout'|'reverted'|'cancelled', value?: string}>}
     *          `value` is what a reverted attribute moved to
     */
    awaitStateVerification(cluster_cid, attribute_id, expected_value, timeoutMs, holdMs = 0) {
        const key = `${cluster_cid}.${attribute_id}`;
        this.clearVerifyWaiter(cluster_cid, attribute_id);  // supersede any prior waiter

        return new Promise((resolve) => {
            // settle owns all teardown (timer + map entry), so every path that
            // ends this waiter — hold served, timeout, reversal, supersede, send
            // failure — goes through the same cleanup and resolves exactly once.
            const settle = (outcome) => {
                clearTimeout(waiter.timer);
                if (this._verifyWaiters.get(key) === waiter) this._verifyWaiters.delete(key);
                resolve(outcome);
            };
            const arm = (ms, outcome) => {
                clearTimeout(waiter.timer);
                waiter.timer = setTimeout(() => settle(outcome), ms);
                if (waiter.timer.unref) waiter.timer.unref();   // must not keep the process alive
            };
            const waiter = { expected_value: String(expected_value), matched: false, holdMs, timeoutMs, settle, arm, timer: null };
            this._verifyWaiters.set(key, waiter);
            arm(timeoutMs, { result: 'timeout' });
        });
    }

    /**
     * Start a waiter's timeout again from NOW. Called once the send that armed it
     * has been accepted, because the time a device gets to report should begin
     * when the command reached it, not before the first attempt: an adapter that
     * retries a refused or unopened request (YoLink: up to ~20s on a rate limit)
     * otherwise spends the device's whole window on its own retries, and the
     * command ends "could not confirm" although it landed.
     *
     * The timer is still ARMED before the send — a send that hangs must still
     * time out. A waiter whose value has already arrived is left alone: its
     * clock is the hold now, and restarting would turn the hold into a timeout.
     */
    restartVerifyClock(cluster_cid, attribute_id) {
        const waiter = this._verifyWaiters.get(`${cluster_cid}.${attribute_id}`);
        if (waiter && !waiter.matched) waiter.arm(waiter.timeoutMs, { result: 'timeout' });
    }

    /**
     * End a verification waiter as unconfirmed. Called when a newer waiter
     * supersedes it or the send that armed it failed.
     */
    clearVerifyWaiter(cluster_cid, attribute_id) {
        this._verifyWaiters.get(`${cluster_cid}.${attribute_id}`)?.settle({ result: 'cancelled' });
    }

    /**
     * Advance a pending verification waiter on a just-committed value. Called
     * from _processEndpointAttributeChange after the new value is committed to
     * state, so the check reads the value the device actually reported.
     *
     * Before the match, other values are ignored — a device may pass through
     * a state on its way. After it, any other value ends the hold as a failure.
     */
    _resolveVerification(cluster_cid, attribute_id, new_value) {
        const waiter = this._verifyWaiters.get(`${cluster_cid}.${attribute_id}`);
        if (!waiter) return;
        const matches = String(new_value) === waiter.expected_value;
        if (!waiter.matched) {
            if (!matches) return;
            waiter.matched = true;
            if (waiter.holdMs > 0) waiter.arm(waiter.holdMs, { result: 'verified' });
            else waiter.settle({ result: 'verified' });
        } else if (!matches) {
            waiter.settle({ result: 'reverted', value: String(new_value) });
        }
    }

    // ========================================================================
    // CLUSTER EVENTS
    // ========================================================================
    // A cluster event is something the device DID — it unlocked, it jammed, it
    // refused a credential — as opposed to an attribute, which is a value it now
    // HOLDS. Some have no attribute counterpart at all, so this is the only path
    // by which they can be known.

    /**
     * Handle one cluster event from an adapter.
     *
     * ★ THE ADAPTER HAS ALREADY NAMED IT. Everything protocol-shaped — matching
     * the payload to the catalog, turning enum numbers into names — happened at
     * the wire boundary, so nothing here knows what a Matter cluster is.
     *
     * ★ log_changes GATES THE AUDIT ROW. Every cluster event is evaluated for
     * watches; only an opted-in one is also written to the audit log.
     *
     * @param {object} Normalized  From the adapter: cluster_cid, cluster_event_id,
     *   event_name, fields[], sequence.
     */
    async onClusterEvent(Normalized) {
        const { cluster_cid, cluster_event_id, event_name, fields, sequence } = Normalized;
        if (!cluster_cid || cluster_event_id == null) {
            log(this.app, 'WARN', 'Event.onClusterEvent', 'Cluster event with no address', Normalized);
            return;
        }

        const { protocol, cluster_id } = parseId(cluster_cid);
        const eventDef = this.app.Dictionaries.CLUSTER_EVENT_DICT?.[protocol]?.[cluster_id]?.[cluster_event_id];

        // ★ THE AUDIT ROW IS WRITTEN FIRST, BUT AUDITING DOES NOT GATE FIRING.
        // log_changes answers "does this belong in the audit log" and nothing
        // else; an event can be worth acting on without being worth keeping, and
        // the reverse. Writing the row first only buys the watch row a parent to
        // hang off, so the timeline reads unlock → watch → routine.
        let cluster_event_log_id = null;
        if (eventDef?.log_changes === 1) {
            cluster_event_log_id = buildCid(ENTITY.EVENT);
            // new_value carries the event NAME so a timeline row reads as the thing
            // that happened. old_value stays null: an event has no "before" — that is
            // the whole difference between it and an attribute change.
            this.app.EventLog.record({
                event_id:        cluster_event_log_id,
                parent_event_id: null,
                event_type:      LOG_EVENT.CLUSTER_EVENT,
                source:          'device',
                initiated_by:    ORIGIN.DEVICE,
                target_cid:      cluster_cid,
                old_value:       null,
                new_value:       event_name ?? String(cluster_event_id),
                metadata:        { cluster_event_id, fields, sequence },
            });
        } else {
            // A raw value may be a struct or a list, which would print as
            // '[object Object]'.
            const summary = (fields ?? [])
                .map(f => `${f.name}=${f.display ?? (typeof f.value === 'object' && f.value !== null ? JSON.stringify(f.value) : f.value)}`)
                .join(' ');
            log(this.app, 'DEBUG', 'Event.onClusterEvent',
                `${event_name ?? `event ${cluster_event_id}`} on ${cluster_cid}${summary ? ': ' + summary : ''}`);
        }

        await this.app.Watch.evaluateClusterEvent(
            cluster_cid, cluster_event_id, fields, event_name ?? String(cluster_event_id), cluster_event_log_id);
    }

    // ========================================================================
    // DEVICE RESTARTS
    // ========================================================================

    /**
     * A device restarted. Its first reading of each measurement inside the
     * settle window is dropped before it reaches state, Ranges, watches or
     * telemetry.
     *
     * ★ Dropped by WHEN it arrives, never by its value: a sensor rebooting
     * reported 0 °C at one second of uptime, but 0 °C is also a real reading
     * outdoors or in a freezer. Measurements only (is_telemetry) — a door that
     * opened while its sensor restarted really did open.
     *
     * @param {string} node_cid
     */
    onNodeRebooted(node_cid) {
        // Set synchronously: the readings it guards arrive right behind it.
        this._rebootedNodes.set(node_cid, { at: Date.now(), heard: new Set() });
        cidName(this.app, node_cid)
            .then(name => log(this.app, 'INFO', 'Event.onNodeRebooted',
                `${name} restarted — holding back its first readings`))
            .catch(() => {});
    }

    /**
     * Is this the first reading of target_cid since its device restarted?
     * Answering yes spends it: the next reading passes.
     */
    _isFirstReadingAfterReboot(node_cid, target_cid) {
        if (!this.isSettlingAfterReboot(node_cid)) return false;
        const { heard } = this._rebootedNodes.get(node_cid);
        if (heard.has(target_cid)) return false;
        heard.add(target_cid);
        return true;
    }

    /** Did this device restart so recently that its values may be placeholders? */
    isSettlingAfterReboot(node_cid) {
        const Reboot = this._rebootedNodes.get(node_cid);
        if (!Reboot) return false;

        const secs   = Number(this.app.config?.reboot_settle_seconds);
        const settle = Number.isFinite(secs) && secs >= 0 ? secs : REBOOT_SETTLE_SECONDS_DEFAULT;
        if (Date.now() - Reboot.at <= settle * 1000) return true;
        this._rebootedNodes.delete(node_cid);
        return false;
    }

    // ========================================================================
    // DEVICE ATTRIBUTE CHANGES
    // ========================================================================

    /**
     * Public entry point for an attribute report. Serializes processing per
     * attribute so reports for the same attribute run in arrival order, while
     * different attributes process concurrently. Delegates the actual work to
     * _processEndpointAttributeChange.
     *
     * @param {string} event_cid - Composite ID of the attribute that changed
     */
    onEndpointAttributeChange(event_cid) {
        const { attribute_cid } = parseId(event_cid);
        // No usable key (shouldn't happen) — process without serialization.
        if (!attribute_cid) return this._processEndpointAttributeChange(event_cid);

        // Chain after the prior event for this attribute. The predecessor's
        // outcome is swallowed (then(fn, fn)) so one failure can't stall the
        // chain. The chain only orders execution — each event still resolves to
        // its own result/rejection for the caller's .catch.
        const prev = this._attributeQueues.get(attribute_cid) ?? Promise.resolve();
        const next = prev.then(
            () => this._processEndpointAttributeChange(event_cid),
            () => this._processEndpointAttributeChange(event_cid),
        );
        this._attributeQueues.set(attribute_cid, next);

        // Drop the map entry once this settles, unless a newer event already
        // replaced the tail. Handlers never throw, so this branch can't leak an
        // unhandled rejection.
        const cleanup = () => {
            if (this._attributeQueues.get(attribute_cid) === next) {
                this._attributeQueues.delete(attribute_cid);
            }
        };
        next.then(cleanup, cleanup);

        return next;
    }

    /**
     * Process a single attribute change: update state, broadcast, evaluate
     * watches and timers. Runs under the per-attribute FIFO from
     * onEndpointAttributeChange, so for a given attribute the previous report has
     * fully settled (state committed) before the next one starts here.
     *
     * @param {string} event_cid - Composite event ID from adapter
     */
    async _processEndpointAttributeChange(event_cid) {
        if (!this.app.DeviceService) {
            log(this.app, 'WARN', 'Event.onEndpointAttributeChange', 'DeviceService not available, cannot process attribute change');
            return;
        }

        const { protocol, cluster_id, attribute_id, node_cid, cluster_cid, attribute_cid, raw_value } = parseId(event_cid);

        // Look up attribute definition first — needed for source and log_changes checks.
        const attrDef = this.app.Dictionaries.ATTRIBUTE_DICT?.[protocol]?.[cluster_id]?.[attribute_id];

        // A device's first measurement after it restarts may be a placeholder
        // (see onNodeRebooted) — gone before anything reads it.
        if (this.app.TelemetryLog.isTelemetry(attrDef)
         && this._isFirstReadingAfterReboot(node_cid, `${cluster_cid}.${attribute_id}`)) {
            log(this.app, 'INFO', 'Event.onEndpointAttributeChange',
                `Dropped first reading after restart: ${cluster_cid}.${attribute_id} raw=${raw_value}`);
            return;
        }

        // Four-way source detection, most specific claim first:
        //   'system' — echo of a command we sent (a stamp claims this report)
        //   'system' — collateral of a command we sent (its command mark explains it)
        //   'user'   — physical user interaction with the device (user_interactive = 1)
        //   'device' — autonomous device change (nothing above claimed it)
        // The stamp is value-agnostic, so it works even when the echoed value can't
        // be predicted (protocol rounding) — the thing strict confirmations couldn't.
        //
        // The collateral rung exists because 'user' is a GUESS, not a claim: it is
        // reached by elimination, so every change we cause but do not declare lands
        // there and is reported as a person. A ramp on an endpoint we commanded a
        // moment ago, or any change on a cluster we sent an undeclared command to,
        // has a better explanation than a person, and this rung gives it one before
        // the guess is made.
        const key   = `${cluster_cid}.${attribute_id}`;
        const stamp = this._originStamps.get(key);
        const mark  = stamp ? null : this._collateralOrigin(cluster_cid, attrDef);

        let source, initiated_by;
        if (stamp) {
            source       = 'system';
            initiated_by = stamp.origin ?? ORIGIN.ROUTINE;
        } else if (mark) {
            source       = 'system';
            initiated_by = mark.origin ?? ORIGIN.ROUTINE;
        } else if (attrDef?.user_interactive) {
            source       = 'user';
            initiated_by = ORIGIN.PHYSICAL;
        } else {
            source       = 'device';
            initiated_by = ORIGIN.DEVICE;
        }

        // The stamp is claimed by the first echo that matches it, then cleared so a
        // later unrelated report on the same attribute isn't mislabeled. Its audit
        // link (the command's event_id) and command source are read off first.
        //
        // A collateral change inherits the audit link — it chains to the command
        // that caused it — but NOT stamp_source. Cascade suppression below turns on
        // stamp_source, and only an attribute a command DECLARED is known to have
        // settled where the command asked; a ramp is inference. Letting inference
        // silence watches would quietly stop a level watch from ever firing, so
        // collateral is relabeled and nothing more.
        const command_event_id = stamp?.command_event_id ?? mark?.command_event_id ?? null;
        // A change a Repeat's command caused — its own attribute or a ramp it
        // set off — is logged once, as the loop's settled row (EventLog).
        const loop_event_id    = stamp?.loop_event_id ?? mark?.loop_event_id ?? null;
        const stamp_source     = stamp?.source ?? null;
        if (stamp) this.clearStamp(cluster_cid, attribute_id);

        const user_initiated    = source === 'user' ? 1 : 0;
        const user_initiated_at = user_initiated ? new Date().toISOString() : null;

        // Resolve raw wire value to typed value + display string.
        const resolved_values = await this.app.ValueResolver.resolve(event_cid);
        if (!resolved_values) return;

        const { new_value } = resolved_values;

        // Capture old_value before processAttributeChange overwrites state.
        const old_value = this.app.DeviceService.getCluster(cluster_cid)?.getAttribute(attribute_id) ?? null;

        await this.app.DeviceService.processAttributeChange(attribute_cid, resolved_values);

        // Confirm a verified command now that its commanded value is committed to
        // state (opt-in "Layer 3"). No-op unless a waiter is pending for this
        // attribute and the value matches what it expects.
        this._resolveVerification(cluster_cid, attribute_id, new_value);

        // User override: if the user just set an on/off service by hand (physical
        // or in-app), arm/release the override NOW — before watch evaluation
        // below — so a routine this very change would fire can't beat it. When an
        // routine sets the state, record it as the reference toggle mode
        // countermands against.
        if (initiated_by === ORIGIN.PHYSICAL || initiated_by === ORIGIN.UI) {
            await this.app.UserOverride.handleUserOnOffChange(cluster_cid, new_value, initiated_by);
            // A physical/in-app ON also brings the light up at its configured
            // brightness-by-time-of-day (the server couldn't pre-set it; follow up).
            await this.app.DeviceService.applyConfiguredLevelOnPhysicalOn(cluster_cid, new_value, initiated_by);
        } else if (initiated_by === ORIGIN.WATCH || initiated_by === ORIGIN.SCHEDULE_DO
                || initiated_by === ORIGIN.ROUTINE || initiated_by === ORIGIN.MODE) {
            this.app.UserOverride.recordAutoOnOffState(cluster_cid, new_value);
        }

        const target_cid  = `${cluster_cid}.${attribute_id}`;
        const log_changes = attrDef?.log_changes === 1;
        const coalesce    = attrDef?.coalesce_transitions === 1;

        // Continuous numeric readings (illuminance, temperature, level, …) are
        // time-series telemetry, not discrete audit events: route them to the
        // telemetry store instead of event_log, keeping the audit log sparse.
        // Telemetry capture is governed solely by is_telemetry — it is fully
        // independent of log_changes, which governs only the event_log audit trail.
        const isTelemetry = this.app.TelemetryLog.isTelemetry(attrDef);
        if (isTelemetry) {
            // A measurement may be NULL — "no reading right now", which a
            // sensor says while it warms up after a reboot. Number(null) is 0,
            // and a 0 °C / 0% / 0 ppm stored there drew a spike to the floor in
            // every chart at every reboot. No reading is no point.
            const numeric = new_value == null || new_value === '' ? NaN : Number(new_value);
            if (Number.isFinite(numeric)) {
                this.app.TelemetryLog.record({ target_cid, value: numeric });
            }
        }

        // A calculated reading this attribute feeds (dew point from this
        // temperature, …). Here, above the echo and out-of-service gates below,
        // because those decide what a change may FIRE — a calculated reading is a
        // reading, and it stays honest the way the card does.
        this.app.Calc?.onInput(target_cid);
        // …and the band this reading is in, before any watch below reads it.
        this.app.Range?.onValue(target_cid);
        // A When that waits on how long a state lasts ("is Open · for at least
        // 10 minutes") starts or stops counting here, above the echo gate like
        // the Range: a lock a routine unlocked has been unlocked all the same.
        try {
            await this.app.Watch?.onTimedValue(target_cid);
        } catch (err) {
            log(this.app, 'ERROR', 'Event.onEndpointAttributeChange', `Timed watch evaluation failed`, err);
        }

        // event_id anchors the audit chain — watch/routine rows link back via
        // parent_event_id. Always mint it and build the entry so the anchor is
        // available if this change trips a watch below; the id is free until
        // the entry is actually persisted.
        const attribute_event_id = buildCid(ENTITY.EVENT);
        const eventEntry = {
            event_id:        attribute_event_id,
            parent_event_id: command_event_id,
            event_type:      LOG_EVENT.ATTRIBUTE_CHANGE,
            source,
            target_cid,
            old_value:       old_value !== null ? String(old_value) : null,
            new_value:       String(new_value),
            initiated_by,
            metadata:        user_initiated_at ? { user_initiated_at } : null,
            loop_event_id,
        };

        // A discrete audited change is logged now. Telemetry stays out of
        // event_log (it lives in the telemetry store), and an unaudited change
        // (log_changes=0) is not written here. Either may still be anchored
        // lazily below if it trips a watch — a server action must be auditable.
        //
        // Transition-coalescing attributes (dimmer ramps) collapse a burst to a
        // single settled row: recordAudit returns false while a change is HELD
        // in a burst and is not yet a durable audit anchor.
        // ★ A LIST OR STRUCT IS NEVER A LOG ROW, whatever log_changes says (it
        // defaults on). event_log holds text, and a Thread neighbour table read
        // "[object Object],[object Object]" — a change on every radio wobble
        // that nobody could read. A watch cannot be written on one either.
        const isComplex  = attrDef?.value_category === 'complex';
        const auditedNow = log_changes && !isTelemetry && !isComplex;
        let auditAnchored = false;
        if (auditedNow) {
            auditAnchored = this.app.EventLog.recordAudit(eventEntry, coalesce);
        }

        // Echo of our own routine-initiated write: skip watch evaluation to
        // prevent cascade loops (a routine's effect re-firing a watch). Identified
        // by the origin stamp's command source, claimed above.
        if (stamp_source === 'routine') return;

        // Out of service, inbound gate. Something out of service fires nothing.
        //
        // isMuted answers for BOTH levels — this service, or the whole device
        // (migration 2009) — because a watch cannot be fired by a service the
        // user has muted any more than by a device they have.
        //
        // Placed HERE, below the state and event_log writes rather than at the
        // top of the method, and the order is the decision: a disabled device
        // that is still physically reporting should still be told the truth
        // about — its card stays honest, and the log keeps a record — but none
        // of it may reach a watch. Gating at the top would have made the device
        // appear frozen at whatever it read when it was switched off, which is
        // a different and worse lie than the one disable is for.
        if (this.app.DeviceService?.isMuted(attribute_cid)) return;

        if (!this.app.Watch) return;

        try {
            const fired = await this.app.Watch.evaluateWatch(attribute_cid, old_value, resolved_values.new_value, user_initiated, user_initiated_at, attribute_event_id);

            // A change that tripped a watch is a server action and must be
            // auditable — anchor it in event_log now (unless it was already
            // durably written above) so the watch's parent_event_id resolves.
            // This overrides log_changes/telemetry routing AND coalescing: a
            // held mid-ramp value that caused an action still gets its own row.
            if (fired && !auditAnchored) {
                this.app.EventLog.recordAnchor(eventEntry);
            }
        } catch (err) {
            log(this.app, 'ERROR', 'Event.onEndpointAttributeChange', `Watch evaluation failed`, err);
        }

        if (this.app.Timer) {
            try {
                await this.app.Timer._onAttributeChange(attribute_cid, old_value, resolved_values.new_value);
            } catch (err) {
                log(this.app, 'ERROR', 'Event.onEndpointAttributeChange', `Timer evaluation failed`, err);
            }
        }
    }

    // ========================================================================
    // PROTOCOL NODE CHANGES
    // ========================================================================

    /**
     * Handle a structural node change from a protocol adapter.
     * Called by Matter (and future adapters) when a node is added, updated,
     * or removed.
     *
     * Routing:
     *   node_added   → syncNodeById: syncs node + endpoints + clusters,
     *                  inserts or restores the database record, indexes in DeviceService
     *   node_updated → syncNodeById: same path — handles both fresh data and
     *                  availability changes
     *   node_removed → removeNode:   soft-deletes the database record, removes
     *                  from fabric memory and DeviceService index
     *
     * After structural changes a DEVICE_LIST_CHANGED event is broadcast so
     * connected clients can refresh their device list.
     *
     * @param {string} event    - Event type ('node_added' | 'node_updated' | 'node_removed')
     * @param {string} protocol - Protocol name (e.g. 'matter')
     * @param {number} node_id  - Raw protocol node ID
     * @param {object}  [Details_]
     * @param {boolean} [Details_.left] - node_removed only: nobody here asked for it
     */
    async onNodeChange(event, protocol, node_id, { left = false } = {}) {
        // node_updated is a device answering again or re-read, many times a day.
        log(this.app, event === 'node_updated' ? 'DEBUG' : 'INFO', 'Event',
            `Node event: event=${event} protocol=${protocol} node=${node_id}`
        );

        const adapter = this.app.adapterFor(protocol);
        if (!adapter) {
            log(this.app, 'WARN', 'Event', `No adapter found for protocol "${protocol}"`);
            return;
        }

        switch (event) {
            case 'node_added':
            case 'node_updated':
                await this.app.SyncService.syncNodeById(adapter, node_id);
                this.app.broadcastEvent(EVENTS.DEVICE_LIST_CHANGED, { event, node_id, protocol });
                break;

            case 'node_removed': {
                // Read first: the removal takes the names and the uses with it.
                const Notice_ = left ? await this._leftNotice(adapter, node_id) : null;
                await this.app.SyncService.removeNode(adapter, node_id);
                this.app.broadcastEvent(EVENTS.DEVICE_LIST_CHANGED, { event, node_id, protocol });
                if (Notice_) await this.app.Notification?.fireSystem('node.left', Notice_);
                break;
            }

            default:
                log(this.app, 'WARN', 'Event', `Unhandled node event: ${event}`);
        }
    }

    // What the node.left notice says: the device by name, and how many watches
    // and routines aimed at it. Null for one with no record here (a re-pair has
    // already moved it). Never throws: the removal must go ahead.
    async _leftNotice(Adapter, node_id) {
        try {
            const node_cid = buildId(Adapter.protocol, Adapter.Fabric.fabric_id, node_id);
            if (!await cidExists(this.app, node_cid)) return null;
            const Subject_ = await this.app.Device.nameParts(node_cid);
            Subject_.device_name ??= 'A device';
            const { watches, routines } = await danglingIfDeleted(this.app, node_cid, true);
            const uses = [_countOf(watches.length, 'watch', 'watches'), _countOf(routines.length, 'routine', 'routines')]
                .filter(Boolean).join(' and ');
            return {
                subjects: [Subject_],
                message:  uses ? `Check what used it: ${uses}.` : '',
            };
        } catch (error) {
            // Still told, without the particulars: losing the notice is worse.
            log(this.app, 'ERROR', 'Event', `Could not describe node ${node_id}, which left by itself`, error);
            return { subjects: [{ device_name: 'A device', service_name: null, location: null }], message: '' };
        }
    }
}

function _countOf(count, one, many) {
    return count === 0 ? null : `${count} ${count === 1 ? one : many}`;
}
