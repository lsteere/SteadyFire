// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// sheetUnitHistory.jsx — the history behind a device's signal and battery badges
// ============================================================================
// Signal and battery describe the UNIT, not any one of its services, so their
// charts open from the badges rather than sitting in a service's Sensor
// History. One sheet per badge. A device page hands it its one device; a kit
// page hands it every device its members sit on (kitUnits), each in its own
// section under its name.
// ============================================================================

import { useState } from 'react';
import Sheet from './sheet.jsx';
import { TelemetryHistory, RangeButtons } from './telemetryChart.jsx';
import MeshPath from './meshPath.jsx';
import { telemetryChartLabel } from '../utils/attributes.js';
import { deviceLabel } from '../utils/labels.js';
import { useT } from '../context/I18nContext.jsx';

/**
 * A device's signal and battery charts. The node's telemetry (Wi-Fi RSSI,
 * battery) rides in `node_telemetry_attrs`; the battery is the one at
 * `battery_cid`, which a bridged child — sharing its bridge's node — may carry
 * without the rest. A mesh device's signal is its path's weakest hop, recorded
 * under the node's own key rather than an attribute's.
 *
 * @returns {{ signal: object[], battery: object[] }} chart entries
 */
export function unitCharts(device, t) {
    const node = (device?.node_telemetry_attrs || [])
        .filter(a => a.is_telemetry && a.cluster_cid && a.attribute_id != null)
        .map(a => ({
            target_cid: `${a.cluster_cid}.${a.attribute_id}`,
            label:      telemetryChartLabel(a, t('detail.sensor_fallback')),
            type:       a.type ?? null,
        }));
    const signal = node.filter(a => a.target_cid !== device?.battery_cid);
    if (device?.mesh_signal_cid) {
        signal.push({ target_cid: device.mesh_signal_cid, label: t('detail.mesh_signal'), unit: 'dBm', type: null });
    }
    const battery = device?.battery_cid
        ? [{ target_cid: device.battery_cid, label: t('detail.battery'), type: null }]
        : [];
    return { signal, battery };
}

/** Does this device's signal badge have anything behind it? */
export function hasSignalHistory(device, t) {
    return unitCharts(device, t).signal.length > 0 || !!device?.is_thread;
}

/** Does this device's battery badge have anything behind it? */
export function hasBatteryHistory(device, t) {
    return unitCharts(device, t).battery.length > 0;
}

export function SignalSheet({ open, onClose, units, send }) {
    const { t } = useT();
    return (
        <UnitHistorySheet
            open={open} onClose={onClose} send={send}
            title={t('detail.signal_history')}
            initialRange="24h"
            sections={(units || []).map(dev => ({
                dev,
                charts:        unitCharts(dev, t).signal,
                mesh_node_cid: dev.is_thread ? dev.node_cid : null,
            }))}
        />
    );
}

// Longer by default than the signal's day: a battery moves over weeks.
export function BatterySheet({ open, onClose, units, send }) {
    const { t } = useT();
    return (
        <UnitHistorySheet
            open={open} onClose={onClose} send={send}
            title={t('detail.battery_history')}
            initialRange="90d"
            sections={(units || []).map(dev => ({ dev, charts: unitCharts(dev, t).battery, mesh_node_cid: null }))}
        />
    );
}

function UnitHistorySheet({ open, onClose, send, title, initialRange, sections }) {
    const { t } = useT();
    const [rangeKey, setRangeKey] = useState(initialRange);
    const shown = sections.filter(s => s.charts.length > 0 || s.mesh_node_cid);
    // Named only when there is more than one: a device page's one section is
    // the page's own device. The range buttons sit right above the charts —
    // under a lone device's mesh path, or above every section of a kit's.
    const named  = shown.length > 1;
    const ranges = shown.some(s => s.charts.length > 0) && <RangeButtons rangeKey={rangeKey} onChange={setRangeKey} />;
    return (
        <Sheet open={open} title={title} onClose={onClose}>
            <div className="col gap-lg">
                {named && ranges}
                {shown.map(s => (
                    <div key={s.dev.device_cid} className="col gap-lg">
                        {named && <div className="font-lg">{deviceLabel(s.dev)}</div>}
                        {open && s.mesh_node_cid && <MeshPath node_cid={s.mesh_node_cid} send={send} t={t} />}
                        {!named && ranges}
                        {s.charts.map(a => (
                            <div key={a.target_cid}>
                                <div className="font-md dim mb-xs">{a.label}</div>
                                <TelemetryHistory target_cid={a.target_cid} unit={a.unit} type={a.type}
                                                  rangeKey={rangeKey} send={send} />
                            </div>
                        ))}
                    </div>
                ))}
            </div>
        </Sheet>
    );
}
