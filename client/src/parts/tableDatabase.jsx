// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// tableDatabase.jsx — the database's health, on System Maintenance's System card
// ============================================================================
// What the nightly upkeep found (Maintenance.nightly): the consistency check,
// the rows each log table keeps, and when the database was last compacted —
// with its size and free space read when the page opened. The verdicts are the
// server's; this only draws them, beside the same status pip the memory and
// disk lines wear (never a color alone).
//
//   <DatabaseTable database={info.database} />   — SYSTEM_INFO's `database`
// ============================================================================

import { useUser }   from '../context/UserContext.js';
import { useT }      from '../context/I18nContext.jsx';
import StatusPip     from './statusPip.jsx';
import { formatBytes, formatDateTime } from '../utils/display.js';

// A database's own name: a product, never translated.
const _DIALECT_NAME = { sqlite: 'SQLite', postgres: 'PostgreSQL' };

export default function DatabaseTable({ database }) {
    const { t }        = useT();
    const { settings } = useUser();
    if (!database) return null;

    const Check_  = database.last_check;
    const percent = database.size_bytes ? Math.round(100 * (database.free_bytes ?? 0) / database.size_bytes) : 0;
    const when    = (at) => formatDateTime(at, settings);

    const verdict = Check_?.integrity === 'problem'
        ? <StatusPip standalone state="degraded" label={t('monitor.db_problem')} />
        : Check_?.integrity === 'ok'
            ? <StatusPip standalone state="up" label={t('monitor.resource_good')} />
            : null;

    return (
        <>
            <table className="w-full font-md">
                <tbody>
                    <tr>
                        <td>{t('monitor.db_database')}</td>
                        <td>{[_DIALECT_NAME[database.dialect] ?? database.dialect,
                              database.size_bytes != null && formatBytes(database.size_bytes)].filter(Boolean).join(' · ')}</td>
                        <td className="text-right">{verdict}</td>
                    </tr>
                    {Check_?.integrity === 'problem' && (
                        <tr>
                            <td className="text-danger" colSpan={3}>
                                {t('monitor.db_integrity_problem', { detail: Check_.integrity_detail ?? '' })}
                            </td>
                        </tr>
                    )}
                    <tr>
                        <td>{t('monitor.db_free')}</td>
                        <td colSpan={2}>
                            {!database.can_compact
                                ? <span className="dim">{t('monitor.db_self_compacting')}</span>
                                : database.free_bytes != null && (
                                    <>
                                        {t('monitor.db_free_value', { free: formatBytes(database.free_bytes), percent })}
                                        {database.compact_due && <span className="dim"> · {t('monitor.db_compact_tonight')}</span>}
                                    </>
                                )}
                        </td>
                    </tr>
                    {database.can_compact && (
                        <tr>
                            <td>{t('monitor.db_compacted')}</td>
                            <td colSpan={2}>
                                {Check_?.compacted_at
                                    ? t('monitor.db_compacted_value', { when: when(Check_.compacted_at), freed: formatBytes(Check_.reclaimed_bytes ?? 0) })
                                    : <span className="dim">{t('monitor.db_never_compacted')}</span>}
                                {Check_?.compact_error && (
                                    <div className="dim">{t('monitor.db_compact_failed', { message: Check_.compact_error })}</div>
                                )}
                            </td>
                        </tr>
                    )}
                    <tr>
                        <td>{t('monitor.db_checked')}</td>
                        <td colSpan={2}>
                            {Check_?.checked_at
                                ? when(Check_.checked_at)
                                : <span className="dim">{t('monitor.db_not_checked')}</span>}
                        </td>
                    </tr>
                </tbody>
            </table>
            {/* A table of its own, so the long values above do not take the
                width the names need. Headed as the device counts below are. */}
            {Check_?.tables?.length > 0 && (
                <table className="w-full font-md">
                    <thead>
                        <tr className="dim">
                            <th className="text-left fw-normal">{t('monitor.db_col_records')}</th>
                            <th className="text-right fw-normal">{t('monitor.db_col_rows')}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {Check_.tables.map(Table_ => (
                            <tr key={Table_.table}>
                                <td>{t(`monitor.db_table_${Table_.table}`)}</td>
                                <td className="text-right">{Table_.rows.toLocaleString()}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
        </>
    );
}
