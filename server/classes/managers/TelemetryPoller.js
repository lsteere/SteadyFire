// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// TELEMETRY POLLER
// ============================================================================
// Periodically samples "pull-only" telemetry — sensed values a device exposes
// on read but never pushes as attribute reports (e.g. Matter Wi-Fi RSSI).
// Mounted on App.TelemetryPoller.
//
// The event-driven telemetry logger (Event.onEndpointAttributeChange →
// TelemetryLog) only captures values the device pushes. A pull-only value would
// otherwise be read once at sync and never logged — the app shows a frozen
// snapshot and the telemetry table stays empty. This poller closes that gap by
// asking each adapter to sample its pull-only values on an interval.
//
// Protocol specifics stay in the adapters: each implements pollTelemetry()
// (default no-op on ProtocolAdapter) and routes its readings through the normal
// event pipeline, so no telemetry-write logic is duplicated here. Protocols that
// already stream every reading (e.g. YoLink over MQTT) inherit the no-op.
// ============================================================================

import { log } from '../../../shared/Utils.js';

export class TelemetryPoller {
    constructor(app) {
        this.App = app;

        const cfg = app.config?.telemetry ?? {};
        // Opt-in switch (config.telemetry.enabled). Defaults OFF — pull-only
        // sampling isn't needed yet; set true in config to flip it back on.
        this._enabled = cfg.enabled === true;
        // Default 15 min: RSSI drifts slowly and each sample is a live read.
        this._pollMs   = (cfg.poll_seconds ?? 900) * 1000;
        // First sample runs after a short warm-up (capped at the interval) so the
        // initial sync has populated the cluster index and the table fills soon
        // after startup instead of waiting a full interval.
        this._warmupMs = Math.min((cfg.warmup_seconds ?? 60) * 1000, this._pollMs);
        this._timer    = null;
        this._warmup   = null;
    }

    start() {
        if (this._timer) return;
        if (!this._enabled) {
            log(this.App, 'INFO', 'TelemetryPoller', 'Disabled via config — not sampling.');
            return;
        }
        this._warmup = setTimeout(() => this._tick().catch(() => {}), this._warmupMs);
        this._timer  = setInterval(() => this._tick().catch(() => {}), this._pollMs);
        log(this.App, 'INFO', 'TelemetryPoller',
            `Started — sampling pull-only telemetry every ${this._pollMs / 1000}s ` +
            `(first pass in ${this._warmupMs / 1000}s)`);
    }

    stop() {
        if (this._warmup) {
            clearTimeout(this._warmup);
            this._warmup = null;
        }
        if (this._timer) {
            clearInterval(this._timer);
            this._timer = null;
        }
    }

    // Re-read the opt-in switch and interval from config, then re-arm. Called by
    // App.Config after a live config.telemetry edit so enabling/disabling and
    // interval changes take effect without a restart.
    reload() {
        this.stop();
        const cfg = this.App.config?.telemetry ?? {};
        this._enabled  = cfg.enabled === true;
        this._pollMs   = (cfg.poll_seconds ?? 900) * 1000;
        this._warmupMs = Math.min((cfg.warmup_seconds ?? 60) * 1000, this._pollMs);
        this.start();
    }

    // ========================================================================
    // POLL CYCLE
    // ========================================================================

    async _tick() {
        // Each configured adapter; only connected ones are polled. Adapters with
        // nothing to poll inherit ProtocolAdapter's no-op default, so every one
        // of them is safe to walk — which is why this asks App.Adapters rather
        // than naming protocols and quietly missing the next one.
        for (const Adapter of this.App.Adapters) {
            if (typeof Adapter.isConnected === 'function' && !Adapter.isConnected()) continue;
            try {
                const sampled = await Adapter.pollTelemetry();
                if (sampled?.length) {
                    log(this.App, 'INFO', 'TelemetryPoller',
                        `${Adapter.protocol}: sampled ${sampled.length} node(s): ${sampled.join(', ')}`);
                }
            } catch (error) {
                log(this.App, 'ERROR', 'TelemetryPoller',
                    `${Adapter.protocol} pollTelemetry failed: ${error.message}`);
            }
        }
    }
}
