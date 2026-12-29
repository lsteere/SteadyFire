// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// hostResources.jsx — this machine's memory, disk, temperatures and fans
// ============================================================================
// The three `resources` subsystems (HealthMonitor), drawn as LINES rather than
// icons: the figure beside its status pip. Both shapes read the same rows, from the
// same SYSTEM_STATUS tick, and the verdicts in them are the server's — the
// client never judges a figure against a limit.
//
//   <ResourceTable subsystems={…} />                 — the Monitor's System card
//   <ResourceAlert subsystems={…} onOpen={key => …} /> — Home, only while wrong
//
// ★ THE SAME PIP THE STRIP'S ICONS WEAR (statusPip.jsx), never a color alone:
// ✓ good, ! past its limit but not yet confirmed, ✕ confirmed and announced —
// the subsystem's own debounce, so the line says whether the notice has gone.
// The word (Good / Low / Too hot) is its tooltip and screen-reader label. A
// fan is shown and never judged: a stopped fan on a cool machine is normal.
// ============================================================================

import { useUser }  from '../context/UserContext.js';
import { useT }     from '../context/I18nContext.jsx';
import SectionHeader from './sectionHeader.jsx';
import StatusPip     from './statusPip.jsx';
import { formatBytes, formatAttributeValue } from '../utils/display.js';

// The kernel's driver names a person would not recognise. Anything else is
// shown as the kernel names it.
const _SENSOR_NAME = {
    cpu_thermal: 'monitor.sensor_cpu',
    coretemp:    'monitor.sensor_cpu',
    k10temp:     'monitor.sensor_cpu',
    nvme:        'monitor.sensor_drive',
    rp1_adc:     'monitor.sensor_rp1',
    acpitz:      'monitor.sensor_motherboard',
};

// Intel's chipset driver adds its generation: pch_skylake, pch_cannonlake, …
function _sensorNameKey(name) {
    return _SENSOR_NAME[name] ?? (name.startsWith('pch_') ? 'monitor.sensor_chipset' : null);
}

function _row(subsystems, key) {
    return (subsystems ?? []).find(Row => Row.key === key && Row.group === 'resources') ?? null;
}

// "Drive", or "Drive 2" when a second chip shares the name.
function _numbered(base, index, count) {
    return count > 1 ? `${base} ${index + 1}` : base;
}

function _sensorNames(Sensors_, t) {
    return Sensors_.map((S, i) => {
        const nameKey = _sensorNameKey(S.name);
        const base  = nameKey ? t(nameKey) : S.name;
        const peers = Sensors_.filter(P => P.name === S.name);
        return _numbered(base, peers.indexOf(Sensors_[i]), peers.length);
    });
}

function _percentUsed({ used, available }) {
    return Math.round(100 * used / ((used + available) || 1));
}

/** The Monitor's System card: every figure, each judged one with its pip. */
export function ResourceTable({ subsystems }) {
    const { t }        = useT();
    const { settings } = useUser();
    const Memory_ = _row(subsystems, 'memory');
    const Disk_   = _row(subsystems, 'disk');
    const Temp_   = _row(subsystems, 'temperature');
    const Sensors_ = Temp_?.detail?.sensors ?? [];
    const Fans_    = Temp_?.detail?.fans ?? [];
    if (!Memory_?.detail && !Disk_ && Sensors_.length === 0) return null;

    // A line past its limit is `!` until its subsystem confirms it, then `✕`.
    const pip = (Row_, bad, badKey) => bad
        ? <StatusPip standalone state={Row_.state === 'down' ? 'down' : 'degraded'} label={t(badKey)} />
        : <StatusPip standalone state="up" label={t('monitor.resource_good')} />;

    const share = (Row_, labelKey) => Row_?.detail?.total != null && (
        <tr key={Row_.key}>
            <td>{t(labelKey)}</td>
            <td>{t('monitor.resource_used', {
                used: formatBytes(Row_.detail.used), total: formatBytes(Row_.detail.total),
                percent: _percentUsed(Row_.detail),
            })}</td>
            <td className="text-right">{pip(Row_, Row_.detail.low, 'monitor.resource_low')}</td>
        </tr>
    );

    const names = _sensorNames(Sensors_, t);
    return (
        <table className="w-full font-md">
            <tbody>
                {share(Memory_, 'serverconfig.sub_memory')}
                {share(Disk_, 'serverconfig.sub_disk')}
                {Disk_ && Disk_.detail?.total == null && (
                    <tr>
                        <td>{t('serverconfig.sub_disk')}</td>
                        <td className="dim" colSpan={2}>{t('monitor.resource_unreadable')}</td>
                    </tr>
                )}
                {Sensors_.map((S, i) => (
                    <tr key={S.key}>
                        <td>{names[i]}</td>
                        <td>{formatAttributeValue(S.celsius, 'temperature', settings, 1)}</td>
                        <td className="text-right">{pip(Temp_, S.hot, 'monitor.resource_hot')}</td>
                    </tr>
                ))}
                {Fans_.map((F, i) => (
                    <tr key={F.key}>
                        <td>{_numbered(t('monitor.fan'), i, Fans_.length)}</td>
                        <td colSpan={2}>{t('monitor.fan_rpm', { rpm: F.rpm })}</td>
                    </tr>
                ))}
            </tbody>
        </table>
    );
}

/**
 * Home: one line per figure that is wrong right now, each opening the Monitor.
 * Nothing at all while everything is good — Home only names trouble.
 */
export function ResourceAlert({ subsystems, onOpen }) {
    const { t }        = useT();
    const { settings } = useUser();
    const Memory_  = _row(subsystems, 'memory');
    const Disk_    = _row(subsystems, 'disk');
    const Sensors_ = _row(subsystems, 'temperature')?.detail?.sensors ?? [];
    const names    = _sensorNames(Sensors_, t);

    const Lines_ = [];
    if (Memory_?.detail?.low) Lines_.push({ key: 'memory',
        text: t('home.resource_memory_low', { available: formatBytes(Memory_.detail.available) }) });
    if (Disk_?.detail?.low) Lines_.push({ key: 'disk',
        text: t('home.resource_disk_low', { available: formatBytes(Disk_.detail.available) }) });
    Sensors_.forEach((S, i) => {
        if (S.hot) Lines_.push({ key: 'temperature', id: S.key,
            text: t('home.resource_hot', { name: names[i], temp: formatAttributeValue(S.celsius, 'temperature', settings, 1) }) });
    });
    if (Lines_.length === 0) return null;

    return (
        <div className="card">
            <SectionHeader title={`⚠ ${t('home.resource_title')}`} />
            <div className="col gap-xs">
                {Lines_.map(L => (
                    <button
                        key={L.id ?? L.key}
                        type="button"
                        className="monitor-inventory-item text-warning font-md"
                        onClick={onOpen ? () => onOpen(L.key) : undefined}
                        disabled={!onOpen}
                    >
                        {L.text}
                    </button>
                ))}
            </div>
        </div>
    );
}
