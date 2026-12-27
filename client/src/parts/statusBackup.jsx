// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// statusBackup.jsx — how backups are going, in words
// ============================================================================
//   BackupStatusLines — what is wrong, the last good backup and the next one.
//                       The Backup page's Status and the card on System
//                       Maintenance both draw it, so they cannot disagree.
//   BackupRuns        — past runs, one line each: all of them on the page, one
//                       disk's own on its sheet.
//
// What counts as wrong is the server's to say (App.Backup.health): `gaps` holds
// the codes the Backup icon is judged by.
// ============================================================================

import { useUser } from '../context/UserContext.js';
import { useT }    from '../context/I18nContext.jsx';
import { formatDateTime } from '../utils/display.js';

// Said by a line of their own here, with the disk or the reason in it.
const _SAID_BELOW = new Set(['backup_last_failed', 'backup_disk_missing', 'backup_restored']);

function duration(ms, t) {
    const s = Math.round((ms ?? 0) / 1000);
    return s < 60
        ? t('serverconfig.backup_duration_s', { s })
        : t('serverconfig.backup_duration_ms', { m: Math.floor(s / 60), s: s % 60 });
}

// [{ text, tone }], the most pressing first.
function statusLines(Status_, t, settings) {
    const when = at => formatDateTime(at, settings);
    const { disks: Disks_ } = Status_;

    if (!Status_.supported)    return [{ text: t('serverconfig.backup_not_pi') }];
    if (!Status_.db_supported) return [{ text: t('serverconfig.backup_db_unsupported') }];
    if (Status_.setting_up)    return [{ text: t('serverconfig.backup_setting_up'), tone: 'text-warning' }];
    if (!Disks_.length)        return [{ text: t('serverconfig.backup_not_set_up') }];
    if (Status_.restored)      return [{ text: `⚠ ${t('serverconfig.backup_restored')}`, tone: 'text-warning' }];
    if (Status_.running) {
        const disk = Disks_.find(Disk => Disk.in_use)?.name;
        return [
            { text: t(`serverconfig.backup_stage_${Status_.stage}`), tone: 'text-warning' },
            { text: disk
                ? t('serverconfig.backup_started_to', { when: when(Status_.started_at), disk })
                : t('serverconfig.backup_started',    { when: when(Status_.started_at) }) },
        ];
    }

    const lines = [];
    const wrong = text => lines.push({ text: `⚠ ${text}`, tone: 'text-danger' });

    if (!Disks_.some(Disk => Disk.plugged_in)) {
        wrong(t(Disks_.length > 1 ? 'serverconfig.backup_none_plugged_in' : 'serverconfig.backup_not_plugged_in'));
    }
    for (const gap of Status_.gaps ?? []) {
        if (!_SAID_BELOW.has(gap)) wrong(t(`monitor.gap_${gap}`));
    }
    // A missed run is named by when it was DUE: its row is stamped when the miss
    // was noticed, at startup (Backup._noteMissed).
    const Last_ = Status_.history?.[0];
    if (Last_ && !Last_.ok) {
        wrong(Last_.due_at
            ? t('serverconfig.backup_last_missed', { when: when(Last_.due_at) })
            : t('serverconfig.backup_last_failed', {
                when: when(Last_.at),
                message: [Disks_.length > 1 && Last_.disk, Last_.message].filter(Boolean).join(': '),
            }));
    }

    const last_good_at = Status_.last_good_at;
    lines.push({ text: last_good_at
        ? t('serverconfig.backup_last_good_to', {
            when: when(last_good_at),
            disk: Disks_.find(Disk => Disk.last_good_at === last_good_at)?.name ?? '',
        })
        : t('serverconfig.backup_never') });

    if (Status_.next_at) {
        lines.push({ text: Status_.next_disk
            ? t('serverconfig.backup_next_to', { when: when(Status_.next_at), disk: Status_.next_disk })
            : t('serverconfig.backup_next',    { when: when(Status_.next_at) }) });
    } else if (Status_.time_spec?.days?.length === 0) {
        lines.push({ text: t('serverconfig.backup_next_paused') });
    }
    return lines;
}

export default function BackupStatusLines({ status }) {
    const { t }        = useT();
    const { settings } = useUser();
    if (!status) return null;
    return (
        <div className="col gap-xs">
            {statusLines(status, t, settings).map(Line => (
                <span key={Line.text} className={`font-md ${Line.tone ?? ''}`}>{Line.text}</span>
            ))}
        </div>
    );
}

/** `named` — say which disk each run went to. A mark, no word: ✗ has its reason. */
export function BackupRuns({ runs, named = false }) {
    const { t }        = useT();
    const { settings } = useUser();
    return (
        <div className="col gap-xs">
            {runs.map(Row => (
                <span key={Row.at} className="font-md">
                    {formatDateTime(Row.due_at ?? Row.at, settings)}
                    {Row.due_at ? ` — ${t('serverconfig.backup_row_missed')}` : <>
                        {named && Row.disk && ` — ${Row.disk}`}
                        {Row.ok ? ' ✓' : ' ✗'}
                        {Row.duration_ms != null && <span className="dim">{` (${duration(Row.duration_ms, t)})`}</span>}
                        {!Row.ok && Row.message && <span className="dim">{`: ${Row.message}`}</span>}
                    </>}
                </span>
            ))}
        </div>
    );
}
