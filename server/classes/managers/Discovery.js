// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// DISCOVERY
// ============================================================================
// Watches for devices advertising themselves as commissionable ("waiting to be
// added") and holds the current set for the client to render. Mounted on
// App.Discovery.
//
// Protocol-agnostic by design: the poll loop, accumulation, and broadcast live
// here; only the scan itself is protocol-specific and lives in each adapter's
// discoverCommissionable() (base returns [] — an optional capability). Adapters
// are enumerated by name, the same way HealthMonitor does — there is no generic
// adapter registry, and the call is polymorphic, so no protocol knowledge
// leaks into this manager.
//
// Two upstream realities shape the design (see design/Discovery_Design.md):
//   - A protocol's scan may return only some of the waiting devices on any one
//     call. To surface multiple waiting devices we ACCUMULATE across scans
//     rather than replace: a device lingers until it has been missed
//     STALE_SCANS times in a row. A stale "waiting" card is harmless; a
//     flickering one is not.
//   - The scan is one-shot, not a subscription, so "always looking" = polling.
//
// DISCOVERY_CHANGED is broadcast ONLY when the visible set actually changes (an
// add, a drop, or a dismiss) — never on a bare last_seen refresh — and carries
// no device data; the client re-fetches discovery.list on receipt.
// ============================================================================

import { EVENTS, featureOn } from '../../../shared/Shared.js';
import { log }    from '../../../shared/Utils.js';
import { Periodic } from '../Periodic.js';

export class Discovery {
    static DEFAULT_POLL_SECONDS = 60;
    static MIN_POLL_SECONDS     = 5;   // see Periodic — a config cadence needs a floor
    static STALE_SCANS          = 3;   // consecutive misses before a device drops

    constructor(app) {
        this.App = app;

        // The switch is a Feature (`features.discovery`, absent reads ON); only
        // the scan interval lives in the `discovery` section.
        const cfg = app.config?.discovery ?? {};
        this._enabled = featureOn(app.config?.features, 'discovery');
        this._Poll = new Periodic(app, {
            name:            'Discovery scan',
            run:             () => this._scan(),
            default_seconds: Discovery.DEFAULT_POLL_SECONDS,
            min_seconds:     Discovery.MIN_POLL_SECONDS,
        });
        this._Poll.setSeconds(cfg.poll_seconds);

        // discovery_id -> { device, first_seen, last_seen, misses }
        this._SEEN = new Map();
        // discovery_ids the user hid; cleared when the device disappears and
        // returns, or ages out of _SEEN entirely.
        this._DISMISSED = new Set();
    }

    // Adapters that MIGHT see unpaired devices in range. Absent/null adapters
    // (e.g. Matter opted out) filter out in App.Adapters.
    // base.discoverCommissionable() returns [] so a protocol with no such notion
    // is harmless to include — and this must NOT be derived from the live index
    // the way Firmware's sweep is, because the whole point is devices we have no
    // node for yet.
    _sources() {
        return this.App.Adapters;
    }

    start() {
        if (!this._enabled) {
            log(this.App, 'INFO', 'Discovery', 'Switched off in Features — not started');
            return;
        }
        // No discovery-capable adapter present → no timer, no log spam.
        if (this._sources().length === 0) {
            log(this.App, 'INFO', 'Discovery', 'No discovery-capable adapter — not started');
            return;
        }
        // Immediate first scan so the UI is truthful within seconds of boot.
        this._Poll.start({ immediate: true });
        log(this.App, 'INFO', 'Discovery', `Started — polling every ${this._Poll.seconds}s`);
    }

    stop() {
        this._Poll.stop();
    }

    // Re-read config and re-arm. Wired into Config._reloadLiveSettings so an
    // enable/interval edit applies without a restart. The seen-set is preserved.
    reload() {
        this.stop();
        const cfg = this.App.config?.discovery ?? {};
        this._enabled = featureOn(this.App.config?.features, 'discovery');
        this._Poll.setSeconds(cfg.poll_seconds);
        this.start();
    }

    // ========================================================================
    // SCAN CYCLE
    // ========================================================================

    async _scan() {
        const now      = Date.now();
        const returned = [];

        for (const adapter of this._sources()) {
            try {
                const list = await adapter.discoverCommissionable();
                if (Array.isArray(list)) returned.push(...list);
            } catch (err) {
                // A scan failure for one protocol must not stall the loop or the
                // other adapters. The adapter already guards connected/in-flight.
                log(this.App, 'DEBUG', 'Discovery',
                    `${adapter.protocol} scan failed: ${err?.message ?? err}`);
            }
        }

        let changed      = false;
        const seenThisRun = new Set();

        for (const device of returned) {
            if (!device?.discovery_id) continue;
            seenThisRun.add(device.discovery_id);

            const existing = this._SEEN.get(device.discovery_id);
            if (existing) {
                existing.device    = device;   // refresh descriptive fields
                existing.last_seen = now;
                existing.misses    = 0;
            } else {
                this._SEEN.set(device.discovery_id,
                    { device, first_seen: now, last_seen: now, misses: 0 });
                changed = true;
            }
            // NB: do NOT clear a dismissal here. "Dismiss until it disappears and
            // returns" means a dismissal must survive continuous re-returns — a stale
            // discovery record can re-return a device on every
            // scan, so clearing on re-return would instantly undo the dismiss. A
            // dismissal is cleared only when the entry actually ages out below
            // (the true disappear→return cycle), so a genuinely returning device
            // gets a fresh, undismissed entry.
        }

        // Age out entries not returned this cycle.
        for (const [id, entry] of this._SEEN) {
            if (seenThisRun.has(id)) continue;
            entry.misses += 1;
            if (entry.misses >= Discovery.STALE_SCANS) {
                this._SEEN.delete(id);
                this._DISMISSED.delete(id);
                changed = true;
            }
        }

        if (changed) this._broadcast();
    }

    _broadcast() {
        // Payload carries no device data — the client re-fetches discovery.list.
        this.App.broadcastEvent?.(EVENTS.DISCOVERY_CHANGED, {});
    }

    // ========================================================================
    // PUBLIC SURFACE (read by discovery.list / discovery.dismiss)
    // ========================================================================

    // Current waiting set, newest first, dismissed entries filtered out.
    getSeen() {
        return [...this._SEEN.values()]
            .filter(e => !this._DISMISSED.has(e.device.discovery_id))
            .sort((a, b) => b.first_seen - a.first_seen)
            .map(e => ({ ...e.device, first_seen: e.first_seen, last_seen: e.last_seen }));
    }

    // Hide one device until it disappears and returns. Returns false for an
    // unknown/already-gone id so the handler can report honestly.
    dismiss(discovery_id) {
        if (!this._SEEN.has(discovery_id)) return false;
        if (this._DISMISSED.has(discovery_id)) return true;
        this._DISMISSED.add(discovery_id);
        this._broadcast();
        return true;
    }

    /**
     * What a phone's Bluetooth list asks for to find a waiting device, or null.
     * Only a device heard over Bluetooth: one found on the network is on it
     * already, and needs nobody's Bluetooth.
     */
    bluetoothPickerFor(discovery_id) {
        const entry = this._SEEN.get(discovery_id);
        if (!entry?.device.over_bluetooth) return null;
        const adapter = this._sources().find(a => a.protocol === entry.device.protocol);
        return adapter?.bluetoothPickerForDiscovered(entry.device.protocol_ref) ?? null;
    }

    // Commission a currently-waiting device by id. Protocol-agnostic: we route to
    // the adapter that surfaced it (matched by protocol) and hand back its own
    // opaque protocol_ref, which only that adapter understands. The user's secret
    // rides in opts (e.g. { passcode }); discovery adds targeting, never the code.
    //
    // On success the entry is dropped immediately so the "waiting" card clears
    // without waiting for IP-suppression to catch it on the next scan.
    async commissionDiscovered(discovery_id, opts, Hooks_) {
        const entry = this._SEEN.get(discovery_id);
        if (!entry) {
            const err = new Error('This device is no longer waiting to be added.');
            err.code = 'DISCOVERY_GONE';
            throw err;
        }
        const adapter = this._sources().find(a => a.protocol === entry.device.protocol);
        if (!adapter) {
            throw new Error(`No adapter available for protocol ${entry.device.protocol}`);
        }

        const result = await adapter.commissionDiscovered(entry.device.protocol_ref, opts, Hooks_);

        // Paired now — stop advertising it as waiting.
        this.forget(discovery_id);
        return result;
    }

    /** Drop a device that has been paired, by whichever way. */
    forget(discovery_id) {
        this._DISMISSED.delete(discovery_id);
        if (this._SEEN.delete(discovery_id)) this._broadcast();
    }
}
