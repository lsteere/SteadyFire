// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardInProgress.jsx
// ============================================================================
// The "In progress" section on Home: every job the server is running that
// takes minutes and takes something away while it runs — a border router
// install, a Move all, a backup, an OS update, a device's firmware update
// (server/classes/monitor/Jobs.js, on SYSTEM_STATUS's 12-second poll).
//
// ★ RUNNING ONLY. A row goes when its job ends; how it ended is said on the
// card that owns it. Pairing keeps its own section, failures and all.
//
// ★ NO BUTTONS. Stop and Cancel stay on the owning card, so there is one set
// of controls to keep in step. A row opens that card, for whoever may open its
// page (the same route table as the System Monitor's icons); everyone else
// reads the text.
//
// ★ The start time is a clock time, not a running counter — Home has no
// minute tick, by decision (a timestamp already says how long).
//
// Returns null when nothing is running, so it costs nothing in the normal case.

import { useT } from '../context/I18nContext.jsx';
import { useUser } from '../context/UserContext.js';
import { formatTime } from '../utils/display.js';
import { hasSubsystemRoute } from '../utils/subsystemRoutes.js';
import { jobTitle, jobProgress } from '../utils/jobText.js';
import { ForwardIcon } from '../utils/Icons.jsx';

export default function InProgressSection({ jobs, onOpenSubsystem, onOpenCid }) {
    const { t } = useT();
    const { user, settings } = useUser();
    if (!jobs?.length) return null;

    const openerOf = (Row) => {
        if (Row.cid) return onOpenCid ? () => onOpenCid(Row.cid) : null;
        if (Row.subsystem && onOpenSubsystem && hasSubsystemRoute(Row.subsystem, user)) {
            return () => onOpenSubsystem(Row.subsystem);
        }
        return null;
    };

    return (
        <>
            <div className="grid-section-header font-lg row">
                <span>{t('jobs.section_title')}</span>
                <span className="count-badge">{jobs.length}</span>
            </div>
            <div className="card">
                {jobs.map((Row, i) => {
                    const open = openerOf(Row);
                    const progress = jobProgress(Row, t);
                    return (
                        <div key={`${Row.kind}.${Row.cid ?? i}`}
                             className={`drawer-item drawer-item--spread${open ? ' pointer' : ''}`}
                             onClick={open ?? undefined}>
                            <div className="col grow">
                                <span className="font-md">{jobTitle(Row, t)}</span>
                                {progress && <span className="font-sm">{progress}</span>}
                                <span className="font-xs dim">
                                    {Row.started_at && t('jobs.since', { time: formatTime(Row.started_at, settings) })}
                                    {Row.by && ` · ${t('jobs.started_by', { name: Row.by })}`}
                                </span>
                            </div>
                            {open && <span className="shrink-0"><ForwardIcon /></span>}
                        </div>
                    );
                })}
            </div>
        </>
    );
}
