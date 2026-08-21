// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _gate.jsx
// ============================================================================
// Declarative command gate — renders children only when the signed-in user is
// allowed to run the given command (canRun over user.allowed_commands, the
// policy-resolved list the server sends with the user object).
//
//   <Gate run={COMMANDS.WATCH_GET_ALL}> ...watch UI... </Gate>
//
// UI-only: the server re-checks the command on every request. Use canRun()
// directly where a boolean is needed instead of wrapped markup.

import { useUser } from '../context/UserContext.js';
import { canRun }  from '../../../shared/Shared.js';

export default function Gate({ run, children }) {
    const { user } = useUser();
    return canRun(user, run) ? children : null;
}
