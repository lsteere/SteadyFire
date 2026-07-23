// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// controls/DimmableLight.jsx
// ============================================================================
// Custom control for dimmable lights.
// OnOff cluster         — large toggle
// LevelControl cluster  — brightness slider (server resolves wire value → %)
// Everything else       — generic ClusterSection fallback

import { ClusterSection } from '../pageDeviceControl.jsx';
import { levelToPercent, percentToLevel } from '../../utils/level.js';

function findCluster(service, system_name) {
    return service.clusters.find(cl => cl.system_name === system_name) ?? null;
}

function findAttr(cluster, system_name) {
    return cluster?.writable_attrs.find(a => a.system_name === system_name) ?? null;
}

export default function DimmableLightControl({
    service, dirtyAttrs, offline,
    onAttrChange, onAttrSave, onAttrCancel, onCommand,
}) {
    const onOffCluster = findCluster(service, 'OnOff');
    const levelCluster = findCluster(service, 'LevelControl');
    const onOffAttr    = findAttr(onOffCluster, 'OnOff');
    const levelAttr    = findAttr(levelCluster, 'CurrentLevel');

    // is_active, never value: value is the resolved internal label ('On'/'Off'),
    // and never hot_value, which is a display flag a device type may invert.
    const isOn = onOffAttr?.is_active === true;
    const pct  = levelAttr?.value ?? 0;  // server resolves 0-254 → 0-100%

    const dirtyLevel = dirtyAttrs[levelAttr?.attribute_cid];
    const sliderVal  = dirtyLevel !== undefined
        ? levelToPercent(parseInt(dirtyLevel, 10))  // dirty = raw 0-254
        : pct;

    const remainingClusters = service.clusters.filter(
        cl => cl.system_name !== 'OnOff' && cl.system_name !== 'LevelControl'
    );

    return (
        <div>
            {/* ── On/Off toggle ── */}
            {onOffCluster && (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: 'var(--space-md) 0 var(--space-sm)' }}>
                    <span className="font-lg" style={{ fontWeight: 500 }}>{isOn ? 'On' : 'Off'}</span>
                    <label className="toggle-switch">
                        <input
                            type="checkbox"
                            checked={isOn}
                            disabled={offline}
                            onChange={() => onCommand(onOffCluster.cluster_cid, 'Toggle', {})}
                        />
                        <span className="toggle-slider" />
                    </label>
                </div>
            )}

            {/* ── Brightness slider ── */}
            {levelAttr && (
                <div style={{ padding: 'var(--space-sm) 0 var(--space-lg)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 'var(--space-sm)' }}>
                        <span className="font-sm dim">Brightness</span>
                        <span className="font-sm">{sliderVal}%</span>
                    </div>
                    <input
                        type="range"
                        min={0}
                        max={100}
                        value={sliderVal}
                        disabled={offline}
                        style={{ width: '100%' }}
                        onChange={e => {
                            const raw = percentToLevel(parseInt(e.target.value, 10));
                            onAttrChange(levelAttr.attribute_cid, String(raw));
                        }}
                        onMouseUp={() => onAttrSave(levelAttr.attribute_cid)}
                        onTouchEnd={() => onAttrSave(levelAttr.attribute_cid)}
                    />
                </div>
            )}

            {/* ── Remaining clusters rendered generically ── */}
            {remainingClusters.map(cl => (
                <ClusterSection
                    key={cl.cluster_cid}
                    cluster={cl}
                    dirtyAttrs={dirtyAttrs}
                    offline={offline}
                    onAttrChange={onAttrChange}
                    onAttrSave={onAttrSave}
                    onAttrCancel={onAttrCancel}
                    onCommand={onCommand}
                />
            ))}
        </div>
    );
}
