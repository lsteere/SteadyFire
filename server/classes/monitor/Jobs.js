// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// JOBS — what is running now that takes minutes, for Home's In progress
// ============================================================================
// Rides on SYSTEM_STATUS as `jobs`, which Home already polls every 12 s, so a
// long job needs no event of its own to be seen there. Each source answers for
// itself, in ONE row shape:
//
//   kind        border_router_install | move_all | backup | os_update | firmware
//   started_at  when it began
//   by          who started it, when a person did; else null
//   subsystem   where tapping it goes (client/src/utils/subsystemRoutes.js), or
//   cid         a device, whose page it opens
//   …           the kind's own progress: stage, step/steps, done/total, …
//
// ★ RUNNING ONLY. A row goes when its job ends; how it ended stays where it
// already lives (the Thread card, System Maintenance, notices). Pairing has
// its own section on Home, failures and all, and is not here.
//
// The sources: App.BorderRouterInstall, App.Backup, App.OsUpdates,
// App.Firmware, and each protocol adapter's jobs() (Move all), so nothing
// protocol-specific is named here.
// ============================================================================

import { cidName } from '../../../shared/Utils.js';

export async function runningJobs(app) {
    const Rows_ = [
        await app.BorderRouterInstall?.job(),
        app.Backup?.job(),
        app.OsUpdates?.job(),
        ...(app.Firmware?.jobs() ?? []),
        ...(app.Adapters ?? []).flatMap(Adapter => Adapter.jobs()),
    ].filter(Boolean);

    for (const Row of Rows_) {
        if (Row.cid)     Row.name         = await cidName(app, Row.cid);
        if (Row.current) Row.current_name = await cidName(app, Row.current);
    }
    return Rows_.sort((a, b) => String(a.started_at ?? '').localeCompare(String(b.started_at ?? '')));
}
