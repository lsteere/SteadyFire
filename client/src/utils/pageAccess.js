// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageAccess.js
// ============================================================================
// May this user open this page? Pure and free of React, so the same answer is
// available to a page about to be pushed, to a stack restored from cache, and
// to every page still open after a live role downgrade.
// ============================================================================

import { COMMANDS, canRun, userCan, CAP } from '../../../shared/Shared.js';

// ---- Route guard ------------------------------------------------------------
// Central page → command requirement map, the navigation twin of the per-item
// menu gates. A page keyed to a command the user can't run (canRun over the
// policy-resolved allowed_commands list) can't be pushed, restored from a
// cached stack, or kept after a live role downgrade. Pages absent from the map
// are open to every signed-in user. UI-only — the server still rejects every
// command the page would send.
const PAGE_COMMAND = {
    commission:        COMMANDS.PAIRING_WITH_CODE,
    helper_install:    COMMANDS.BLUETOOTH_HELPER_PASS,
    container:         COMMANDS.GROUP_UPDATE,
    control:           COMMANDS.NODE_GET_CONTROL,
    properties:        COMMANDS.NODE_GET_DETAILS,
    location:          COMMANDS.LOCATION_UPDATE,
    routine:           COMMANDS.ROUTINE_UPDATE,
    routine_edit:      COMMANDS.ROUTINE_UPDATE,
    service_behaviors: COMMANDS.ROUTINE_GET_INVOKERS,
    watches:           COMMANDS.WATCH_GET_ALL,
    watch_edit:        COMMANDS.WATCH_GET_ALL,
    schedules:         COMMANDS.SCHEDULE_ALLOW_GET_ALL,
    schedule_edit:     COMMANDS.SCHEDULE_ALLOW_GET_ALL,
    curves:            COMMANDS.CURVE_GET_ALL,
    curve_edit:        COMMANDS.CURVE_GET_ALL,
    ranges:            COMMANDS.RANGE_GET_ALL,
    sounds:            COMMANDS.SOUND_ADD,
    range_edit:        COMMANDS.RANGE_CREATE,
    mode_edit:         COMMANDS.MODE_UPDATE,
    system_monitor:    COMMANDS.SYSTEM_STATUS,
    backup:            COMMANDS.SYSTEM_BACKUP_STATUS,
    network:           COMMANDS.SYSTEM_MESH_TOPOLOGY,
    server_config:     COMMANDS.SYSTEM_CONFIG_GET,
    matter_config:     COMMANDS.SYSTEM_CONFIG_GET,
    yolink_config:     COMMANDS.SYSTEM_CONFIG_GET,
    security_policy:   COMMANDS.AUTHZ_GET,
    device_catalog:    COMMANDS.CATALOG_GET,
    user_admin:        COMMANDS.USER_GET_ALL,
    user_edit:         COMMANDS.USER_GET_ALL,
};

// The same guard for pages that have NO command of their own to key on.
// Severity Colors is a developer tool that never talks to the server — it
// writes a local CSS trial and offers "Copy CSS" — so there is no command whose
// permission could stand in for it, and keying it to an unrelated dev command
// would be a coupling nobody could explain later. It reaches the same answer by
// asking the capability directly.
//
// ⚠ Do not use this where a command exists. A page guarded by the command it
// actually sends can never drift from what the server will accept; a page
// guarded by a capability can.
const PAGE_CAPABILITY = {
    severity_colors: CAP.DEV_TOOLS,
};

export function pageAllowed(user, descriptor) {
    const page = descriptor?.page;
    if (PAGE_CAPABILITY[page]) return userCan(user, PAGE_CAPABILITY[page]);
    return canRun(user, PAGE_COMMAND[page]);
}
