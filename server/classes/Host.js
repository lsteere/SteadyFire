// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// HOST
// ============================================================================
// Power control for the machine this server runs on: reboot and shutdown.
//
// Mounted on App.Host. No initialize() — methods are called on demand.
//
// ★ THE ONE PLACE THIS SERVER RUNS A PRIVILEGED HOST COMMAND. There were
// already two private execAsync helpers shelling out to systemctl (Matter.js
// and SystemConfig.js); a third copy inside a command handler would have made
// "what can this process do as root?" a question you answer by grepping. It is
// answered by reading this file and the sudoers drop-in installed alongside it.
//
// Restarting the SERVER is deliberately not here. That is App.Config.restart(),
// which needs no privilege at all — it exits, and systemd relaunches it. Moving
// it here would have meant two ways to restart, which is the duplicate logic
// this file exists to prevent.
//
// What is NOT here either: `systemctl restart matterjs-server`. Per the
// protocol-adapter rule that lives in Matter.js, because the unit name is a
// Matter deployment detail and nothing agnostic should know it.
// ============================================================================

import { exec } from 'child_process';

import { log }    from '../../shared/Utils.js';
import { EVENTS } from '../../shared/Shared.js';

// Absolute paths, and the sudoers rule names these exact strings. A bare
// `systemctl` would resolve through PATH, which is the difference between a
// rule that grants one command and a rule that grants whatever a hijacked PATH
// resolves that name to.
const _SYSTEMCTL = '/usr/bin/systemctl';

/**
 * Every privileged command THIS class runs. Exported because the repair
 * instruction the UI shows when sudo says no has to be built from the same list
 * the code actually invokes — a hand-written hint that drifts from the code
 * tells the user to install a rule that does not fix anything, and they have no
 * way to tell. deploy/_lib.sh writes this rule at install time; the line the UI
 * prints is generated here and is the authoritative one.
 *
 * Protocol adapters declare their own (Matter's matterjs-server restart), and
 * sudoersRule() takes them as `extra` rather than listing them — a unit name
 * belonging to one protocol has no business in agnostic code.
 */
export const PRIVILEGED_COMMANDS = [
    `${_SYSTEMCTL} reboot`,
    `${_SYSTEMCTL} poweroff`,
];

export function sudoersRule(os_user, extra = []) {
    const user = os_user || '<your-user>';
    return `${user} ALL=(root) NOPASSWD: ${[...extra, ...PRIVILEGED_COMMANDS].join(', ')}`;
}

// Long enough for the command's own reply to reach the client before the socket
// dies with the box, short enough that nobody wonders if the tap registered.
// The same reason Config.restart() waits before exiting.
const _GRACE_MS = 500;

export class Host {
    constructor(App) {
        this.App = App;
    }

    // ========================================================================
    // PUBLIC API
    // ========================================================================

    /**
     * Reboot the machine. Comes back on its own.
     */
    async reboot(actor) {
        return this._power('reboot', actor);
    }

    /**
     * Power the machine off. Does NOT come back on its own — on a headless Pi
     * the only recovery is physically cycling the power. The client is
     * responsible for making that clear before it ever calls this.
     */
    async shutdown(actor) {
        return this._power('poweroff', actor);
    }

    // ========================================================================
    // PRIVATE
    // ========================================================================

    /**
     * Check permission, tell everyone, then fire.
     *
     * ★ The permission check happens BEFORE we return, not as a failure of the
     * command itself. If we fired and returned success, a missing sudoers rule
     * would surface as a house that stayed up after the user was told it was
     * going down — a silent no-op is the worst possible outcome for a power
     * button. `sudo -l` asks "may I run exactly this?" without running it.
     *
     * Nothing here shuts the server down by hand first. systemd stops our unit
     * as part of the transition, and Server.js's SIGTERM handler already runs
     * the full shutdown (flushing state, closing the database). Duplicating
     * that would mean two shutdown paths racing each other.
     */
    async _power(verb, actor) {
        const argv = `${_SYSTEMCTL} ${verb}`;
        const who  = actor?.email || actor?.user_id || 'unknown';

        await this._requirePermission(argv);

        // 'poweroff' is the systemd verb; 'shutdown' is the word the product
        // uses, and the wire event carries the product's word.
        const action = verb === 'poweroff' ? 'shutdown' : 'reboot';

        this.App.broadcastEvent(EVENTS.SYSTEM_GOING_DOWN, { action });
        log(this.App, 'WARN', 'Host', `Host ${action} requested by ${who}`);

        setTimeout(() => {
            this._exec(argv).catch(err => {
                // Only reachable if the command dies between the permission
                // check and here. Worth a log line: it is the case where the
                // user was told the box was going down and it did not.
                log(this.App, 'ERROR', 'Host', `Host ${action} FAILED to start`, err);
            });
        }, _GRACE_MS);

        return { success: true, action };
    }

    /**
     * Throw PERMISSION_DENIED unless sudoers allows this exact command.
     *
     * -n (non-interactive) is what makes this safe to call from a daemon: a
     * plain `sudo` with no rule would sit waiting on a password prompt that no
     * one can ever answer, and the client would hang instead of being told what
     * to fix. -l asks the policy without executing anything.
     *
     * The error CODE is the contract — the client matches on it to show the
     * one-time sudoers rule, the same way the Bluetooth adapter flow does.
     */
    async _requirePermission(argv) {
        try {
            await this._exec(`sudo -n -l ${argv}`);
        } catch {
            const err = new Error('PERMISSION_DENIED');
            err.code  = 'PERMISSION_DENIED';
            throw err;
        }
    }

    _exec(cmd) {
        return new Promise((resolve, reject) => {
            exec(cmd, (err, stdout, stderr) => {
                if (err) reject(new Error(stderr || err.message));
                else resolve(stdout);
            });
        });
    }
}
