// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// subsystemRoutes.js — where a System Monitor subsystem icon goes when tapped
// ============================================================================
// ★ ONE TABLE, BECAUSE "IS IT TAPPABLE" AND "WHERE DOES IT GO" ARE ONE FACT.
// They used to be two: the strip carried a `link: true` flag per subsystem and
// App.jsx carried a switch of destinations, and a subsystem was only actually
// reachable if somebody remembered to edit both. Two of the eight didn't get
// that — `local_audio` was flagged tappable with no app-level destination, so it
// worked on System Settings (which then intercepted its own sections) and did nothing at
// all from Home; `email` had neither, so its icon was inert everywhere. Neither
// is a typo anybody could see at the edit site, which is why the flag is now
// DERIVED from this table (`hasSubsystemRoute`) and cannot disagree with it.
//
// Adding a destination for a subsystem is adding a row here, and nothing else.
//
// A row is almost what `pushPage` takes (subsystemRoute makes it one):
//   page  — the page key App.jsx pushes
//   focus — the section within it to scroll to and expand, where the page has
//           sections. Deep-link tokens, read by useFocusTarget. An instruction
//           for arriving, so it travels as the descriptor's `once` and is not
//           replayed by a reload (useNavStack.js).
//   run   — a command the user must also be able to run, for a section that
//           hides itself on a page the user CAN open (Backup on the Monitor,
//           which is open to `read`). Stripped before the row reaches pushPage.
//
// ⚠ A SUBSYSTEM WITH NOWHERE TO GO BELONGS IN `_NO_ROUTE`, NOT LEFT OUT. Network
// and Database are diagnostics with no page to configure them, and that is a
// decision rather than an omission — recording it is what lets the test assert
// that every subsystem the server can report has been considered here, which is
// the check that would have caught `email` on the day it was added.

import { COMMANDS, canRun } from '../../../shared/Shared.js';
import { pageAllowed } from './pageAccess.js';

/** Subsystem key → the page tapping its icon opens. */
export const SUBSYSTEM_ROUTE = {
    bluetooth:     { page: 'server_config', focus: 'bluetooth' },
    matter:        { page: 'matter_config' },
    border_router: { page: 'matter_config', focus: 'thread' },
    yolink:        { page: 'yolink_config' },
    // A missing speaker is repaired where speakers are configured: either plug
    // it back in, or take the entry out. Both happen on the Audio Devices card.
    local_audio:   { page: 'server_config', focus: 'audio' },
    // Grey here means "never installed", and the card is where the install is
    // explained — so this icon is most often tapped by somebody who has just
    // discovered the server cannot speak and wants to know what to do about it.
    tts:           { page: 'server_config', focus: 'tts' },
    // Not configured is the normal state on a fresh install, so this icon is
    // most often tapped by somebody who wants to set SMTP up for the first time.
    email:         { page: 'server_config', focus: 'email' },
    // Every remote-access reason — refused, a missing DNS record, a certificate
    // not renewing, a rename to accept — is shown and acted on on its card.
    remote_access: { page: 'server_config', focus: 'remote_access' },
    // Every backup reason (overdue, failing, disk missing) is explained, and
    // repaired, on the Backup card — which hides itself from `read` users on a
    // page they can otherwise open, hence `run`.
    backup:        { page: 'system_monitor', focus: 'backup', run: COMMANDS.SYSTEM_BACKUP_STATUS },
    // Timed and explained — a failure, a restart still needed — on its card
    // below Backup's, which hides itself from `read` users the same way.
    os_updates:    { page: 'system_monitor', focus: 'os_updates', run: COMMANDS.SYSTEM_OS_UPDATES_STATUS },
    // Not a subsystem of the Monitor's: Home's In progress row for an update
    // in progress, which its card on System Maintenance follows step by step.
    server_update: { page: 'system_monitor', focus: 'server_update', run: COMMANDS.SYSTEM_SERVER_UPDATE_STATUS },
    // Not subsystems either: what a notice is about (cardNotifications.jsx). A
    // notice about several devices at once opens the list of what is offline.
    firmware:       { page: 'system_monitor', focus: 'firmware', run: COMMANDS.SYSTEM_STATUS },
    service_status: { page: 'system_monitor', focus: 'service_status', run: COMMANDS.SYSTEM_STATUS },
    // The server as a whole: a notice about a part of it with no place of its
    // own (the network, the database, a fault).
    system:        { page: 'system_monitor', run: COMMANDS.SYSTEM_STATUS },
    // This machine's figures live on the Monitor's System card, its first.
    memory:        { page: 'system_monitor', run: COMMANDS.SYSTEM_STATUS },
    disk:          { page: 'system_monitor', run: COMMANDS.SYSTEM_STATUS },
    temperature:   { page: 'system_monitor', run: COMMANDS.SYSTEM_STATUS },
};

/**
 * Subsystems that deliberately have no destination.
 *
 * Both are measurements rather than settings — a gateway ping and a database
 * connection — so there is no page that could act on a tap. Listed rather than
 * omitted so the distinction is stated once, here, and can be checked.
 */
export const _NO_ROUTE = ['network', 'database'];

/** Where this subsystem's icon goes, or null if it goes nowhere. */
export function subsystemRoute(key) {
    const Route_ = SUBSYSTEM_ROUTE[key];
    if (!Route_) return null;
    const { run, focus, ...descriptor } = Route_;
    return focus ? { ...descriptor, once: { focus } } : descriptor;
}

/**
 * Should this subsystem's icon be tappable for this user?
 *
 * ★ Asks pageAccess too. The Monitor is open to `read`, but most of these
 * destinations are admin pages, and pushPage silently refuses a page the user
 * cannot open — so without the second half the icon looks live and does nothing,
 * which is the exact failure this table exists to prevent.
 */
export function hasSubsystemRoute(key, user) {
    const Route_ = SUBSYSTEM_ROUTE[key];
    return !!Route_ && pageAllowed(user, Route_) && (!Route_.run || canRun(user, Route_.run));
}
