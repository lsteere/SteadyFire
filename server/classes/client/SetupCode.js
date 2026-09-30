// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// SETUP CODE — proof that whoever claims the first account can read the box
// ============================================================================
// Until the first password is set, the first email submitted becomes the admin
// account. Without a code, that is whoever on the network reaches the page
// first. With one, it is whoever can read `setup-code` beside config.json —
// the person who ran the installer, which prints it.
//
// ★ Minted at boot only while the bootstrap window is open, and reused across
// restarts (the installer may print it before a restart), so the code a person
// was shown stays the code that works. Removed the moment the window closes.
// ★ Beside config.json and .env rather than in the database: the installer
// must print it with nothing but `cat`, and those two already hold the secrets.
// realpath, because in a release config.json is a symlink to the prefix's copy.

import fs     from 'fs/promises';
import path   from 'path';
import crypto from 'crypto';
import { CONFIG_PATH } from '../Config.js';
import { isBootstrapWindow } from './command/_shared.js';
import { log } from '../../../shared/Utils.js';

// No 0/O or 1/I/L, so a code read off a terminal cannot be misread.
const _ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const _LENGTH   = 8;
const _FILE     = 'setup-code';

export class SetupCode {
    constructor(app) {
        this.App   = app;
        this._code = null;
    }

    async initialize() {
        if (await isBootstrapWindow(this.App)) await this._ensure();
        else                                   await this.retire();
    }

    // True only for the current code; spacing, dashes and case are forgiven.
    matches(input) {
        if (!this._code) return false;
        const given = Buffer.from(_normalize(input));
        const want  = Buffer.from(this._code);
        return given.length === want.length && crypto.timingSafeEqual(given, want);
    }

    // The window has closed: forget the code and delete its file.
    async retire() {
        this._code = null;
        try {
            await fs.unlink(await this._path());
            log(this.App, 'INFO', 'SetupCode', 'First account claimed — setup code retired');
        } catch (err) {
            if (err.code !== 'ENOENT') {
                log(this.App, 'WARN', 'SetupCode', 'Could not delete the setup code file', err);
            }
        }
    }

    async _ensure() {
        const file = await this._path();
        try {
            const saved = _normalize(await fs.readFile(file, 'utf8'));
            if (saved.length === _LENGTH) this._code = saved;
        } catch { /* none yet — minted below */ }

        if (!this._code) {
            this._code = _mint();
            try {
                await fs.writeFile(file, `${_format(this._code)}\n`, { mode: 0o600 });
            } catch (err) {
                // The code still works from memory; only the file is missing.
                log(this.App, 'ERROR', 'SetupCode', `Could not write ${file}`, err);
            }
        }
        log(this.App, 'INFO', 'SetupCode',
            `No account yet — first sign-in needs setup code ${_format(this._code)} (also in ${file})`);
    }

    async _path() {
        let config = CONFIG_PATH;
        try { config = await fs.realpath(CONFIG_PATH); } catch { /* use as given */ }
        return path.join(path.dirname(config), _FILE);
    }
}

function _mint() {
    let code = '';
    for (const byte of crypto.randomBytes(_LENGTH)) {
        // 256 is not a multiple of the alphabet; the bias is under 1% per
        // character and immaterial behind the login throttle.
        code += _ALPHABET[byte % _ALPHABET.length];
    }
    return code;
}

function _normalize(input) {
    return String(input ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

// ABCD-EFGH, for reading aloud or off a terminal.
function _format(code) {
    return `${code.slice(0, 4)}-${code.slice(4)}`;
}
