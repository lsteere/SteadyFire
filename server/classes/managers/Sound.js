// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// Sound.js — the sound library (App.Sound)
// ============================================================================
// Every sound a speaker can be told to play: the ones that ship
// (server/sounds, inside the release) and the house's own (<prefix>/sounds,
// outside it, so an update keeps them). Each is a `sound` row with a cid, and
// what a routine stores is the cid (migration 5021).
//
// ★★ WHY A ROW, WHEN THE DIRECTORY USED TO BE THE LIBRARY. The old
// sound_library table was retired because its foreign key guarded against a
// row vanishing — which never happens — while the failure that does, a FILE
// deleted, went straight through. That held while sounds were only ever added
// by copying files in. Once the app adds, renames and deletes them, a filename
// is no identity: a rename broke every routine that played it, and nothing
// could say what used a sound before it went. So the row is the identity and
// the file is storage — and the failure the old table missed is now ON
// RECORD: a row whose file is gone is `is_missing`, listed dimmed in the
// picker, played as the default sound with a WARN, and reported against every
// routine that uses it (routinesWithMissingSound).
//
// ★ COPYING A FILE IN STILL WORKS. The scan registers any .wav it has no row
// for — a new cid, its name from the filename, its heading from its folder,
// looping from the `_loop` marker (read only then). A file moved to another
// folder by hand keeps its row: a missing row in the same library with the
// same filename is the file that moved.
//
// ★ A NAME IS UNIQUE, case aside (sound_name_ux) — two "Doorbell"s in one list
// is a choice nobody can make, cids or not. A registered file whose name is
// taken gets a number after it.
// ============================================================================

import fs   from 'fs';
import path from 'path';
import { log, buildCid } from '../../../shared/Utils.js';
import { ENTITY } from '../../../shared/cid.js';
import { isSoundFile, soundLabel, soundLoops, soundCategory, soundHeadingRank, headingLabel } from '../../../shared/Audio.js';

const _SOURCE_SHIPPED = 'shipped';
const _SOURCE_HOUSE   = 'house';

// What a Play that names no sound plays, when config.default_sound does not
// say: the shipped chime (migration 5021's row). The chime because that is
// what `On` always played — the quiet one, at the bottom of the ladder.
const _DEFAULT_SOUND_CID = 'Sound.01a21684-6b75-7fbb-9903-fca5010312d2';

export class Sound {
    constructor(App) {
        this.App = App;
        // sound_cid → the row, plus where its file is (`root`) and its
        // heading's order and words. In list order: heading, then name.
        this.SOUNDS = new Map();
    }

    // ========================================================================
    // LOAD — the table, reconciled with what is on disk
    // ========================================================================

    /**
     * Read the rows, scan both libraries, and bring the two into agreement:
     * a file with no row is registered, a row with no file is marked missing,
     * a missing row whose file reappeared is restored. Then any name stored
     * from before sounds had cids is converted (see _convertStoredNames).
     *
     * ⚠ A SHIPPED LIBRARY THAT CANNOT BE READ CHANGES NOTHING. Marking every
     * shipped row missing because a directory read failed once would report
     * every alarm in the house as broken; the previous map stands instead.
     */
    async load() {
        let Files_;
        try {
            Files_ = [
                ...await this._scan(this._shippedDir(), _SOURCE_SHIPPED),
                ...await this._scanOptional(this._houseDir(), _SOURCE_HOUSE),
            ];
        } catch (error) {
            log(this.App, 'ERROR', 'Sound', `Failed to read sounds directory ${this._shippedDir()}`, error);
            return;
        }

        const Rows_   = await this.App.Database.all(`SELECT * FROM sound`);
        const keyOf   = (source, file_path) => `${source}|${file_path}`;
        const ByFile_ = new Map(Rows_.map(Row_ => [keyOf(Row_.source, Row_.file_path), Row_]));
        const Seen_   = new Set();

        for (const File_ of Files_) {
            const key  = keyOf(File_.source, File_.file_path);
            let Row_ = ByFile_.get(key);
            if (!Row_) Row_ = await this._relinkMoved(Rows_, File_, Seen_);
            if (!Row_) Row_ = await this._register(Rows_, File_);
            if (Row_.is_missing) {
                await this.App.Database.run(`UPDATE sound SET is_missing = 0 WHERE sound_cid = ?`, [Row_.sound_cid]);
                Row_.is_missing = 0;
                log(this.App, 'INFO', 'Sound', `Sound "${Row_.name}" is back (${Row_.file_path})`);
            }
            Row_._root = File_.root;
            Seen_.add(Row_.sound_cid);
        }

        for (const Row_ of Rows_) {
            if (Seen_.has(Row_.sound_cid)) continue;
            Row_._root = Row_.source === _SOURCE_HOUSE ? this._houseDir() : this._shippedDir();
            if (!Row_.is_missing) {
                await this.App.Database.run(`UPDATE sound SET is_missing = 1 WHERE sound_cid = ?`, [Row_.sound_cid]);
                Row_.is_missing = 1;
            }
            log(this.App, 'WARN', 'Sound',
                `Sound "${Row_.name}" has no file (${path.join(Row_._root, Row_.file_path)}) — `
                + 'anything that plays it plays the default sound instead');
        }

        Rows_.sort((a, b) => soundHeadingRank(a.heading) - soundHeadingRank(b.heading)
            || a.heading.localeCompare(b.heading) || a.name.localeCompare(b.name));
        this.SOUNDS.clear();
        for (const Row_ of Rows_) this.SOUNDS.set(Row_.sound_cid, this._entry(Row_));

        await this._convertStoredNames();
        log(this.App, 'INFO', 'Sound', `Loaded ${this.SOUNDS.size} sound(s)`);
    }

    /** One library's sounds: those at its top, and one level of folders. */
    async _scan(root, source) {
        const Out_ = [];
        const file = (file_name, dir_name) => ({
            source, root, file_name, dir_name,
            file_path: dir_name ? path.join(dir_name, file_name) : file_name,
        });
        for (const Ent_ of await fs.promises.readdir(root, { withFileTypes: true })) {
            if (Ent_.isFile() && isSoundFile(Ent_.name)) Out_.push(file(Ent_.name, null));
            if (Ent_.isDirectory() && !Ent_.name.startsWith('.')) {
                for (const file_name of await fs.promises.readdir(path.join(root, Ent_.name))) {
                    if (isSoundFile(file_name)) Out_.push(file(file_name, Ent_.name));
                }
            }
        }
        return Out_;
    }

    /** The house library may not exist yet — nothing has been added. */
    async _scanOptional(root, source) {
        try {
            return await this._scan(root, source);
        } catch (error) {
            if (error.code !== 'ENOENT') {
                log(this.App, 'ERROR', 'Sound', `Failed to read house sounds directory ${root}`, error);
            }
            return [];
        }
    }

    /**
     * A file with no row whose filename a MISSING row in the same library
     * holds is that row's file, moved to another folder by hand. Re-pointed,
     * so the routines that play it keep playing it.
     */
    async _relinkMoved(Rows_, File_, Seen_) {
        for (const Row_ of Rows_) {
            if (Row_.source !== File_.source || Seen_.has(Row_.sound_cid)) continue;
            if (path.basename(Row_.file_path) !== File_.file_name) continue;
            if (!(await this._fileMissing(Row_))) continue;
            await this.App.Database.run(`UPDATE sound SET file_path = ? WHERE sound_cid = ?`, [File_.file_path, Row_.sound_cid]);
            log(this.App, 'INFO', 'Sound', `Sound "${Row_.name}" moved: ${Row_.file_path} → ${File_.file_path}`);
            Row_.file_path = File_.file_path;
            return Row_;
        }
        return null;
    }

    async _fileMissing(Row_) {
        const root = Row_.source === _SOURCE_HOUSE ? this._houseDir() : this._shippedDir();
        try { await fs.promises.access(path.join(root, Row_.file_path)); return false; }
        catch { return true; }
    }

    /**
     * A file the scan found with no row: give it one. A shipped one should
     * have come with its migration row — it is registered anyway, so it plays,
     * and the log says what was left out.
     */
    async _register(Rows_, File_) {
        const top     = File_.source === _SOURCE_HOUSE ? 'mine' : 'other';
        const heading = soundCategory(File_.dir_name, top).key;
        const Row_ = {
            sound_cid:   buildCid(ENTITY.SOUND),
            name:        this._freeName(Rows_, soundLabel(File_.file_name)),
            file_path:   File_.file_path,
            source:      File_.source,
            heading,
            is_loopable: soundLoops(File_.file_name) ? 1 : 0,
            is_missing:  0,
            created_at:  new Date().toISOString(),
        };
        await this.App.Database.run(
            `INSERT INTO sound (sound_cid, name, file_path, source, heading, is_loopable, is_missing, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [Row_.sound_cid, Row_.name, Row_.file_path, Row_.source, Row_.heading,
             Row_.is_loopable, Row_.is_missing, Row_.created_at]);
        Rows_.push(Row_);
        log(this.App, File_.source === _SOURCE_SHIPPED ? 'WARN' : 'INFO', 'Sound',
            `Registered sound "${Row_.name}" (${File_.file_path})`
            + (File_.source === _SOURCE_SHIPPED ? ' — a shipped sound needs its row in a migration, so every install gives it the same cid' : ''));
        return Row_;
    }

    /** `name`, or `name 2`, `name 3`… — the first no row holds, case aside. */
    _freeName(Rows_, name) {
        const taken = new Set(Rows_.map(R_ => R_.name.toLowerCase()));
        if (!taken.has(name.toLowerCase())) return name;
        for (let n = 2; ; n++) if (!taken.has(`${name} ${n}`.toLowerCase())) return `${name} ${n}`;
    }

    _entry(Row_) {
        return {
            sound_cid:      Row_.sound_cid,
            name:           Row_.name,
            file_path:      Row_.file_path,
            source:         Row_.source,
            heading:        Row_.heading,
            heading_label:  headingLabel(Row_.heading),
            is_loopable:    Row_.is_loopable ? 1 : 0,
            is_missing:     Row_.is_missing ? 1 : 0,
            root:           Row_._root,
        };
    }

    // ========================================================================
    // NAMES STORED BEFORE SOUNDS HAD CIDS
    // ========================================================================

    /**
     * Rewrite any sound still stored by its FILENAME to its cid.
     *
     * Migration 5021 rewrote every shipped name it knew. What it could not
     * reach: config.json's default_sound (SQL cannot), and a house sound copied
     * in by hand before this (no row until the scan above made one). A no-op
     * once nothing is left, which is why it can run at every load.
     */
    async _convertStoredNames() {
        const ByFile_ = new Map();
        for (const Sound_ of this.SOUNDS.values()) {
            const base = path.basename(Sound_.file_path);
            if (!ByFile_.has(base)) ByFile_.set(base, Sound_.sound_cid);   // shipped first
        }
        const cidOf = (value) => (typeof value === 'string' && !value.startsWith(`${ENTITY.SOUND}.`))
            ? ByFile_.get(value) ?? null : null;

        const DB = this.App.Database;
        const Places_ = [
            { table: 'routine_action_arg', column: 'value',  where: `name = 'Sound'` },
            { table: 'routine_action',     column: 'answer', where: `answer LIKE '%.wav'` },
            { table: 'action',             column: 'answer', where: `answer LIKE '%.wav'` },
        ];
        for (const Place_ of Places_) {
            const Values_ = await DB.all(
                `SELECT DISTINCT ${Place_.column} AS v FROM ${Place_.table} WHERE ${Place_.where}`);
            for (const { v } of Values_) {
                const cid = cidOf(v);
                if (!cid) continue;
                await DB.run(`UPDATE ${Place_.table} SET ${Place_.column} = ? WHERE ${Place_.where} AND ${Place_.column} = ?`, [cid, v]);
                log(this.App, 'INFO', 'Sound', `Converted ${Place_.table}.${Place_.column} "${v}" to its sound cid`);
            }
        }

        const configured = this.App.config?.default_sound;
        const cid = cidOf(configured);
        if (cid && this.App.Config) {
            this.App.config.default_sound = cid;
            await this.App.Config.write({});
            log(this.App, 'INFO', 'Sound', `Converted config default_sound "${configured}" to its sound cid`);
        }
    }

    // ========================================================================
    // READ
    // ========================================================================

    /** @returns {object|undefined} the sound, missing or not */
    get(sound_cid) {
        return this.SOUNDS.get(sound_cid);
    }

    /** Every sound, in list order (heading, then name). */
    list() {
        return [...this.SOUNDS.values()];
    }

    /** Where a sound's file is. Built only from a scanned entry, never a request. */
    pathOf(Sound_) {
        return path.join(Sound_.root, Sound_.file_path);
    }

    /**
     * The sound a Play that names none plays: config.default_sound, else the
     * shipped chime. Only a sound that is in the library and not missing —
     * anything else would answer "play the default" with silence.
     */
    defaultCid() {
        for (const cid of [this.App.config?.default_sound, _DEFAULT_SOUND_CID]) {
            const Sound_ = cid && this.SOUNDS.get(cid);
            if (Sound_ && !Sound_.is_missing) return cid;
        }
        return this.list().find(Sound_ => !Sound_.is_missing)?.sound_cid ?? null;
    }

    /**
     * The routines with a step that plays a sound whose file is missing. They
     * still run — the default sound plays — and Broken.js says so until the
     * file is back or the step is changed. One query for every routine.
     *
     * @returns {Promise<Set<string>>} routine_cids
     */
    async routinesWithMissingSound() {
        const Missing_ = new Set(this.list().filter(Sound_ => Sound_.is_missing).map(Sound_ => Sound_.sound_cid));
        if (Missing_.size === 0) return new Set();
        const Rows_ = await this.App.Database.all(
            `SELECT routine_cid, value FROM routine_action_arg WHERE name = 'Sound'`);
        return new Set(Rows_.filter(Row_ => Missing_.has(Row_.value)).map(Row_ => Row_.routine_cid));
    }

    // ========================================================================
    // PRIVATE
    // ========================================================================

    /** The shipped library. One reader of the config key, so one default. */
    _shippedDir() {
        return this.App.config?.sounds_dir || './sounds';
    }

    /**
     * The house's own library — outside the release, so an update keeps it.
     * The installer links ./house_sounds to <prefix>/sounds; a working
     * checkout has it as a plain (ignored) folder.
     */
    _houseDir() {
        return this.App.config?.house_sounds_dir || './house_sounds';
    }
}
