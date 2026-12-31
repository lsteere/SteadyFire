// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageSystemMonitor.jsx
// ============================================================================
// SYSTEM MAINTENANCE (its name since 2026-11-25; the file and route keep the
// old one, System Monitor, which is now the name of the status icons it shows,
// on Home too). The machine itself: what this server is, how it is faring, and
// its upkeep — the System card (version, schema, memory, disk, temperatures),
// Server Update, the Monitor's cards, Backup, Operating System Updates and
// Power. How the SERVER behaves is System Settings; this page is the box it
// runs on. OS Updates carries its own schedule and lives here anyway: it is one
// card, and splitting its status from its settings would put one thing on two
// pages. Only its on/off switch is System Settings → Features. Backup outgrew a
// card: how it is going shows here, and the rest is its own page
// (pageBackup.jsx, 2026-12-27).
//
// Gated on system.status (`read`), not on admin: Home already shows the same
// Monitor to those users. Power and Backup hide themselves from anyone who
// cannot run them. The licence and source link are on the About page, which
// every account can open (the AGPL s13 offer is owed to every remote user).
// Access control is enforced in App.jsx — no role check needed here.
//
// Props:
//   open             — whether the page is visible
//   send             — WebSocket send function
//   onClose          — called when the page is dismissed
//   onOpenSubsystem  — a Monitor icon tapped (routes via subsystemRoutes.js)
//   onOpenCid        — an inventory row tapped
//   active           — this page is the top of the stack (gates the poll)
//   focus            — deep-link section ('os_updates'), armed once on push

import { useState, useEffect, useRef } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import Page                    from '../parts/page.jsx';
import SubsystemStatusStrip    from '../parts/subsystemStatusStrip.jsx';
import PowerCard               from '../cards/cardPower.jsx';
import BackupCard              from '../cards/cardBackup.jsx';
import OsUpdatesCard           from '../cards/cardOsUpdates.jsx';
import ServerUpdateCard        from '../cards/cardServerUpdate.jsx';
import { hasSubsystemRoute, subsystemRoute } from '../utils/subsystemRoutes.js';
import { useSystemStatus }     from '../hooks/useSystemStatus.js';
import { ResourceTable }       from '../parts/hostResources.jsx';
import DatabaseTable           from '../parts/tableDatabase.jsx';
import { useT }                from '../context/I18nContext.jsx';
import { useUser }             from '../context/UserContext.js';

// ---- Helpers ----------------------------------------------------------------

// Opens the Server Update card, for those who may see it.
function UpdateBadge({ version, onOpen }) {
    const { t }    = useT();
    const { user } = useUser();
    const text     = t('matter.update_available', { version });
    return hasSubsystemRoute('server_update', user)
        ? <button type="button" className="badge-warning" onClick={onOpen}>{text}</button>
        : <span className="badge-warning">{text}</span>;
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

export default function SystemMonitorPage({ open, send, onClose, onOpenSubsystem, onOpenCid, focus = null, active }) {
    const { t } = useT();

    // Deep-link focus, as on System Settings. The `focus` prop arms a section
    // once, when the page is pushed; an icon on THIS page that routes here
    // re-arms it with a fresh token instead of pushing a second Monitor.
    const focusSeq = useRef(0);
    const [focusKey, setFocusKey] = useState(focus ? `${focus}#0` : null);
    const handleOpenSubsystem = (key) => {
        const Route_ = subsystemRoute(key);
        if (Route_?.page === 'system_monitor') setFocusKey(`${Route_.once?.focus}#${++focusSeq.current}`);
        else onOpenSubsystem?.(key);
    };

    // The Monitor's tick. The strip renders most of it; the System card reads
    // the `resources` subsystems from the same answer, so both update together.
    const systemStatus = useSystemStatus(send, open && active);

    // Once per open, not on the tick — SYSTEM_INFO's update notice is a GitHub
    // round trip. Null until it answers; the card waits for it. {} when it
    // could not be had, which is an answer too.
    const [info, setInfo] = useState(null);
    useEffect(() => {
        if (!open) return;
        let alive = true;
        send(COMMANDS.SYSTEM_INFO)
            .then(res => { if (alive) setInfo(res); })
            .catch(() => { if (alive) setInfo({}); });
        return () => { alive = false; };
    }, [send, open]);

    // ★ A deep link waits for both answers: until then the cards above its
    // target are not there yet, and arrive to push it off the screen.
    const ready = !!info && !!systemStatus;
    const focusTokenFor = (section) => (ready && focusKey?.startsWith(`${section}#`) ? focusKey : null);

    return (
        <Page open={open} title={t('maintenance.title')} onClose={onClose} needsServer>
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
                                    {info.app_update_available && (
                                        <UpdateBadge version={info.app_latest_version}
                                            onOpen={() => handleOpenSubsystem('server_update')} />
                                    )}
                                </div>
                                <div className="font-md">
                                    {t('matter.schema_line', { schema: info.schema_version })}
                                </div>
                            </div>
                            {/* Memory, disk, temperatures and fans — the Health
                                Monitor's own read, judged by it. Blank until the
                                first tick answers. */}
                            <ResourceTable subsystems={systemStatus?.subsystems} />
                            {/* The database: its last nightly check, and its
                                size and free space as the page opened. */}
                            <DatabaseTable database={info.database} />
                            {info.device_counts?.length > 0 && <DeviceCounts rows={info.device_counts} />}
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
                    onOpenSubsystem={handleOpenSubsystem}
                    onOpenCid={onOpenCid}
                    focusTokenFor={focusTokenFor}
                    afterServiceStatus={<>
                        {/* ── Backup ── how it is going; opens its page ── */}
                        <BackupCard open={open} send={send} onOpen={() => onOpenSubsystem?.('backup')} />
                        {/* ── Server Update ── install a newer release, or say why
                            this server is updated another way. The System card
                            keeps the version and its badge. ── */}
                        <ServerUpdateCard open={open} send={send} focus={focusTokenFor('server_update')} />
                        {/* ── Operating System Updates ── after each scheduled backup ── */}
                        <OsUpdatesCard open={open} send={send} focus={focusTokenFor('os_updates')} />
                    </>}
                />

                {/* ── Power ── restart, reboot, shut down ─────────────────── */}
                <PowerCard open={open} send={send} />
            </main>
        </Page>
    );
}
