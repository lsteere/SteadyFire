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
//
// A protocol with a mesh it can map is also walked each pass, which records
// every mesh device's weakest-hop signal (DeviceService.walkMesh).
// ============================================================================

import { log } from '../../../shared/Utils.js';
import { Periodic } from '../Periodic.js';

export class TelemetryPoller {
    // Default 15 min: RSSI drifts slowly and each sample is a live read. See
    // Periodic for why a cadence read from config needs a floor.
    static DEFAULT_POLL_SECONDS = 900;
    static MIN_POLL_SECONDS     = 30;

    constructor(app) {
        this.App = app;

        const cfg = app.config?.telemetry ?? {};
        // Opt-in switch (config.telemetry.enabled). Defaults OFF — pull-only
        // sampling isn't needed yet; set true in config to flip it back on.
        this._enabled = cfg.enabled === true;
        this._Poll = new Periodic(app, {
            name:            'Telemetry sample',
            run:             () => this._tick(),
            default_seconds: TelemetryPoller.DEFAULT_POLL_SECONDS,
            min_seconds:     TelemetryPoller.MIN_POLL_SECONDS,
        });
        this._Poll.setSeconds(cfg.poll_seconds);
        this._warmupMs = this._warmupFrom(cfg);
        this._warmup   = null;
    }

    // First sample runs after a short warm-up (capped at the interval) so the
    // initial sync has populated the cluster index and the table fills soon
    // after startup instead of waiting a full interval.
    _warmupFrom(cfg) {
        return Math.min((cfg.warmup_seconds ?? 60) * 1000, this._Poll.seconds * 1000);
    }

    start() {
        if (!this._enabled) {
            log(this.App, 'INFO', 'TelemetryPoller', 'Disabled via config — not sampling.');
            return;
        }
        if (!this._warmup) {
            this._warmup = setTimeout(() => {
                this._warmup = null;
                this._tick().catch(() => {});
            }, this._warmupMs);
            this._warmup.unref?.();
        }
        this._Poll.start();
        log(this.App, 'INFO', 'TelemetryPoller',
            `Started — sampling pull-only telemetry every ${this._Poll.seconds}s ` +
            `(first pass in ${this._warmupMs / 1000}s)`);
    }

    stop() {
        if (this._warmup) {
            clearTimeout(this._warmup);
            this._warmup = null;
        }
        this._Poll.stop();
    }

    // Re-read the opt-in switch and interval from config, then re-arm. Called by
    // App.Config after a live config.telemetry edit so enabling/disabling and
    // interval changes take effect without a restart.
    reload() {
        this.stop();
        const cfg = this.App.config?.telemetry ?? {};
        this._enabled  = cfg.enabled === true;
        this._Poll.setSeconds(cfg.poll_seconds);
        this._warmupMs = this._warmupFrom(cfg);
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

            // A mesh device's signal is read from the mesh walk, not from the
            // device — see DeviceService's MESH SIGNAL section.
            if (!this.App.DeviceService.hasMeshNodes(Adapter.protocol)) continue;
            try {
                await this.App.DeviceService.walkMesh(Adapter.protocol);
            } catch (error) {
                log(this.App, 'WARN', 'TelemetryPoller',
                    `${Adapter.protocol} mesh walk failed: ${error.message}`);
            }
        }
    }
}
