// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// host/_setupCommand.js — the command an operator runs to opt in to an
// optional part of the machine (deploy/setup-*.sh)
// ============================================================================
// Some parts of the machine are opt-in and need root to set up once: bootable
// backups (setup-backup.sh), a Thread border router (setup-otbr.sh). The app
// cannot run them, so it shows the exact line to type, for THIS install.
//
// ★ THROUGH `current`, NOT THE RELEASE DIRECTORY THE CODE RUNS FROM, so the
// line still works after an update has moved on to a newer release. A dev
// checkout has no releases/ directory and gets its own deploy/.
// ============================================================================

import path              from 'node:path';
import { fileURLToPath } from 'node:url';

const _ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
    .replace(/\/releases\/[^/]+$/, '/current');

/**
 * @param {string} script  a file in deploy/, e.g. 'setup-otbr.sh'
 * @returns {string}       `sudo bash <install>/deploy/<script>`
 */
export function setupCommand(script) {
    return `sudo bash ${_ROOT}/deploy/${script}`;
}
