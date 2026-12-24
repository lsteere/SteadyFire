#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// check-release-secrets.mjs — is anything private of this server's in a release?
// ============================================================================
// Usage: node scripts/check-release-secrets.mjs <file or folder>...
// Exit 0 when clean; 1 when something private is in there; 2 when it could not
// check at all.
//
// ★★ A published release cannot be corrected, and nothing else looks. The
// package is built from committed files, so .env and the database cannot be
// swept in — but a value typed into the code can, and GitHub's own scan knows
// tokens by their shape, not a Wi-Fi password or a device's serial number.
//
// So: collect the REAL values this machine holds and look for each one, in the
// forms a value gets written in (plain, escaped, hex, base64). A match is named
// by where the value came from, NEVER by the value.
//
// ⚠ It knows this machine's values only, not those of another server.
// ⚠ Names and notes are left out on purpose. They are ordinary words ("Office",
// "Christmas Eve") that the product ships too, and would refuse good releases.
// ============================================================================

import { execFileSync }  from 'node:child_process';
import fs                from 'node:fs';
import path              from 'node:path';
import { DatabaseSync }  from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { parseEnv }      from 'node:util';
import { gunzipSync }    from 'node:zlib';

const _ROOT      = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const _MIN_CHARS = 6;      // anything shorter turns up by chance

// .env is private unless named here, so a new secret is covered by itself.
const _ENV_PUBLIC = ['AUTO_MCP_URL'];

// config.json is mostly public settings, so there the private ones are named.
const _CONFIG_PRIVATE = ['yolink.uac_id', 'email.user', 'email.from', 'matter.wifi_ssid',
    'location.latitude', 'location.longitude', 'bluetooth_adapter', 'invite.public_url',
    'remote_access.house_name', 'remote_access.accepted_name', 'remote_access.acme_account'];

// Folders of keys. The public certificates and firmware kept beside them are not ours.
const _KEY_FOLDERS = ['certs', 'remote_access', 'matter_data'];
const _KEY_PUBLIC  = /certificates|\/(?:ota|vendors)[/-]/;

// The AI account is the same on every server: the seed ships it.
const _DB_PRIVATE = {
    'account email':          "SELECT email         FROM user_account WHERE role <> 'ai'",
    'account id':             "SELECT user_id       FROM user_account WHERE role <> 'ai'",
    'account password hash':  'SELECT password_hash FROM user_account',
    'session token':          'SELECT token_id      FROM session_token',
    'invite token':           'SELECT token_id      FROM invite_token',
    'device serial number':   'SELECT serial_number FROM node',
    'device unique id':       'SELECT unique_id     FROM node',
    'device address':         'SELECT hardware_id   FROM node',
    'fabric id':              'SELECT fabric_id     FROM fabric WHERE length(fabric_id) >= 15',
};

const say = (msg) => console.log(`[check-release-secrets] ${msg}`);

// ⚠ An error may quote what it was working on, so only its kind is passed on.
function _guarded(what, work) {
    try { return work(); }
    catch (error) { throw new Error(`${what} (${error.code ?? error.name})`); }
}

function _filesUnder(target) {
    if (!fs.statSync(target).isDirectory()) return [target];
    return fs.readdirSync(target, { recursive: true, withFileTypes: true })
        .filter(Entry => Entry.isFile())
        .map(Entry => path.join(Entry.parentPath, Entry.name));
}

// A file's text, one character per byte; a gzipped one (a finished package too) unpacked.
function _textOf(file) {
    const Content = fs.readFileSync(file);
    return (file.endsWith('.gz') ? gunzipSync(Content) : Content).toString('latin1');
}

// Every form one value may have been written in. Files are searched as latin1,
// one character per byte, so that binary ones can be: a value is therefore given
// as its UTF-8 bytes, or a password with an accent would never match.
function _formsOf(value) {
    const text  = String(value).trim();
    const Forms = new Set([text, JSON.stringify(text).slice(1, -1), encodeURIComponent(text)]
        .map(form => Buffer.from(form).toString('latin1')));
    const addBytes = (Bytes) => {
        const hex = Bytes.toString('hex');
        Forms.add(hex).add(hex.toUpperCase());
        Forms.add(Bytes.toString('base64').replace(/=+$/, '')).add(Bytes.toString('base64url'));
        return hex;
    };
    addBytes(Buffer.from(text));

    // A key or a hardware address: the bytes it stands for, and its other spellings.
    const digits = text.replace(/[:-]/g, '');
    if (/^(?:[0-9a-f]{2}){6,}$/i.test(digits)) {
        const Bytes = Buffer.from(digits, 'hex');
        const pairs = addBytes(Bytes).match(/../g);
        for (const mark of [':', '-']) Forms.add(pairs.join(mark)).add(pairs.join(mark).toUpperCase());
        Forms.add(Bytes.toString('latin1'));
    }
    return Forms;
}

// The keys inside a Thread dataset (type, length, value, repeated): the network
// key (5) and PSKc (4) let anyone in without the rest of it.
function _keysInDataset(dataset) {
    const Bytes = Buffer.from(dataset, 'hex');
    const Keys  = [];
    for (let i = 0; i + 2 <= Bytes.length; i += 2 + Bytes[i + 1]) {
        if (Bytes[i] === 4 || Bytes[i] === 5) Keys.push(Bytes.subarray(i + 2, i + 2 + Bytes[i + 1]).toString('hex'));
    }
    return Keys;
}

// Keys in a file of any layout: PEM lines, long runs of hex, long base64 strings.
function _keysInFile(file) {
    const text = _textOf(file);
    if (text.includes('-----BEGIN')) return text.split('\n').filter(line => line.length >= 40 && !line.includes('-----'));
    return [...(text.match(/(?<![0-9a-f])[0-9a-f]{32,}(?![0-9a-f])/gi) ?? []),
            ...(text.match(/(?<=")[A-Za-z0-9+/_-]{40,}={0,2}(?=")/g) ?? [])];
}

// Map of written form → where that value came from.
function _collect() {
    const Sources = new Map();
    const add = (label, value) => {
        if (value == null || value === '') return;
        if (String(value).trim().length < _MIN_CHARS) { say(`not looked for, too short: ${label}`); return; }
        for (const form of _formsOf(value)) if (!Sources.has(form)) Sources.set(form, label);
    };

    const Env_ = _guarded('cannot read .env', () => parseEnv(fs.readFileSync(path.join(_ROOT, '.env'), 'utf8')));
    for (const [name, value] of Object.entries(Env_)) {
        if (_ENV_PUBLIC.includes(name)) continue;
        add(`.env ${name}`, value);
        if (name.endsWith('THREAD_DATASET')) for (const key of _keysInDataset(value)) add(`.env ${name} (a key in it)`, key);
    }

    const Config_ = _guarded('cannot read config.json', () => JSON.parse(fs.readFileSync(path.join(_ROOT, 'config.json'), 'utf8')));
    for (const setting of _CONFIG_PRIVATE) {
        add(`config.json ${setting}`, setting.split('.').reduce((Section_, key) => Section_?.[key], Config_));
    }

    for (const folder of _KEY_FOLDERS) {
        const full = path.join(_ROOT, folder);
        if (!fs.existsSync(full)) continue;
        for (const file of _filesUnder(full).filter(name => !_KEY_PUBLIC.test(name))) {
            const name = path.relative(_ROOT, file);
            for (const key of _guarded(`cannot read ${name}`, () => _keysInFile(file))) add(`${name} (key or certificate)`, key);
        }
    }

    _guarded('cannot read the database', () => {
        const Database = new DatabaseSync(path.resolve(_ROOT, 'server', Config_.db.path), { readOnly: true });
        for (const [label, sql] of Object.entries(_DB_PRIVATE)) {
            for (const Row_ of Database.prepare(sql).all()) add(label, Object.values(Row_)[0]);
        }
        Database.close();
    });
    return Sources;
}

function _check(Targets) {
    const Sources = _collect();
    // Longest first: a match is then the whole value, not another one inside it.
    const Forms   = [...Sources.keys()].sort((a, b) => b.length - a.length);
    const Pattern = _guarded('cannot build the search', () =>
        new RegExp(Forms.map(form => form.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')).join('|'), 'g'));

    // A search that finds nothing must be one that could have.
    const missed = Forms.filter(form => form.match(Pattern)?.[0] !== form).length;
    if (!Forms.length || missed) throw new Error(`the search does not work: ${missed} of ${Forms.length} values not found when planted`);

    const Files = Targets.flatMap(target => _filesUnder(target).map(file => ({ file, name: path.relative(target, file) || path.basename(file) })));
    const Found = new Set();
    const search = (text, where) => { for (const [form] of text.matchAll(Pattern)) Found.add(`${where}: ${Sources.get(form)}`); };
    for (const { file, name } of Files) {
        search(_guarded(`cannot read ${name}`, () => _textOf(file)), name);
        // An app package is compressed: its contents are searched unpacked.
        if (file.endsWith('.apk')) {
            search(_guarded(`cannot unpack ${name}`, () => execFileSync('unzip', ['-p', file],
                { encoding: 'latin1', maxBuffer: 2 ** 28, stdio: ['ignore', 'pipe', 'ignore'] })), `${name} (unpacked)`);
        }
    }
    search(Files.map(File_ => File_.name).join('\n'), 'a file name');

    if (Found.size) {
        say(`FAILED — private values of this server are in it (${Found.size}):`);
        for (const line of [...Found].sort()) say(`  ${line}`);
        return 1;
    }
    say(`OK — ${Files.length} files, nothing private of this server's in them (values from ${new Set(Sources.values()).size} places looked for).`);
    return 0;
}

const Targets = process.argv.slice(2);
if (!Targets.length) { say('usage: check-release-secrets.mjs <file or folder>...'); process.exit(2); }
try { process.exitCode = _check(Targets); }
catch (error) { say(`could not check: ${error.message}`); process.exitCode = 2; }
