// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageSystemMonitor.jsx
// ============================================================================
// What this server is and how it is faring: the System card (version, schema,
// RAM, disk, source link) over the System Monitor's cards. Nothing here is a
// setting — those stay on Server Config, which this was split from along the
// line that page already drew between what REPORTS and what is edited.
//
// Gated on system.status (`read`), not on admin: Home already shows the same
// Monitor to those users, and the AGPL s13 source link is owed to every remote
// user. Access control is enforced in App.jsx — no role check needed here.
//
// Props:
//   open             — whether the page is visible
//   send             — WebSocket send function
//   onClose          — called when the page is dismissed
//   onOpenSubsystem  — a Monitor icon tapped (routes via subsystemRoutes.js)
//   onOpenCid        — an inventory row tapped
//   active           — this page is the top of the stack (gates the poll)

import { useState, useEffect } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import Page                    from '../parts/page.jsx';
import SubsystemStatusStrip    from '../parts/subsystemStatusStrip.jsx';
import { useSystemStatus }     from '../hooks/useSystemStatus.js';
import { formatBytes }         from '../utils/display.js';
import { useT }                from '../context/I18nContext.jsx';

// ---- Helpers ----------------------------------------------------------------

function UpdateBadge({ version }) {
    const { t } = useT();
    return (
        <span className="badge-warning">
            {t('matter.update_available', { version })}
        </span>
    );
}

// One RAM or disk row on the System card. The percentage is used over
// used + available — for RAM that is used over total; for disk it is `df`'s Use%,
// which leaves out the blocks only root may write.
function ResourceLine({ figures, lineKey }) {
    const { t } = useT();
    const { total, used, available } = figures;
    const percent = Math.round(100 * used / ((used + available) || 1));
    return (
        <div>
            <div className="font-md">
                {t(lineKey, { used: formatBytes(used), total: formatBytes(total), percent })}
            </div>
            <div className="font-md">
                {t('matter.available_line', { available: formatBytes(available) })}
            </div>
        </div>
    );
}

// Devices and services per protocol and connection, with a total. The rows are
// the server's (SYSTEM_INFO device_counts); a connection the adapter could not
// name shows as a dash.
function DeviceCounts({ rows }) {
    const { t } = useT();
    const devices  = rows.reduce((sum, row) => sum + row.devices, 0);
    const services = rows.reduce((sum, row) => sum + row.services, 0);
    return (
        <table className="w-full font-md">
            <thead>
                <tr className="dim">
                    <th className="text-left fw-normal">{t('matter.counts_protocol')}</th>
                    <th className="text-left fw-normal">{t('matter.counts_connection')}</th>
                    <th className="text-right fw-normal">{t('matter.counts_devices')}</th>
                    <th className="text-right fw-normal">{t('matter.counts_services')}</th>
                </tr>
            </thead>
            <tbody>
                {rows.map(row => (
                    <tr key={`${row.protocol}|${row.connection}`}>
                        <td>{row.protocol}</td>
                        <td>{row.connection ? t(`matter.connection_${row.connection}`) : '—'}</td>
                        <td className="text-right">{row.devices}</td>
                        <td className="text-right">{row.services}</td>
                    </tr>
                ))}
                <tr className="fw-bold">
                    <td className="pt-xs" colSpan={2}>{t('matter.counts_total')}</td>
                    <td className="pt-xs text-right">{devices}</td>
                    <td className="pt-xs text-right">{services}</td>
                </tr>
            </tbody>
        </table>
    );
}

// ---- Main component ---------------------------------------------------------

export default function SystemMonitorPage({ open, send, onClose, onOpenSubsystem, onOpenCid, active }) {
    const { t } = useT();

    // The Monitor's tick. The strip renders most of it; the System card reads
    // `host` (RAM and disk) from the same answer, so both update together.
    const systemStatus = useSystemStatus(send, open && active);

    // Once per open, not on the tick — SYSTEM_INFO's update notice is a GitHub
    // round trip. Null until it answers; the card waits for it.
    const [info, setInfo] = useState(null);
    useEffect(() => {
        if (!open) return;
        let alive = true;
        send(COMMANDS.SYSTEM_INFO)
            .then(res => { if (alive) setInfo(res); })
            .catch(() => {});
        return () => { alive = false; };
    }, [send, open]);

    return (
        <Page open={open} title={t('monitor.title')} onClose={onClose}>
            <main className="card-grid">

                {/* ── System ───────────────────────────────────────────────── */}
                {info?.app_version && (
                    <div className="card">
                        <div className="drawer-section-title font-lg dim">{t('matter.system_section')}</div>
                        {/* A plain column, not a .drawer-item: this body is not a
                            row, and the row's side padding indented it past the
                            card's own title. */}
                        <div className="col">
                            {/* Each pair is one block, so the stack's gap falls
                                BETWEEN groups rather than inside one. */}
                            <div>
                                <div className="font-md row wrap">
                                    {t('matter.version_line', { app: info.app_version })}
                                    {info.app_update_available && <UpdateBadge version={info.app_latest_version} />}
                                </div>
                                <div className="font-md">
                                    {t('matter.schema_line', { schema: info.schema_version })}
                                </div>
                            </div>
                            {info.app_update_available && (
                                <span className="font-md dim" style={{ overflowWrap: 'anywhere' }}>
                                    {t('matter.app_update_hint')}
                                </span>
                            )}
                            {/* Blank until the first tick answers. */}
                            {systemStatus?.host && (<>
                                <ResourceLine figures={systemStatus.host.memory} lineKey="matter.ram_line" />
                                {systemStatus.host.disk
                                    ? <ResourceLine figures={systemStatus.host.disk} lineKey="matter.disk_line" />
                                    : <span className="font-md dim">{t('matter.disk_unreadable')}</span>}
                            </>)}
                            {info.device_counts?.length > 0 && <DeviceCounts rows={info.device_counts} />}
                            {/* AGPL s13: remote users must be offered the source.
                                mt-md on top of the stack's gap is one blank line. */}
                            <span className="font-md dim mt-md">
                                {t('matter.license_line')}{' '}
                                <a
                                    href={`https://github.com/${info.source_repo}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-accent"
                                >
                                    {t('matter.source_link')}
                                </a>
                            </span>
                        </div>
                    </div>
                )}

                {/* ── System Monitor ───────────────────────────────────────── */}
                {/* The same component Home can show; the icons deep-link to
                    whatever configures them through the app's one route table. */}
                <SubsystemStatusStrip
                    open={open && active}
                    send={send}
                    subsystems={systemStatus ? (systemStatus.subsystems || []) : null}
                    inventory={systemStatus?.inventory || null}
                    firmware={systemStatus?.firmware || null}
                    meshProtocols={systemStatus?.mesh_protocols || null}
                    onOpenSubsystem={onOpenSubsystem}
                    onOpenCid={onOpenCid}
                    showTitle={false}
                />
            </main>
        </Page>
    );
}
