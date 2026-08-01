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

// A hung systemctl must not hang the request forever. reboot/poweroff enqueue
// and return in milliseconds, so this only ever fires when something is badly
// wrong — and if it does fire while the machine is in fact going down, a
// spurious error message is the harmless outcome.
const _EXEC_TIMEOUT_MS = 10000;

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
     * Check permission, run it, then answer.
     *
     * ★ NOTHING THAT CAN FAIL HAPPENS AFTER THE REPLY. Both halves of this were
     * learned the hard way, in one bug:
     *
     *   1. ONE `argv`, handed to both _sudoAllows() and _sudo(). The first cut
     *      probed `sudo -n -l <argv>` and then ran a BARE `<argv>`. The probe
     *      passed, and systemctl answered "Interactive authentication required"
     *      — polkit will not let an unprivileged process reboot a machine. A
     *      check that tests a different string than the one you run is not a
     *      check. The two prefixes now live in the two helpers below.
     *
     *   2. The command is AWAITED, not fired behind a timer. The failure above
     *      landed 500ms after the client had already been told the machine was
     *      going down, so it went into a log nobody reads while the page showed
     *      a reboot that never happened. Reboot and shutdown both silently
     *      no-opped and the only symptom was a machine that stayed up.
     *
     * The permission probe stays even though the command is now awaited: it
     * turns the most likely failure into a typed PERMISSION_DENIED with a repair
     * instruction, rather than a raw sudo message the user has to interpret.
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

        log(this.App, 'WARN', 'Host', `Host ${action} requested by ${who}`);

        // ★ AWAITED, not fired behind a timer. systemctl's reboot/poweroff/halt
        // are asynchronous by design — they return as soon as the job is
        // enqueued and leave systemd to stop units over the following seconds —
        // so waiting costs nothing and buys the only thing that matters here: a
        // failure arrives as an ordinary command error the user SEES.
        //
        // Firing this after the reply is what hid the polkit refusal. The reply
        // said "going down", the exec failed 500ms later into a log nobody
        // reads, and the page sat there claiming a reboot that never happened.
        // Anything that can fail must fail before we answer.
        await this._sudo(argv);

        this.App.broadcastEvent(EVENTS.SYSTEM_GOING_DOWN, { action });
        return { success: true, action };
    }

    /**
     * Throw PERMISSION_DENIED unless sudoers allows this exact command.
     *
     * The error CODE is the contract — the client matches on it to show the
     * one-time sudoers rule, the same way the Bluetooth adapter flow does.
     */
    async _requirePermission(argv) {
        try {
            await this._sudoAllows(argv);
        } catch {
            const err = new Error('PERMISSION_DENIED');
            err.code  = 'PERMISSION_DENIED';
            throw err;
        }
    }

    // Run a privileged command. -n (non-interactive) is what makes this safe to
    // call from a daemon: a plain `sudo` with no matching rule would sit waiting
    // on a password prompt nobody can answer, hanging the request instead of
    // failing it.
    _sudo(argv) {
        return this._exec(`sudo -n ${argv}`);
    }

    // Ask the sudoers policy about a command WITHOUT running it. Same argv, same
    // -n, one extra flag — that is the whole difference, and keeping the pair
    // adjacent is what makes a mismatch visible.
    _sudoAllows(argv) {
        return this._exec(`sudo -n -l ${argv}`);
    }

    _exec(cmd) {
        return new Promise((resolve, reject) => {
            exec(cmd, { timeout: _EXEC_TIMEOUT_MS }, (err, stdout, stderr) => {
                // stderr first: sudo and systemctl both put the useful sentence
                // there ("Interactive authentication required"), while err.message
                // is only the exit status.
                if (err) reject(new Error((stderr || '').trim() || err.message));
                else resolve(stdout);
            });
        });
    }
}
