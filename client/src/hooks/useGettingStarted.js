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
// ★ A CARD GOES WHEN ITS STEP IS DONE, OR WHEN IT IS DISMISSED — nothing else
// takes one away (user, 2026-12-19: not even having a device, for the Wi-Fi
// and Thread cards). Nothing is ticked off: whether a step is done is read from
// what exists — a protocol on, a network set up, a device, a note, a second
// account — so it can never disagree with the server. Where doing nothing is a
// fine answer (the default display settings, no holidays, no extra features),
// only Dismiss can say so.
//
// ★ PRACTICE IS THE ONE THAT LEAVES NOTHING TO READ: trying the gestures creates
// nothing, so finishing the page puts its card on the dismissed list
// (useFinishCard below).
//
// ★ "Add your first device" WAITS FOR A NETWORK TO PUT IT ON. A new device with
// nothing to join pairs over Bluetooth and then fails, which reads as a broken
// device. One shared from another app is already on the network and needs
// neither, so it has a card of its own from the start.
//
// ★ THE HELPER APP'S CARD IS THE PHONE'S: only on an Android phone, where the
// helper can run. No browser can say whether it is installed, so its step is
// done once it has connected from here (utils/helperApp.js). It waits for a
// network, as "Add your first device" does, but having a device does not take
// it away.
//
// ★ THE ORDER IS THE ORDER TO DO THEM IN (user, 2027-01-02): how the app is
// worked, what everything runs on, then the first device, then what to do with
// it, then the extras.
//
// ★ WHAT IS STORED IS ONLY WHAT SOMEBODY TURNED DOWN, or practiced:
// settings.getting_started is the list of dismissed cards, null once the guide is hidden, and absent on
// an account that was never offered it (UserService newAccountSettings). On
// the account, not the browser, so a card dismissed here is gone on the phone.
// The Getting Started switch in user settings sets it back to [] (every card
// offered again) or to null, as Hide all does.
// ============================================================================

import { useState, useEffect, useCallback } from 'react';
import { COMMANDS, canRun, anyFeatureChosen, DISPLAY_SETTINGS_DEFAULT } from '../../../shared/Shared.js';
import { useUser }          from '../context/UserContext.js';
import { useOrganizer }     from '../context/OrganizerContext.jsx';
import { hasSubsystemRoute } from '../utils/subsystemRoutes.js';
import { pageAllowed }      from '../utils/pageAccess.js';
import { isSystemRoutine }  from '../utils/behavior.js';
import { helperPossible, helperRemembered } from '../utils/helperApp.js';

/** The protocols this person can switch on, while none is on. Else []. */
export function protocolsToSetUp(settings, user) {
    const protocols = settings?.protocols ?? [];
    return protocols.some(P => P.on) ? [] : protocols.filter(P => hasSubsystemRoute(P.section, user));
}

/**
 * Put a finished card away, from the page that finished it. Does nothing on an
 * account that was never offered the guide, or has hidden it.
 * @returns {(key: string) => void}
 */
export function useFinishCard() {
    const { settings, updateSetting } = useUser();
    const dismissed = settings?.getting_started;
    return useCallback(key => {
        if (Array.isArray(dismissed) && !dismissed.includes(key)) updateSetting('getting_started', [...dismissed, key]);
    }, [dismissed, updateSetting]);
}

/**
 * @param {object[]|null} subsystems  SYSTEM_STATUS rows: whether the server has
 *                                    a speaker; null until known
 * @param {object[]|null} onboarding  SYSTEM_STATUS: the networks a new device can
 *                                    join and which are ready; null until known
 * @param {boolean}       helperOffered  can this server pair through the Android helper app
 * @returns {{ cards: string[], canFavorite: boolean, dismiss: (key) => void, hide: () => void }}
 *   canFavorite — is there anything yet the favorites heart could be tapped on
 */
export function useGettingStarted({ active, connected, devices, routines, watches, canAddDevice, helperOffered, subsystems, onboarding, send }) {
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

    const ownDisplay  = Object.entries(DISPLAY_SETTINGS_DEFAULT).some(([key, value]) => settings?.[key] !== value);
    const noSpeaker   = (subsystems || []).some(s => s.key === 'local_audio' && s.state === 'not_configured');
    const canConfigure = pageAllowed(user, { page: 'server_config' });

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
    const unready = kind => (onboarding ?? []).some(N => N.kind === kind && !N.ready && hasSubsystemRoute(N.subsystem, user));
    const networkReady = (onboarding ?? []).some(N => N.ready);
    const wanted = !ready ? [] : [
        // First: every card after it opens a page that is worked this way.
        ['practice',  true],
        ['settings',  !ownDisplay],
        // It brings the server's timezone with it, which reminders run on, so it
        // waits for no device.
        ['location',  !settings.home_location_set && canConfigure],
        ['devices',   !hasDevice && protocolsToSetUp(settings, user).length > 0],
        // What a device is for: above the cards about adding more of them.
        ['routines',  hasDevice && !(hasRoutine && hasWatch)
                      && canRun(user, COMMANDS.ROUTINE_CREATE) && canRun(user, COMMANDS.WATCH_CREATE)],
        // Above the networks: a shared device needs neither.
        ['share',     !hasDevice && canAddDevice && !!onboarding],
        ['wifi',      unready('wifi')],
        ['mesh',      unready('mesh')],
        ['add',       !hasDevice && canAddDevice && networkReady],
        ['helper',    networkReady && helperOffered && helperPossible(user) && !helperRemembered(user)],
        ['organizer', organizer.create && !hasNote],
        // Holidays show on Coming Up and the Organizer, and a schedule can skip
        // them: worth choosing once there is a device or a note.
        ['holidays',  (hasDevice || hasNote) && settings.holidays_on === false && canConfigure],
        ['invite',    askAccounts && alone === true],
        // Last, and only once there is a routine: a speaker is for a routine to
        // announce something on, and until then groups, kits and If / Else mean
        // nothing to anyone.
        ['audio',     hasRoutine && noSpeaker && canConfigure],
        ['features',  hasRoutine && !anyFeatureChosen(settings.features) && canConfigure],
    ];

    return {
        cards:       wanted.filter(([key, due]) => due && !dismissed.includes(key)).map(([key]) => key),
        canFavorite: hasDevice || hasRoutine || hasNote,
        dismiss:     key => updateSetting('getting_started', [...(dismissed ?? []), key]),
        hide:        ()  => updateSetting('getting_started', null),
    };
}
