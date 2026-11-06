// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// MATTER MOVE — one server, off matterjs-server and onto the library
// ============================================================================
// Run as root by the updater, from the NEW release, through deploy/SchemaCheck.js.
//
// ★★ IT RUNS BEFORE THE NEW SERVER FIRST BOOTS, because of the order an updater
// works in, which is the installed release's and cannot be changed: unpack and
// npm install, SchemaCheck, its own host steps, then stop, flip and start. A new
// server starting first would find no store at the name it expects.
//
// ★ WHAT IS ON DISK DECIDES WHAT IS LEFT TO DO, so running it again after any
// interruption finishes the job. Nothing records a previous attempt.
//
// ★ A THROW IS A REFUSAL: SchemaCheck exits non-zero, the updater stops, and the
// old release keeps running. Everything that can be checked is checked before
// anything changes. Once the service has been stopped, a failure starts it again
// before refusing. deploy/rollback-matter.sh undoes a move that completed.
//
// The old checkout, unit and env file stay on disk, disabled, for one release, so
// that going back stays possible. The release after this one removes them.
// ============================================================================

import { spawnSync }       from 'child_process';
import { promises as fsp } from 'fs';
import path                from 'path';
import { upsertEnvLine }   from '../../Config.js';
import { MATTER_STORE_NAME } from './MatterFabric.js';

const _OLD_STORE  = 'server-1-fff1';
const _OLD_UNIT   = 'matterjs-server.service';
const _OLD_CONFIG = 'config';
const _OLD_ENV    = 'matterjs.env';
// In the backup: the release the move left. deploy/rollback-matter.sh reads it.
const _FROM_RELEASE = 'from-release';
// Where matterjs-server's own settings store keeps its keys.
const _SETTINGS_CONTEXT = 'values';

async function _exists(file) {
    return fsp.access(file).then(() => true, () => false);
}

function _version(text) {
    return String(text).split('-')[0].split('.').map(Number);
}

function _isNewer(version, than) {
    const [A_, B_] = [_version(version), _version(than)];
    for (let i = 0; i < 3; i++) {
        if ((A_[i] ?? 0) !== (B_[i] ?? 0)) return (A_[i] ?? 0) > (B_[i] ?? 0);
    }
    return false;
}

// The same library in matterjs-server wrote this store. A newer one may have
// written a format ours cannot read.
async function _checkStoreVersion(prefix) {
    const Ours_ = JSON.parse(await fsp.readFile(new URL('../../../package.json', import.meta.url), 'utf8'));
    const ours  = Ours_.dependencies['@matter/main'];
    let theirs;
    try {
        const file = path.join(prefix, 'matterjs-server', 'node_modules', '@matter', 'main', 'package.json');
        theirs = JSON.parse(await fsp.readFile(file, 'utf8')).version;
    } catch {
        return;     // no checkout to compare with
    }
    if (_isNewer(theirs, ours)) {
        throw new Error(`matterjs-server has @matter/main ${theirs}, newer than this release's ${ours}. Its store may not be readable.`);
    }
}

// A native part that will not load must stop the move, not the server's first boot.
async function _checkLibraryLoads(bluetooth_hci) {
    const Argv_ = process.argv;
    process.argv = Argv_.slice(0, 2);    // the library reads argv as it loads
    try {
        await import('@matter/main');
        if (bluetooth_hci !== null) await import('@matter/nodejs-ble');
    } finally {
        process.argv = Argv_;
    }
}

/**
 * matterjs-server's settings, through the library's own reader so its log is
 * applied. From a COPY: the original is locked while the service runs.
 */
async function _readOldSettings(config_dir, prefix) {
    const { Logger, WalStorageDriver } = await import('@matter/main');
    const { NodeJsFilesystem } = await import('@matter/nodejs');
    Logger.level = 'notice';     // its debug lines mean nothing in an updater's output
    const copy = await fsp.mkdtemp(path.join(prefix, '.matter-move-'));
    try {
        await fsp.cp(config_dir, copy, {
            recursive: true,
            filter: source => !['matter.lock', 'matter.pid'].includes(path.basename(source)),
        });
        const Driver = new WalStorageDriver(undefined, { storageDir: new NodeJsFilesystem(copy) });
        await Driver.initialize();
        try {
            return await Driver.values([_SETTINGS_CONTEXT]);
        } finally {
            await Driver.close();
        }
    } finally {
        await fsp.rm(copy, { recursive: true, force: true });
    }
}

async function _readBluetoothAdapter(data_dir) {
    const content = await fsp.readFile(path.join(data_dir, _OLD_ENV), 'utf8').catch(() => '');
    const value   = content.match(/^BLUETOOTH_ADAPTER=(\d+)\s*$/m)?.[1];
    return value === undefined ? null : Number(value);
}

// ★ The first attempt's copy is the true "before", so a later attempt never
// replaces it. Root only: it holds the Wi-Fi password and the Thread key.
async function _backUp(prefix, data_dir, version) {
    const dest = path.join(prefix, `migration-backup-${version}`);
    if (await _exists(dest)) return dest;
    const partial = `${dest}.partial`;
    await fsp.rm(partial, { recursive: true, force: true });
    await fsp.mkdir(partial, { recursive: true, mode: 0o700 });
    for (const name of [_OLD_STORE, _OLD_CONFIG, _OLD_ENV]) {
        const source = path.join(data_dir, name);
        if (await _exists(source)) await fsp.cp(source, path.join(partial, name), { recursive: true });
    }
    for (const name of ['config.json', '.env']) {
        const source = path.join(prefix, name);
        if (await _exists(source)) await fsp.copyFile(source, path.join(partial, name));
    }
    // ★ The release to go back to. The move runs before the updater switches
    // `current`, so it still names the release being left. rollback-matter.sh once
    // guessed "the newest other release" and landed on a leftover test build.
    const from = await fsp.realpath(path.join(prefix, 'current')).catch(() => null);
    if (from) await fsp.writeFile(path.join(partial, _FROM_RELEASE), `${path.basename(from)}\n`);
    await fsp.rename(partial, dest);
    return dest;
}

// Written beside and renamed, so a power cut leaves the old file or the new one.
async function _replaceFile(file, content, Owner_, mode) {
    const temp = `${file}.matter-move`;
    await fsp.writeFile(temp, content, { mode });
    // writeFile's mode applies only to a file it creates: a temp left by a killed
    // run keeps its own, which would leave .env readable by everyone.
    await fsp.chmod(temp, mode);
    await fsp.chown(temp, Owner_.uid, Owner_.gid);
    await fsp.rename(temp, file);
}

async function _writeSettings(prefix, Old_, bluetooth_hci) {
    const Owner_ = await fsp.stat(prefix);

    const config_path = path.join(prefix, 'config.json');
    const Config_ = JSON.parse(await fsp.readFile(config_path, 'utf8'));
    const Matter_ = { ...(Config_.matter ?? {}) };
    delete Matter_.url;
    delete Config_.matterServerUrl;
    Matter_.next_node_id = Math.max(Number(Matter_.next_node_id) || 1, Number(Old_.nextNodeId) || 1);
    if (Old_.wifiSsid) Matter_.wifi_ssid = Old_.wifiSsid;
    if (bluetooth_hci !== null) Matter_.bluetooth_hci = bluetooth_hci;
    await _replaceFile(config_path, `${JSON.stringify({ ...Config_, matter: Matter_ }, null, 2)}\n`, Owner_,
        (await fsp.stat(config_path)).mode & 0o777);

    const env_path = path.join(prefix, '.env');
    let env = await fsp.readFile(env_path, 'utf8').catch(() => '');
    if (Old_.wifiCredentials) env = upsertEnvLine(env, 'MATTER_WIFI_PASSWORD', Old_.wifiCredentials);
    if (Old_.threadDataset)   env = upsertEnvLine(env, 'MATTER_THREAD_DATASET', Old_.threadDataset);
    // Owner only, whatever it was: it now holds the Wi-Fi password and the Thread key.
    await _replaceFile(env_path, env, Owner_, 0o600);
}

function _systemctl(...Args_) {
    return spawnSync('systemctl', Args_, { stdio: 'pipe', encoding: 'utf8' });
}

function _stopOldService() {
    _systemctl('disable', '--now', _OLD_UNIT);
    if (_systemctl('is-active', '--quiet', _OLD_UNIT).status === 0) {
        throw new Error(`${_OLD_UNIT} did not stop.`);
    }
}

function _startOldService() {
    _systemctl('enable', '--now', _OLD_UNIT);
}

/**
 * Move this install onto the library, if it has not been already.
 *
 * @param {object}   Options_
 * @param {string}   Options_.prefix         the install root
 * @param {string}   Options_.version        the release being installed
 * @param {Function} Options_.say            one line of progress
 * @param {boolean}  [Options_.manage_service=true]  false leaves systemd alone, for
 *                                           a rehearsal on a copy of an install
 * @returns {Promise<boolean>} whether anything was moved
 * @throws a refusal; the old release keeps running
 */
export async function moveOffMatterServer({ prefix, version, say, manage_service = true }) {
    const data_dir  = path.join(prefix, 'matter_data');
    const old_store = path.join(data_dir, _OLD_STORE);
    const new_store = path.join(data_dir, MATTER_STORE_NAME);

    // A fresh install, or a server already moved, has no old store.
    if (!await _exists(old_store)) return false;

    // ── Checks. Nothing has changed yet. ────────────────────────────────────
    if (await _exists(new_store)) {
        throw new Error(`Both ${old_store} and ${new_store} exist, so which one holds the devices is not clear.`);
    }
    await _checkStoreVersion(prefix);
    const bluetooth_hci = await _readBluetoothAdapter(data_dir);
    await _checkLibraryLoads(bluetooth_hci);
    const Old_ = await _readOldSettings(path.join(data_dir, _OLD_CONFIG), prefix);

    // ── Changes ─────────────────────────────────────────────────────────────
    say('Moving Matter off matterjs-server and onto the library...');
    const backup = await _backUp(prefix, data_dir, version);
    say(`Kept a copy of the Matter store and settings in ${backup}`);
    await _writeSettings(prefix, Old_, bluetooth_hci);

    const has_unit = manage_service && await _exists(`/etc/systemd/system/${_OLD_UNIT}`);
    if (has_unit) _stopOldService();
    try {
        await fsp.rename(old_store, new_store);
    } catch (error) {
        if (has_unit) _startOldService();
        throw error;
    }
    say(`Matter store is now ${new_store}; matterjs-server is disabled, and stays on disk for one release.`);
    return true;
}
