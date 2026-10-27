// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// Install.js — which install a release belongs to, and whether this machine
// runs it
// ============================================================================
// Shared by the deploy scripts that act on the MACHINE from inside a release:
// SchemaCheck.js / SteppingStone.js (restart the service through a stepping
// stone) and Verify.js (bring the host into line with the release).
//
// ★★ serviceOwns is the guard on all of it. A release can be installed into a
// scratch prefix on a machine whose service belongs to another install — every
// release rehearsal does exactly that — and touching the machine from there
// rewrites or restarts the live install. Only the install the system service
// runs may act on the machine.
// ============================================================================

import fs            from 'node:fs';
import path          from 'node:path';
import { spawnSync } from 'node:child_process';
import { PREFIX, SERVICE_UNIT } from '../shared/Brand.js';

/**
 * The install root a release directory belongs to: <prefix>/releases/<version>
 * → <prefix>. Anything else (a checkout run in place) falls back to the default.
 */
export function prefixOf(release_dir) {
    const releases = path.dirname(release_dir);
    return path.basename(releases) === 'releases' ? path.dirname(releases) : PREFIX;
}

/** Does the system service run THIS install? Its working directory is <prefix>/current/server. */
export function serviceOwns(prefix) {
    try {
        const unit = fs.readFileSync(`/etc/systemd/system/${SERVICE_UNIT}`, 'utf8');
        const workdir = unit.match(/^WorkingDirectory=(.+)$/m)?.[1]?.trim();
        return !!workdir && fs.realpathSync(workdir) === fs.realpathSync(path.join(prefix, 'current', 'server'));
    } catch {
        return false;
    }
}

/** …and is it running now? */
export function serviceRuns(prefix) {
    return serviceOwns(prefix)
        && spawnSync('systemctl', ['is-active', '--quiet', SERVICE_UNIT]).status === 0;
}

/**
 * Run one line of shell against a release's deploy/_lib.sh, so a deploy step
 * written there has ONE implementation whoever calls it. $PREFIX is set for
 * the functions that read it; `args` arrive as $1, $2, … Output goes to the
 * terminal. True on success.
 */
export function runLib(release_dir, prefix, line, args = []) {
    return spawnSync('bash', ['-c', `set -e; . "$0"; PREFIX="$PREFIX_ARG"; ${line}`,
        path.join(release_dir, 'deploy', '_lib.sh'), ...args],
        { stdio: 'inherit', env: { ...process.env, PREFIX_ARG: prefix } }).status === 0;
}
