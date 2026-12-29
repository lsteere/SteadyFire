// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// HOST
// ============================================================================
// Power control for the machine this server runs on (reboot and shutdown),
// the root half of a bootable backup (deploy/backup-clone.sh) and starting its
// one-time setup (deploy/setup-backup.sh), starting an
// operating-system update run (deploy/os-update.sh), starting the Thread
// border router's install (deploy/setup-otbr.sh), listing the WiFi
// networks it hears, asking NetworkManager to reconnect a WiFi adapter it has
// given up on, restarting one that has gone deaf while still connected, and
// switching the Bluetooth radio back on when rfkill has it off.
//
// Mounted on App.Host. No initialize() — methods are called on demand.
//
// ★ THE ONE PLACE THIS SERVER RUNS A PRIVILEGED HOST COMMAND. There were
// already two private execAsync helpers shelling out to systemctl (MatterAdapter.js
// and SystemConfig.js); a third copy inside a command handler would have made
// "what can this process do as root?" a question you answer by grepping. It is
// answered by reading this file and the sudoers drop-in installed alongside it.
//
// Restarting the SERVER is deliberately not here. That is App.Config.restart(),
// which needs no privilege at all — it exits, and systemd relaunches it. Moving
// it here would have meant two ways to restart, which is the duplicate logic
// this file exists to prevent.
//
// A protocol adapter that needs a privileged command names it and runs it through
// runPrivileged(), because a unit name belonging to one protocol has no business here.
// ============================================================================

import { exec, spawn } from 'child_process';
import fs              from 'fs';
import path            from 'path';
import { fileURLToPath } from 'url';

import { log }    from '../../../shared/Utils.js';
import { SLUG }   from '../../../shared/Brand.js';
import { unitProperty } from './Systemd.js';

// Absolute paths, and the sudoers rule names these exact strings. A bare
// `systemctl` would resolve through PATH, which is the difference between a
// rule that grants one command and a rule that grants whatever a hijacked PATH
// resolves that name to.
const _SYSTEMCTL = '/usr/bin/systemctl';
const _NMCLI     = '/usr/bin/nmcli';
const _RFKILL    = '/usr/sbin/rfkill';
const _BT_UNBLOCK = `${_RFKILL} unblock bluetooth`;
const _IP        = '/usr/sbin/ip';

// Between taking a WiFi adapter down and bringing it back up — long enough for
// wpa_supplicant and NetworkManager to see it go, so they start the connection
// over from scratch when it returns.
const _WIFI_RESTART_PAUSE_MS = 2000;

// A WiFi scan, waited for: `--rescan yes` returns once the scan is done (3 s on
// the dev Pi), where `device wifi rescan` returns as soon as it is asked. Its
// own output is discarded and the list read after it by _WIFI_LIST, so the one
// thing root is granted has no field list in it — a comma in a sudoers command
// is a separator unless escaped, and an escaped copy here would be a string the
// rule and the code could disagree about.
const _WIFI_SCAN            = `${_NMCLI} device wifi list --rescan yes`;
const _WIFI_SCAN_TIMEOUT_MS = 20000;
const _WIFI_LIST            = `${_NMCLI} -t -f IN-USE,SSID,SIGNAL,FREQ device wifi list --rescan no`;

// A network interface name as the kernel allows it (IFNAMSIZ is 16 with the
// NUL). Checked before a name read from nmcli is put on a command line.
const _IFACE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,14}$/;

// Installed root-owned by deploy/setup-backup.sh — OPT-IN, so it is absent on
// most boxes — with its OWN sudoers file granting it with ANY arguments (the
// script validates its own). Not in privilegedCommands for that reason: the
// main rule would be offering a permission for a tool that is not there.
const _BACKUP = `/usr/local/sbin/${SLUG}-backup`;

// Setting that tool up from the Backup page, through the copy and unit
// deploy/_lib.sh ensure_backup_setup puts in place on a Raspberry Pi. The OS
// update's shape: the server only STARTS the unit and reads what the script
// writes when it ends.
const _BACKUP_SETUP_UNIT   = `${SLUG}-backup-setup.service`;
const _BACKUP_SETUP_START  = `${_SYSTEMCTL} --no-block start ${_BACKUP_SETUP_UNIT}`;
const _BACKUP_SETUP_STATUS = `/var/lib/${SLUG}/backup-setup.json`;

// How long each backup phase may run before it is called hung. A first copy of
// a large system to a slow card is the long one; the rest are bounded by what
// they do (measured on the dev Pi: first copy 6.5 min, live 43 s, settle 2 s,
// verify 7 s), with room for a slow disk.
const _BACKUP_TIMEOUT_MS = {
    probe:  60_000,
    mark:   60_000,
    first:  2 * 60 * 60_000,
    live:   60 * 60_000,
    settle: 5 * 60_000,
    verify: 15 * 60_000,
};

// The operating system's updates (deploy/os-update.sh), installed root-owned
// with its unit by deploy/_lib.sh ensure_os_updates on a machine with apt. The
// server is granted only STARTING that unit — never apt, whose maintainer
// scripts would make that grant root — and reads the result the script writes.
// ★ A UNIT, NEVER A CHILD: needrestart may restart this server in the middle of
// a run, and a child of the server would die with it, dpkg and all.
const _OS_UPDATE        = `/usr/local/sbin/${SLUG}-os-update`;
const _OS_UPDATE_UNIT   = `${SLUG}-os-update.service`;
const _OS_UPDATE_START  = `${_SYSTEMCTL} --no-block start ${_OS_UPDATE_UNIT}`;
const _OS_UPDATE_STATUS = `/var/lib/${SLUG}/os-update.json`;

// Installing the latest release from System Maintenance, and going back by
// itself when it does not work (deploy/server-update.sh, put in place by
// deploy/_lib.sh ensure_update_tool). The OS update's shape: the server writes
// its request, STARTS the unit and follows the status file. A unit and never a
// child, for a stronger reason than the OS update's: the run stops this server.
const _SERVER_UPDATE_UNIT    = `${SLUG}-update.service`;
const _SERVER_UPDATE_START   = `${_SYSTEMCTL} --no-block start ${_SERVER_UPDATE_UNIT}`;
const _SERVER_UPDATE_DIR     = `/var/lib/${SLUG}/update`;
const _SERVER_UPDATE_STATUS  = `${_SERVER_UPDATE_DIR}/status.json`;
const _SERVER_UPDATE_FAILURE = `${_SERVER_UPDATE_DIR}/last-failure.log`;

// Installing the Thread border router (deploy/setup-otbr.sh), from the copy and
// unit deploy/_lib.sh ensure_otbr_install puts in place on every machine with
// systemd. The OS update's shape: the server only STARTS the unit and reads
// the status file the script writes (host/BorderRouterInstall.js follows it).
// The update unit runs the same script with --update (a border router
// we installed, nothing changed but its programs, or one built by hand that a
// person switches to ours); both write the one status file.
const _OTBR_INSTALL_UNIT   = `${SLUG}-otbr-install.service`;
const _OTBR_INSTALL_START  = `${_SYSTEMCTL} --no-block start ${_OTBR_INSTALL_UNIT}`;
const _OTBR_UPDATE_UNIT    = `${SLUG}-otbr-update.service`;
const _OTBR_UPDATE_START   = `${_SYSTEMCTL} --no-block start ${_OTBR_UPDATE_UNIT}`;
const _OTBR_INSTALL_STATUS = `/var/lib/${SLUG}/otbr-install.json`;
// What the script leaves to say a border router is ours: the version
// it installed, or (before 0.17) the commit it compiled. World-readable.
const _OTBR_VERSION_FILE   = `/var/lib/${SLUG}/otbr-version`;
const _OTBR_BUILT_REF_FILE = `/var/lib/${SLUG}/otbr-built-ref`;
// Where every build installs the agent, ours and upstream's own alike.
const _OTBR_AGENT          = '/usr/sbin/otbr-agent';
// The version this release installs: its own deploy/otbr-release.
const _OTBR_PIN_FILE       = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../deploy/otbr-release');

/**
 * Every privileged command THIS class runs. Exported because the repair
 * instruction the UI shows when sudo says no has to be built from the same list
 * the code actually invokes — a hand-written hint that drifts from the code
 * tells the user to install a rule that does not fix anything, and they have no
 * way to tell. deploy/_lib.sh writes this rule at install time; the line the UI
 * prints is generated here and is the authoritative one.
 *
 * Protocol adapters declare their own, and
 * sudoersRule() takes them as `extra` rather than listing them — a unit name
 * belonging to one protocol has no business in agnostic code.
 */
// ★ THE WIFI ENTRIES NAME THIS MACHINE'S ADAPTERS. They used to end in `*`,
// and in sudoers a `*` matches spaces too: `ip link set * down` allowed any
// arguments at all in the middle. An adapter plugged in later is refused until
// the rule is written again, which every update does (deploy/_lib.sh).
// What nmcli's grants is one verb: connect a device, with the network and
// secret NetworkManager already holds. It cannot read a password, change a
// connection or create one. `--wait 0` returns as soon as the request is
// queued — whether it worked is seen on the next health check, not assumed.
// The rfkill entry unblocks every Bluetooth radio rather than one by number:
// the numbers move (see Bluetooth.findAdapter), and a rule naming one would be
// granting the wrong radio after the next reboot.
// The two `ip link` entries are not a widening: the server already holds CAP_NET_ADMIN for Bluetooth (its
// unit grants it), which is all `ip link` needs. They go through sudo anyway
// so that every command that changes the host is in this one list.
// The WiFi scan entry (_WIFI_SCAN) takes no wildcard: it scans, and lists what
// it heard, which carries no secret. Root only because polkit lets nobody but a
// logged-in person ask for a scan (listWifiNetworks).
// The OS update entry starts one named unit and nothing else (startOsUpdate);
// so does the server update's (startServerUpdate), which installs only GitHub's
// latest release — nothing the server writes chooses what it installs.
// The backup setup's (startBackupSetup) installs the disk-erasing backup tool and
// its own rule, so on a Pi this entry is what stands between this account and
// that tool. Accepted (user, 2026-12-20): the tool refuses the running disks.
export function privilegedCommands() {
    return [
        `${_SYSTEMCTL} reboot`,
        `${_SYSTEMCTL} poweroff`,
        _OS_UPDATE_START,
        _SERVER_UPDATE_START,
        _OTBR_INSTALL_START,
        _OTBR_UPDATE_START,
        _BACKUP_SETUP_START,
        _WIFI_SCAN,
        _BT_UNBLOCK,
        ..._wifiAdapters().flatMap(device => [
            `${_NMCLI} --wait 0 device connect ${device}`,
            `${_IP} link set ${device} down`,
            `${_IP} link set ${device} up`,
        ]),
    ];
}

// The same question deploy/_lib.sh's install_sudoers asks.
function _wifiAdapters() {
    const dir = '/sys/class/net';
    try {
        return fs.readdirSync(dir).filter(name => _IFACE.test(name)
            && ['phy80211', 'wireless'].some(mark => fs.existsSync(`${dir}/${name}/${mark}`)));
    } catch {
        return [];
    }
}

export function sudoersRule(os_user, extra = []) {
    const user = os_user || '<your-user>';
    return `${user} ALL=(root) NOPASSWD: ${[...extra, ...privilegedCommands()].join(', ')}`;
}

// A hung systemctl must not hang the request forever. reboot/poweroff enqueue
// and return in milliseconds, so this only ever fires when something is badly
// wrong — and if it does fire while the machine is in fact going down, a
// spurious error message is the harmless outcome.
const _EXEC_TIMEOUT_MS = 10000;

// The error CODE is the contract — the client matches on it to show the
// one-time sudoers rule, the same way the Bluetooth adapter flow does.
function _permissionDenied() {
    const err = new Error('PERMISSION_DENIED');
    err.code  = 'PERMISSION_DENIED';
    return err;
}

// What a root script of ours last wrote about its run, or null when it never
// has or it cannot be read. Unprivileged: each writes its file world-readable.
async function _readStatus(file) {
    try {
        return JSON.parse(await fs.promises.readFile(file, 'utf8'));
    } catch {
        return null;
    }
}

// sudo refused rather than the command failing: everything printed is sudo's
// own. Every line, because a warning such as "sudo: unable to resolve host" can
// come before a command's real error. The prefix is not translated, the sentence
// after it is.
function _isSudoRefusal(message) {
    return message.trim().split('\n').every(line => line.startsWith('sudo:'));
}

// One line of `nmcli -t` output split into its fields. nmcli escapes a ':' or
// '\' inside a value with a backslash, and a network name may hold either, so
// a plain split(':') would cut "Cafe:Guest" in two.
function _splitTerse(line) {
    const fields = [''];
    for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (c === '\\' && i + 1 < line.length) fields[fields.length - 1] += line[++i];
        else if (c === ':')                     fields.push('');
        else                                    fields[fields.length - 1] += c;
    }
    return fields;
}

export class Host {
    constructor(App) {
        this.App = App;
    }

    // ========================================================================
    // PUBLIC API
    // ========================================================================

    /**
     * Reboot the machine. Comes back on its own.
     *
     * @param {object} actor
     * @param {object} [by]  actingPerson(), when a person asked
     */
    async reboot(actor, by = null) {
        return this._power('reboot', actor, by);
    }

    /**
     * Power the machine off. Does NOT come back on its own — on a headless Pi
     * the only recovery is physically cycling the power. The client is
     * responsible for making that clear before it ever calls this.
     */
    async shutdown(actor, by = null) {
        return this._power('poweroff', actor, by);
    }

    /**
     * Run one phase of the backup script as root and return what it reported.
     *
     *   { ok, code, message, stage, host, disks[], adopted, checks[] }
     *
     * A RESULT fail is RETURNED, not thrown: it is the script answering ("not
     * attached", "too small"), and App.Backup decides what that means. Only a
     * failure to get an answer throws — permission refused, a hang past the
     * phase's limit, or a script that ended without a RESULT line.
     *
     * Spawned with an argument ARRAY and no shell, so nothing in a path or a
     * disk label is ever interpreted. Lines that are not the script's protocol
     * are rpi-clone talking: they go to the debug log and nowhere else.
     *
     * @param {string}   phase     probe | mark | first | live | settle | verify
     * @param {string[]} args
     * @param {Function} [onStage] called with each STAGE name as it starts
     */
    async backup(phase, args = [], onStage = null) {
        // Asked first: sudo refuses a command that does not exist exactly as it
        // refuses one it may not run, and "not allowed" sent people to fix a
        // permission for a tool that was never installed.
        if (!this.backupInstalled()) {
            const err = new Error('BACKUP_NOT_SET_UP');
            err.code  = 'BACKUP_NOT_SET_UP';
            throw err;
        }
        await this._requirePermission(`${_BACKUP} ${phase}`);

        const Report_ = { ok: false, code: null, message: '', stage: null,
                          host: null, disks: [], adopted: null, checks: [] };
        let got_result = false;

        const take = (line) => {
            const [word] = line.split(' ', 1);
            const rest = line.slice(word.length + 1);
            if (word === 'STAGE') {
                Report_.stage = rest;
                onStage?.(rest);
            } else if (word === 'RESULT') {
                const [verdict, code, ...words] = rest.split(' ');
                Object.assign(Report_, { ok: verdict === 'ok', code, message: words.join(' ').trim() });
                got_result = true;
            } else if (word === 'ADOPTED') {
                Report_.adopted = rest.trim();
            } else if (word === 'CHECK') {
                const [name, verdict, ...words] = rest.split(' ');
                Report_.checks.push({ name, ok: verdict === 'ok', detail: words.join(' ') });
            } else if (line.startsWith('HOST\t')) {
                const [, kind, needed, tools] = line.split('\t');
                Report_.host = { pi: kind === 'pi', needed_bytes: Number(needed), tools_ready: tools === 'ready' };
            } else if (line.startsWith('DISK\t')) {
                const [, dev, size, tran, serial, ptuuid, model, verdict, print, contents, labels] = line.split('\t');
                Report_.disks.push({ dev, size: Number(size), tran, serial, ptuuid, model, verdict, print, contents, labels });
            } else if (line.trim()) {
                log(this.App, 'DEBUG', 'Host.backup', `${phase}: ${line}`);
            }
        };

        await new Promise((resolve, reject) => {
            const Child = spawn('sudo', ['-n', _BACKUP, phase, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
            let pending = '';
            let stderr  = '';
            const timer = setTimeout(() => {
                Child.kill('SIGTERM');
                reject(new Error(`Backup ${phase} did not finish within ${_BACKUP_TIMEOUT_MS[phase] / 60_000} minutes`));
            }, _BACKUP_TIMEOUT_MS[phase] ?? 60_000);

            Child.stdout.on('data', chunk => {
                pending += chunk;
                const lines = pending.split('\n');
                pending = lines.pop();
                lines.forEach(take);
            });
            Child.stderr.on('data', chunk => { stderr += chunk; });
            Child.on('error', err => { clearTimeout(timer); reject(err); });
            Child.on('close', () => {
                clearTimeout(timer);
                if (pending) take(pending);
                if (!got_result) {
                    reject(_isSudoRefusal(stderr)
                        ? _permissionDenied()
                        : new Error(`Backup ${phase} ended without a result${stderr.trim() ? `: ${stderr.trim()}` : ''}`));
                } else {
                    resolve();
                }
            });
        });
        return Report_;
    }

    /** Has setup-backup.sh been run, from the app or a shell? The tool's presence is the opt-in. */
    backupInstalled() {
        return fs.existsSync(_BACKUP);
    }

    /**
     * Can this machine do bootable backups at all? Only a Raspberry Pi whose
     * boot partition mounts at /boot/firmware.
     *
     * ★ The FOLDER, not the config.txt in it that the root scripts look for
     * (deploy/backup-clone.sh, deploy/_lib.sh is_raspberry_pi). Setting up a
     * backup disk unmounts the partition for minutes, and it can come back
     * readable by root alone; either way a Pi read as "not a Raspberry Pi"
     * (found on tst, 2026-12-21).
     */
    backupSupported() {
        try {
            return fs.existsSync('/boot/firmware')
                && fs.readFileSync('/proc/device-tree/model', 'utf8').startsWith('Raspberry Pi');
        } catch {
            return false;
        }
    }

    /** Is the unit that sets the backup tool up in place? */
    backupSetupAvailable() {
        return fs.existsSync(`/etc/systemd/system/${_BACKUP_SETUP_UNIT}`);
    }

    /** Start setting the backup tool up. Answers once systemd has queued it. */
    async startBackupSetup() {
        return this.runPrivileged(_BACKUP_SETUP_START);
    }

    /** systemd's ActiveState for the setup unit ('activating' while it runs), or null. */
    async backupSetupUnitState() {
        return (await unitProperty(_BACKUP_SETUP_UNIT, 'ActiveState'))?.trim() || null;
    }

    /** How the last setup ended: { finished_at, ok, message }, or null. */
    async readBackupSetup() {
        return _readStatus(_BACKUP_SETUP_STATUS);
    }

    /**
     * Can this machine install its operating system's updates? True once the
     * installer has put the tool and its unit in place, which it does on any
     * machine that uses apt.
     */
    osUpdateInstalled() {
        return fs.existsSync(_OS_UPDATE) && fs.existsSync(`/etc/systemd/system/${_OS_UPDATE_UNIT}`);
    }

    /**
     * Start an update run. Answers as soon as systemd has queued it; the run
     * itself takes minutes and is followed through osUpdateUnitState() and
     * readOsUpdateResult().
     */
    async startOsUpdate() {
        return this.runPrivileged(_OS_UPDATE_START);
    }

    /**
     * Is the server update in place? Absent where Node.js is one another account
     * can change, or the server is not run by systemd: those update from a
     * terminal (deploy/_lib.sh ensure_update_tool).
     */
    serverUpdateInstalled() {
        return fs.existsSync(`/etc/systemd/system/${_SERVER_UPDATE_UNIT}`);
    }

    /**
     * Start installing the latest release. Answers as soon as systemd has
     * queued it; the run reads its request from the prefix, and is followed
     * through serverUpdateUnitState() and readServerUpdateStatus().
     */
    async startServerUpdate() {
        return this.runPrivileged(_SERVER_UPDATE_START);
    }

    /**
     * Does sudoers allow the start? Only its NO can be trusted (see _power):
     * a member of group sudo is told yes, and the start itself is then refused.
     */
    async serverUpdatePermitted() {
        try {
            await this._sudoAllows(_SERVER_UPDATE_START);
            return true;
        } catch {
            return false;
        }
    }

    /** systemd's ActiveState for the update unit ('activating' while it runs), or null. */
    async serverUpdateUnitState() {
        return (await unitProperty(_SERVER_UPDATE_UNIT, 'ActiveState'))?.trim() || null;
    }

    /**
     * What the update last wrote: its phase while it runs, its outcome once it
     * has ended (finished_at), or null. Unprivileged: written world-readable,
     * and it holds no secret.
     */
    async readServerUpdateStatus() {
        return _readStatus(_SERVER_UPDATE_STATUS);
    }

    /**
     * The journal of a version the update went back from, or null. Readable by
     * the server's group, not by everyone: a server's log can name its devices.
     */
    async readServerUpdateFailureLog() {
        try {
            return await fs.promises.readFile(_SERVER_UPDATE_FAILURE, 'utf8');
        } catch {
            return null;
        }
    }

    /**
     * Is the unit that installs ('install') or updates ('update') the border
     * router in place?
     */
    borderRouterInstallAvailable(mode = 'install') {
        return fs.existsSync(`/etc/systemd/system/${mode === 'update' ? _OTBR_UPDATE_UNIT : _OTBR_INSTALL_UNIT}`);
    }

    /** Start installing or updating the border router. Answers once systemd has queued it. */
    async startBorderRouterInstall(mode = 'install') {
        return this.runPrivileged(mode === 'update' ? _OTBR_UPDATE_START : _OTBR_INSTALL_START);
    }

    /** systemd's ActiveState for the install or update unit ('activating' while it runs), or null. */
    async borderRouterInstallUnitState(mode = 'install') {
        return (await unitProperty(mode === 'update' ? _OTBR_UPDATE_UNIT : _OTBR_INSTALL_UNIT, 'ActiveState'))?.trim() || null;
    }

    /**
     * What the install script last wrote — its stage while it runs, its
     * outcome once it has ended (finished_at) — or null. Unprivileged: the
     * script writes it world-readable.
     */
    async readBorderRouterInstall() {
        return _readStatus(_OTBR_INSTALL_STATUS);
    }

    /**
     * The border router versions, as files say:
     *   installed     the version setup-otbr.sh installed here, or null
     *   source_build  a version of it before 0.17 compiled the one here
     *   by_hand       neither, but an agent is installed: the version it
     *                 reports (upstream's version and commit, 0.3.0-1fde052),
     *                 or null
     *   pinned        the version this release installs, or null
     * An agent that does not answer --version is not counted as one built by
     * hand: a program that cannot say that much is not one to replace.
     */
    async readBorderRouterVersions() {
        const text = async (file) => {
            try { return (await fs.promises.readFile(file, 'utf8')).trim(); } catch { return ''; }
        };
        const pin = (await text(_OTBR_PIN_FILE)).split('\n')
            .map(line => line.match(/^version=(.+)$/)?.[1]?.trim()).find(Boolean);
        const installed    = (await text(_OTBR_VERSION_FILE)) || null;
        const source_build = fs.existsSync(_OTBR_BUILT_REF_FILE);
        return {
            installed,
            source_build,
            by_hand:      installed || source_build ? null : await this._handBuiltVersion(),
            pinned:       pin || null,
        };
    }

    async _handBuiltVersion() {
        if (!fs.existsSync(_OTBR_AGENT)) return null;
        try {
            return (await this._exec(`${_OTBR_AGENT} --version`, 5000)).split('\n')[0].trim() || null;
        } catch {
            return null;
        }
    }

    /** systemd's ActiveState for the update unit ('activating' while it runs), or null. */
    async osUpdateUnitState() {
        return (await unitProperty(_OS_UPDATE_UNIT, 'ActiveState'))?.trim() || null;
    }

    /**
     * What the update script last wrote, or null when it never has or it cannot
     * be read. A file in progress has no finished_at. Unprivileged — the script
     * writes it world-readable.
     */
    async readOsUpdateResult() {
        return _readStatus(_OS_UPDATE_STATUS);
    }

    /**
     * Every WiFi adapter NetworkManager manages. Unprivileged — reads only.
     *
     *   [{ device, state, autoconnect, available }]
     *
     * `state` is NetworkManager's numeric device state (30 disconnected, 100
     * connected; 40–90 are the steps of connecting). `autoconnect` is false
     * after `nmcli device disconnect` — a person switched it off. `available`
     * is true when a saved network for it is in range.
     *
     * Null when NetworkManager is not what runs this machine's network
     * (dhcpcd, systemd-networkd, no nmcli at all). Those leave wpa_supplicant
     * retrying on its own, so there is nothing for the caller to do.
     */
    async readWifi() {
        try {
            const running = await this._exec(`${_NMCLI} -t -f RUNNING general`);
            if (running.trim() !== 'running') return null;

            const list = await this._exec(`${_NMCLI} -t -f DEVICE,TYPE device`);
            const devices = list.split('\n')
                .map(line => line.split(':'))
                .filter(([device, type]) => type === 'wifi' && _IFACE.test(device))
                .map(([device]) => device);

            const Adapters = [];
            for (const device of devices) {
                const show = await this._exec(
                    `${_NMCLI} -t -f GENERAL.STATE,GENERAL.AUTOCONNECT,CONNECTIONS.AVAILABLE-CONNECTIONS device show ${device}`);
                const lines = show.split('\n');
                const value = (key) => lines.find(l => l.startsWith(`${key}:`))?.slice(key.length + 1) ?? '';
                Adapters.push({
                    device,
                    state:       parseInt(value('GENERAL.STATE'), 10),
                    autoconnect: value('GENERAL.AUTOCONNECT') === 'yes',
                    available:   lines.some(l => l.startsWith('CONNECTIONS.AVAILABLE-CONNECTIONS')),
                });
            }
            return Adapters;
        } catch {
            return null;
        }
    }

    /**
     * The WiFi networks this machine hears: one row per network name, the one
     * in use first, then strongest first.
     *
     *   { networks: [{ ssid, signal, on_24ghz, in_use }] | null, scanned, only_own_network }
     *
     * `signal` is NetworkManager's 0–100, the best of every access point
     * broadcasting that name. `on_24ghz` is whether any of them was heard on
     * 2.4 GHz, the band most low-power devices can join on; a name heard only
     * on 5 GHz is one they cannot.
     *
     * ★ SCANNED AS ROOT, because polkit allows a WiFi scan (NetworkManager's
     * `wifi.scan`) only to a person logged in at the machine, and this server
     * is a systemd service with no session. Measured on the dev Pi: refused for
     * the server's process, allowed for the desktop's. Without a scan the list
     * is NetworkManager's cache, and while the machine is connected that holds
     * little more than the network it is on — weaker names drop out within
     * minutes, and so can one band of a dual-band network.
     *
     * ⚠ So `scanned` says which list this is, and `on_24ghz` means anything
     * only when it is true: a cached list can show the house's own network on
     * 5 GHz alone because the 2.4 GHz access point aged out. A refused scan
     * (no sudoers rule yet) still answers, from the cache.
     *
     * ★★ nmcli's exit code does not prove a scan ran. On a Pi 3 B+ (pi3,
     * 2026-11-25) the WiFi driver refused every scan until a reboot — `dmesg`:
     * "Scanning suppressed", wpa_supplicant: SCAN-FAILED — while
     * `--rescan yes` exited 0 every time. The list was the cache, holding only
     * the 5 GHz access point in use, and the picklist said the house's network
     * was not on 2.4 GHz while the router served it there at full strength.
     * A real scan always hears the access point in use, so a list that holds
     * that one alone is treated as NOT scanned, and `only_own_network` says
     * so, for the client to suggest the reboot that cleared it. A house with a
     * single single-band access point and no neighbour in range reads the same
     * way; the client's words hold for both.
     *
     * Hidden networks (no name broadcast) are left out, since there is nothing
     * to pick. `networks` is null when this machine cannot list networks at
     * all (no NetworkManager, or not running), which is a different answer
     * from hearing none.
     */
    async listWifiNetworks() {
        let scanned = true;
        try {
            await this.runPrivileged(_WIFI_SCAN, _WIFI_SCAN_TIMEOUT_MS);
        } catch {
            scanned = false;
        }

        let out;
        try {
            out = await this._exec(_WIFI_LIST);
        } catch {
            return { networks: null, scanned: false };
        }
        const BySsid = new Map();
        let heard = 0;          // access points, before they are merged by name
        let heard_in_use = 0;
        for (const line of out.split('\n')) {
            const [in_use, ssid, signal, freq] = _splitTerse(line);
            if (!ssid) continue;
            heard++;
            if (in_use === '*') heard_in_use++;
            const mhz      = parseInt(freq, 10);
            const Network_ = BySsid.get(ssid) ?? { ssid, signal: 0, on_24ghz: false, in_use: false };
            Network_.signal   = Math.max(Network_.signal, parseInt(signal, 10) || 0);
            Network_.on_24ghz = Network_.on_24ghz || (mhz >= 2400 && mhz < 2500);
            Network_.in_use   = Network_.in_use || in_use === '*';
            BySsid.set(ssid, Network_);
        }
        const networks = [...BySsid.values()].sort((a, b) => (b.in_use - a.in_use) || (b.signal - a.signal));
        const only_own_network = scanned && heard === 1 && heard_in_use === 1;
        return { networks, scanned: scanned && !only_own_network, only_own_network };
    }

    /**
     * Ask NetworkManager to connect this WiFi adapter to the saved network it
     * would pick itself. Needs no network name and no password.
     */
    async reconnectWifi(device) {
        if (!_IFACE.test(device)) throw new Error(`Not an interface name: ${device}`);
        await this.runPrivileged(`${_NMCLI} --wait 0 device connect ${device}`);
    }

    /**
     * Take a WiFi adapter down and bring it back up — the reset for one that
     * NetworkManager still calls connected but that has stopped passing
     * traffic. Closing the interface makes the driver stop and restart the WiFi
     * chip, the same path a radio off/on takes, and NetworkManager rejoins the
     * saved network by itself once the interface is back.
     *
     * ★ NOT A RADIO TOGGLE, though that is what was seen to work. NetworkManager
     * remembers "radio off" across a reboot, so a server that died between off
     * and on would leave a headless machine off WiFi for good. A link left down
     * is forgotten at reboot.
     */
    async restartWifi(device) {
        if (!_IFACE.test(device)) throw new Error(`Not an interface name: ${device}`);
        await this.runPrivileged(`${_IP} link set ${device} down`);
        await new Promise(resolve => setTimeout(resolve, _WIFI_RESTART_PAUSE_MS));
        await this.runPrivileged(`${_IP} link set ${device} up`);
    }

    /**
     * Lift rfkill's software switch from the Bluetooth radios — one way a new
     * Pi arrives with Bluetooth off, and pairing a new device needs the radio.
     * Powering the controller up afterwards needs no privilege — that is
     * Bluetooth.powerOn.
     */
    async unblockBluetooth() {
        await this.runPrivileged(_BT_UNBLOCK);
    }

    /**
     * Throw PERMISSION_DENIED if sudoers rules the unblock out, without running
     * it — for the caller that has to run it after it has answered (a restart's
     * before_exit). Only this NO can be trusted; see _power.
     */
    async requireBluetoothUnblock() {
        await this._requirePermission(_BT_UNBLOCK);
    }

    /**
     * Run one privileged command. A refusal from sudo is PERMISSION_DENIED;
     * anything else is the command's own error.
     *
     * @param {string} argv          the exact string sudoers grants
     * @param {number} [timeout_ms]  0 for no limit
     */
    async runPrivileged(argv, timeout_ms = _EXEC_TIMEOUT_MS) {
        await this._requirePermission(argv);
        return this._sudo(argv, timeout_ms);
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
     * ⚠ ONLY THE PROBE'S NO CAN BE TRUSTED. `sudo -n -l` reports what the policy
     * allows, password or not, so for a member of group sudo it says yes to
     * everything and the run is then refused. _sudo() types that refusal too.
     *
     * Nothing here shuts the server down by hand first. systemd stops our unit
     * as part of the transition, and Server.js's SIGTERM handler already runs
     * the full shutdown (flushing state, closing the database). Duplicating
     * that would mean two shutdown paths racing each other.
     */
    async _power(verb, actor, by) {
        const argv = `${_SYSTEMCTL} ${verb}`;
        const who  = actor?.email || actor?.user_id || 'unknown';

        // A reboot in the middle of an update leaves it to the boot unit to
        // finish, which it can, but a person waiting on one should not have to.
        this.App.ServerUpdate?.refuseWhileBusy();

        await this._requirePermission(argv);

        // 'poweroff' is the systemd verb; 'shutdown' is the word the product
        // uses.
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
        // Said first: the stop it causes can begin before this returns.
        this.App.ServerEvents?.stopping({ reason: action, by });
        try {
            await this._sudo(argv);
        } catch (error) {
            this.App.ServerEvents?.stopping(null);
            throw error;
        }

        return { success: true, action };
    }

    /**
     * Throw PERMISSION_DENIED if sudoers rules this exact command out.
     */
    async _requirePermission(argv) {
        try {
            await this._sudoAllows(argv);
        } catch {
            throw _permissionDenied();
        }
    }

    // Run a privileged command. -n (non-interactive) is what makes this safe to
    // call from a daemon: a plain `sudo` with no matching rule would sit waiting
    // on a password prompt nobody can answer, hanging the request instead of
    // failing it.
    async _sudo(argv, timeout_ms = _EXEC_TIMEOUT_MS) {
        try {
            return await this._exec(`sudo -n ${argv}`, timeout_ms);
        } catch (err) {
            throw _isSudoRefusal(err.message) ? _permissionDenied() : err;
        }
    }

    // Ask the sudoers policy about a command WITHOUT running it. Same argv, same
    // -n, one extra flag — that is the whole difference, and keeping the pair
    // adjacent is what makes a mismatch visible.
    _sudoAllows(argv) {
        return this._exec(`sudo -n -l ${argv}`);
    }

    _exec(cmd, timeout_ms = _EXEC_TIMEOUT_MS) {
        return new Promise((resolve, reject) => {
            exec(cmd, { timeout: timeout_ms }, (err, stdout, stderr) => {
                // stderr first: sudo and systemctl both put the useful sentence
                // there ("Interactive authentication required"), while err.message
                // is only the exit status.
                if (err) reject(new Error((stderr || '').trim() || err.message));
                else resolve(stdout);
            });
        });
    }
}
