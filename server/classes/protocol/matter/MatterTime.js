// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// MATTER TIME — tells devices with no clock of their own what time it is
// ============================================================================
// Such a device asks with an hourly TimeFailure event until it is told. It is
// told when it first reports, when it asks, and once a day after that.
//
// ★ AN HOURLY PASS, WITH A DAY BETWEEN SENDS PER DEVICE. A server booting after a
// power cut has no good clock yet, and devices reconnect before it does. A send
// refused for that reason is simply still due at the next pass.
//
// ★ A WRONG TIME IS WORSE THAN A LATE ONE: a lock can act on it. Nothing is sent
// while the host says its own clock is not synced. If it cannot say, we send.
//
// ★ NO SEND IS TIMED TO A DAYLIGHT SAVING CHANGE (user decision, 2026-11-04). A
// device already holds the upcoming dates. One holding a single date can show the
// wrong local time until the next daily send, at most, twice a year.
//
// The zone is this process's, which is the server's timezone setting
// (applyTimezone), so changing it restarts us and every device is told again.
// ============================================================================

import { Periodic }    from '../../Periodic.js';
import { clockSynced } from '../../host/Systemd.js';
import { log }         from '../../../../shared/Utils.js';
import { GLOBAL_ATTRIBUTE } from '../../../../shared/GlobalAttributes.js';

const _PASS_SECONDS   = 60 * 60;
const _SEND_EVERY_MS  = 24 * 60 * 60 * 1000;
// A device can ask several times in a minute after losing its time.
const _ASKED_GUARD_MS = 60 * 1000;

const _CLUSTER        = 56;
const _ROOT_ENDPOINT  = 0;
const _ATTR_GRANULARITY     = 1;
const _ATTR_TIME_ZONE_MAX   = 10;
const _ATTR_DST_MAX         = 11;
const _FEATURE_TIME_ZONE    = 1;
const _EVENT_TIME_FAILURE   = 3;
const _GRANULARITY_MILLISECONDS = 3;
const _SOURCE_ADMIN         = 2;
// The device keeps a time source it prefers. An answer, not a fault.
const _STATUS_TIME_NOT_ACCEPTED = 2;

// The list length to assume from a device that states none: this window and the next.
const _DST_MAX_DEFAULT = 2;

// The library's epoch-microsecond fields take Unix time and subtract the Matter
// epoch, so this encodes as the 0 the spec asks for in "valid since always".
const _MATTER_EPOCH_US = 946684800000000n;

const _DAY_MS       = 24 * 60 * 60 * 1000;
const _SCAN_DAYS    = 800;    // over two years, so two whole windows are always in view
const _SECOND_MS    = 1000;

const _toUs = ms => BigInt(ms) * 1000n;

// Seconds east of UTC at that instant, in this process's zone.
const _offsetAt = ms => 0 - new Date(ms).getTimezoneOffset() * 60;

/**
 * The instant the offset changes, between two instants either side of it. Zones
 * change on a whole second, so the search stays on whole seconds and lands exactly.
 *
 * @returns {number} ms
 */
function _changeBetween(from_ms, to_ms) {
    const before = _offsetAt(from_ms);
    let low  = Math.floor(from_ms / _SECOND_MS);
    let high = Math.ceil(to_ms / _SECOND_MS);
    while (high - low > 1) {
        const middle = Math.floor((low + high) / 2);
        if (_offsetAt(middle * _SECOND_MS) === before) low = middle;
        else high = middle;
    }
    return high * _SECOND_MS;
}

/**
 * This server's zone from now on, as Matter states it: a standard offset, and the
 * windows when more is added to it.
 *
 * Standard is the smallest offset in view, which holds in both hemispheres. A window
 * whose end is beyond the scan is left out rather than stated as permanent, and the
 * daily send states it once its end is in view.
 *
 * @param {number} now_ms
 * @returns {{ name: string, offset: number, Windows_: Array<{ offset: number, from_ms: number|null, until_ms: number }> }}
 */
export function zonePlan(now_ms) {
    const Changes_ = [];
    let previous = now_ms;
    for (let day = 1; day <= _SCAN_DAYS; day++) {
        const next = now_ms + day * _DAY_MS;
        if (_offsetAt(next) !== _offsetAt(previous)) Changes_.push(_changeBetween(previous, next));
        previous = next;
    }

    const starts = [now_ms, ...Changes_];
    const offset = Math.min(...starts.map(_offsetAt));
    const Windows_ = [];
    starts.forEach((start_ms, index) => {
        const extra = _offsetAt(start_ms) - offset;
        const until_ms = starts[index + 1];
        if (extra === 0 || until_ms === undefined) return;
        Windows_.push({ offset: extra, from_ms: index === 0 ? null : start_ms, until_ms });
    });

    return { name: Intl.DateTimeFormat().resolvedOptions().timeZone, offset, Windows_ };
}

export class MatterTime {

    /**
     * @param {object} app
     * @param {object} Link - the MatterFabric
     */
    constructor(app, Link) {
        this.app = app;
        this._Link = Link;
        this._SENT = new Map();     // node_id -> when it was last told, ms
        this._SENDING = new Set();  // node_id
        this._clock_warned = 0;
        this._Pass = new Periodic(app, {
            name:            'Matter time',
            run:             () => this._pass(),
            default_seconds: _PASS_SECONDS,
            min_seconds:     _PASS_SECONDS,
        });
    }

    start() {
        this._Pass.start({ immediate: true });
    }

    // ★ Forgets who was told, so the library reopening after a backup tells them
    // again. That catches a device left holding an expired daylight saving date.
    stop() {
        this._Pass.stop();
        this._SENT.clear();
    }

    /** A device connected or began reporting. It may be due. */
    peerChanged(node_id) {
        if (!this._Pass.is_running) return;
        const Peer = this._Link.peerOf(node_id);
        if (Peer) this._sendIfDue(Peer, _SEND_EVERY_MS);
    }

    /** A cluster event arrived. A TimeFailure is the device asking. */
    clusterEvent(node_id, cluster_id, event_id) {
        if (cluster_id !== _CLUSTER || event_id !== _EVENT_TIME_FAILURE || !this._Pass.is_running) return;
        const Peer = this._Link.peerOf(node_id);
        if (Peer) this._sendIfDue(Peer, _ASKED_GUARD_MS);
    }

    _pass() {
        for (const Peer of this._Link.peers()) this._sendIfDue(Peer, _SEND_EVERY_MS);
    }

    // Never rejects: this runs inside the library's observers.
    async _sendIfDue(Peer, gap_ms) {
        const node_id = Number(this._Link.nodeIdOf(Peer));
        const Attributes = this._Link.clusterAttributes(Peer, _ROOT_ENDPOINT, _CLUSTER);
        if (!Attributes.has(_ATTR_GRANULARITY) || !this._Link.isAvailable(Peer)) return;
        if (this._SENDING.has(node_id)) return;
        if (Date.now() - (this._SENT.get(node_id) ?? 0) < gap_ms) return;

        this._SENDING.add(node_id);
        try {
            if (!await this._clockIsGood()) return;
            await this._send(Peer, node_id, Attributes);
        } catch (error) {
            if (error.cluster_status === _STATUS_TIME_NOT_ACCEPTED) {
                this._SENT.set(node_id, Date.now());
                log(this.app, 'INFO', 'MatterTime', `Device ${node_id} keeps a time source it prefers`);
            } else if (this._Pass.is_running) {
                log(this.app, 'WARN', 'MatterTime', `Could not tell device ${node_id} the time: ${error.message}`);
            }
        } finally {
            this._SENDING.delete(node_id);
        }
    }

    async _clockIsGood() {
        if (await clockSynced() !== false) {
            this._clock_warned = 0;
            return true;
        }
        if (!this._clock_warned) {
            this._clock_warned = 1;
            log(this.app, 'WARN', 'MatterTime', 'This server\'s clock is not synced, so devices are not being told the time');
        }
        return false;
    }

    async _send(Peer, node_id, Attributes) {
        const now_ms = Date.now();
        await this._Link.invoke(Peer, _ROOT_ENDPOINT, _CLUSTER, 'SetUtcTime', {
            utcTime:     _toUs(now_ms),
            granularity: _GRANULARITY_MILLISECONDS,
            timeSource:  _SOURCE_ADMIN,
        });
        this._SENT.set(node_id, now_ms);
        log(this.app, 'INFO', 'MatterTime', `Told device ${node_id} the time`);

        const has_zone = (Attributes.get(GLOBAL_ATTRIBUTE.FEATURE_MAP) ?? 0) & _FEATURE_TIME_ZONE;
        if (!has_zone || Attributes.get(_ATTR_TIME_ZONE_MAX) === 0) return;

        // The time above stands whatever happens to the zone.
        try {
            await this._sendZone(Peer, Attributes, now_ms);
        } catch (error) {
            log(this.app, 'WARN', 'MatterTime', `Could not tell device ${node_id} the time zone: ${error.message}`);
        }
    }

    async _sendZone(Peer, Attributes, now_ms) {
        const Plan = zonePlan(now_ms);
        const Reply = await this._Link.invoke(Peer, _ROOT_ENDPOINT, _CLUSTER, 'SetTimeZone', {
            timeZone: [{ offset: Plan.offset, validAt: _MATTER_EPOCH_US, name: Plan.name }],
        });
        if (!Reply?.dstOffsetRequired) return;

        const dst_max = Attributes.get(_ATTR_DST_MAX) ?? _DST_MAX_DEFAULT;
        if (dst_max === 0) return;

        const Windows_ = Plan.Windows_.slice(0, dst_max).map(Window_ => ({
            offset:        Window_.offset,
            validStarting: Window_.from_ms === null ? _MATTER_EPOCH_US : _toUs(Window_.from_ms),
            validUntil:    _toUs(Window_.until_ms),
        }));
        // An empty list makes a device forget local time altogether, so a zone with
        // no daylight saving is stated as one permanent entry of nothing added.
        if (Windows_.length === 0) Windows_.push({ offset: 0, validStarting: _MATTER_EPOCH_US, validUntil: null });

        await this._Link.invoke(Peer, _ROOT_ENDPOINT, _CLUSTER, 'SetDstOffset', { dstOffset: Windows_ });
    }
}
