// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// useGettingStarted.js
// ============================================================================
// Which Getting Started cards Home shows this person now (drawn by
// cardGettingStarted.jsx).
//
// ★ NOTHING IS COMPULSORY, and no card waits for one the person may not want:
// smart devices and the Organizer stand side by side, and only the steps that
// need a device wait for one. Someone here for the Organizer alone can turn the
// first down and see nothing more about devices.
//
// ★ A STEP DONE IS NEVER TICKED OFF. Whether it is done is read from what
// exists — a protocol on, a device, a note, a second account — so a card goes
// by itself however the step was done, and can never disagree with the server.
//
// ★ WHAT IS STORED IS ONLY WHAT SOMEBODY TURNED DOWN: settings.getting_started
// is the list of dismissed cards, null once the guide is hidden, and absent on
// an account that was never offered it (UserService newAccountSettings). On
// the account, not the browser, so a card dismissed here is gone on the phone.
// ============================================================================

import { useState, useEffect } from 'react';
import { COMMANDS, canRun } from '../../../shared/Shared.js';
import { useUser }          from '../context/UserContext.js';
import { useOrganizer }     from '../context/OrganizerContext.jsx';
import { hasSubsystemRoute } from '../utils/subsystemRoutes.js';
import { pageAllowed }      from '../utils/pageAccess.js';
import { isSystemRoutine }  from '../utils/behavior.js';

/** The protocols this person can switch on, while none is on. Else []. */
export function protocolsToSetUp(settings, user) {
    const protocols = settings?.protocols ?? [];
    return protocols.some(P => P.on) ? [] : protocols.filter(P => hasSubsystemRoute(P.section, user));
}

/**
 * @returns {{ cards: string[], canFavorite: boolean, dismiss: (key) => void, hide: () => void }}
 *   canFavorite — is there anything yet the favorites heart could be tapped on
 */
export function useGettingStarted({ active, connected, devices, routines, watches, canAddDevice, send }) {
    const { user, settings, updateSetting } = useUser();
    const organizer = useOrganizer();

    const dismissed = settings?.getting_started;
    const offered   = Array.isArray(dismissed);
    const protocols = settings?.protocols ?? [];

    // A protocol's own devices: not the server's speakers, nor a group or kit.
    const hasDevice   = (devices  || []).some(d => protocols.some(P => P.protocol === d.protocol));
    const hasRoutine  = (routines || []).some(r => !isSystemRoutine(r));
    const hasWatch    = (watches  || []).length > 0;
    const hasNote     = organizer.visible.length > 0 || organizer.dates.length > 0;

    const askAccounts = offered && !dismissed.includes('invite') && (hasDevice || hasNote)
        && canRun(user, COMMANDS.USER_CREATE);
    // null until asked: a card that appears and goes again says nothing.
    const [alone, setAlone] = useState(null);
    useEffect(() => {
        if (!active || !connected || !askAccounts) return;
        // Asked on every return to Home, which is where inviting somebody ends.
        send(COMMANDS.USER_GET_ALL)
            .then(r => setAlone((r?.users ?? []).filter(u => u.role !== 'ai').length < 2))
            .catch(() => { /* the card waits for the next visit */ });
    }, [active, connected, askAccounts, send]);

    const ready = offered && Array.isArray(settings?.protocols) && organizer.hydrated;
    const wanted = !ready ? [] : [
        ['devices',   !hasDevice && protocolsToSetUp(settings, user).length > 0],
        ['organizer', organizer.create && !hasNote],
        ['add',       !hasDevice && canAddDevice],
        ['location',  protocols.some(P => P.on) && !settings.home_location_set && pageAllowed(user, { page: 'server_config' })],
        ['routines',  hasDevice && !(hasRoutine && hasWatch)
                      && canRun(user, COMMANDS.ROUTINE_CREATE) && canRun(user, COMMANDS.WATCH_CREATE)],
        ['invite',    askAccounts && alone === true],
    ];

    return {
        cards:       wanted.filter(([key, due]) => due && !dismissed.includes(key)).map(([key]) => key),
        canFavorite: hasDevice || hasRoutine || hasNote,
        dismiss:     key => updateSetting('getting_started', [...(dismissed ?? []), key]),
        hide:        ()  => updateSetting('getting_started', null),
    };
}
