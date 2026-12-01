// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// Sound.js — the sound library (App.Sound)
// ============================================================================
// Every sound a speaker can be told to play: the ones that ship
// (server/sounds, inside the release) and the server's own (<prefix>/sounds,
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
import { log, buildCid, cidName } from '../../../shared/Utils.js';
import { ENTITY } from '../../../shared/cid.js';
import { isSoundFile, soundLabel, soundLoops, soundCategory, soundHeadingRank, headingLabel, SOUND_HEADINGS } from '../../../shared/Audio.js';
import { ownersReferencing } from '../storage/CidReferences.js';
import { REMOVED_HOW } from './RemovedNames.js';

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
     * every alarm on the server as broken; the previous map stands instead.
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

    /** The server's library may not exist yet — nothing has been added. */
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
    // THE SERVER'S OWN — add, rename, delete (the Sounds page)
    // ========================================================================

    /**
     * The longest sound the server may add, in seconds — config
     * house_sound_max_seconds. The browser stops a recording here and refuses
     * a longer upload; this side refuses it again, because a request is not
     * the browser's word.
     */
    maxSeconds() {
        const n = Number(this.App.config?.house_sound_max_seconds);
        return Number.isFinite(n) && n > 0 ? n : Sound.MAX_SECONDS_DEFAULT;
    }

    /**
     * Add a sound the server recorded or uploaded. The browser has already made
     * it a mono 16-bit .wav (client/src/utils/soundPrep.js); this checks that
     * it IS one — with the player's own parser, so a file that passes here is
     * one the speaker can play — names it, and stores it as <uuid>.wav in the
     * server's library. Never loops (a recording does not join to itself).
     *
     * @returns {Promise<object>} the new sound, as the list shows it
     */
    async add({ name, heading, wav_base64 }) {
        const clean = this._checkName(name);
        this._checkHeading(heading);

        const bytes = Buffer.from(String(wav_base64 ?? ''), 'base64');
        // 16-bit stereo at 48 kHz is the most any length can cost; anything
        // larger is refused before it is parsed.
        if (bytes.length > this.maxSeconds() * 48000 * 2 * 2 + 4096) {
            throw new Error(`That sound is longer than ${this.maxSeconds()} seconds`);
        }
        let Wav_;
        try { Wav_ = this.App.Notification.Audio.parseWav(bytes, 'upload'); }
        catch { throw new Error('That is not a sound file this server can play'); }
        if (Wav_.bitDepth !== 16) throw new Error('That sound is not 16-bit audio');
        const seconds = Wav_.pcm.length / (Wav_.channels * 2 * Wav_.sampleRate);
        if (!(seconds > 0)) throw new Error('That sound is empty');
        if (seconds > this.maxSeconds() + 0.5) throw new Error(`That sound is longer than ${this.maxSeconds()} seconds`);

        const sound_cid = buildCid(ENTITY.SOUND);
        const file_path = `${sound_cid.slice(ENTITY.SOUND.length + 1)}.wav`;
        const dir       = this._houseDir();
        await fs.promises.mkdir(dir, { recursive: true });
        await fs.promises.writeFile(path.join(dir, file_path), bytes, { flag: 'wx' });
        try {
            await this.App.Database.run(
                `INSERT INTO sound (sound_cid, name, file_path, source, heading, is_loopable, is_missing, created_at)
                 VALUES (?, ?, ?, ?, ?, 0, 0, ?)`,
                [sound_cid, clean, file_path, _SOURCE_HOUSE, heading, new Date().toISOString()]);
        } catch (error) {
            await fs.promises.unlink(path.join(dir, file_path)).catch(() => {});
            throw error;
        }
        log(this.App, 'INFO', 'Sound', `Added sound "${clean}" (${seconds.toFixed(1)}s)`);
        await this.load();
        return this.shown(sound_cid);
    }

    /** Rename a house sound, or list it under another heading. The cid stays. */
    async update(sound_cid, { name, heading }) {
        const Sound_ = this._houseSound(sound_cid);
        const clean  = name !== undefined ? this._checkName(name, sound_cid) : Sound_.name;
        const next   = heading !== undefined ? (this._checkHeading(heading), heading) : Sound_.heading;
        await this.App.Database.run(`UPDATE sound SET name = ?, heading = ? WHERE sound_cid = ?`,
            [clean, next, sound_cid]);
        await this.load();
        return this.shown(sound_cid);
    }

    /**
     * Delete a house sound — REFUSED while anything plays it, naming what does.
     * Deleting it would not silence those steps (they fall back to the default
     * chime), but a fire routine quietly changing from a siren to a chime is
     * the wrong surprise; choosing another sound in each is the person's call.
     * `force: false` is the probe (useDeleteConfirm): it refuses the same way,
     * so the confirm only ever opens for a sound nothing uses.
     */
    async remove(sound_cid, { force = true } = {}) {
        const Sound_ = this._houseSound(sound_cid);
        const Owners_ = await ownersReferencing(this.App, sound_cid);
        if (Owners_.length > 0) {
            const names = [...new Set(await Promise.all(Owners_.map(O_ => cidName(this.App, O_.owner_cid))))];
            throw new Error(`"${Sound_.name}" is played by ${names.join(', ')} — choose another sound there first`);
        }
        if (!force) return { ok: true };

        // Its name outlives it, so a log line or a run report naming the cid
        // still reads as the sound it was.
        await this.App.RemovedNames.record([sound_cid], REMOVED_HOW.DELETED);
        await this.App.Database.run(`DELETE FROM sound WHERE sound_cid = ?`, [sound_cid]);
        await fs.promises.unlink(this.pathOf(Sound_)).catch(error => {
            if (error.code !== 'ENOENT') log(this.App, 'WARN', 'Sound', `Could not delete ${this.pathOf(Sound_)}`, error);
        });
        log(this.App, 'INFO', 'Sound', `Deleted sound "${Sound_.name}"`);
        await this.load();
        return { ok: true };
    }

    /** A sound as a client sees it — without where the server keeps its file. */
    shown(sound_cid) {
        const { root: _root, ...Shown_ } = this.SOUNDS.get(sound_cid) ?? {};
        return Shown_;
    }

    // ========================================================================
    // PRIVATE
    // ========================================================================

    static MAX_SECONDS_DEFAULT = 30;
    static MAX_NAME_LENGTH     = 60;

    /** A house sound by cid — a shipped one is never changed by the app. */
    _houseSound(sound_cid) {
        const Sound_ = this.SOUNDS.get(sound_cid);
        if (!Sound_) throw new Error('That sound is not in the library');
        if (Sound_.source !== _SOURCE_HOUSE) throw new Error('A sound that ships with the server cannot be changed');
        return Sound_;
    }

    /** A name to keep: trimmed, not empty, not too long, and nobody else's. */
    _checkName(name, own_cid = null) {
        const clean = String(name ?? '').trim();
        if (!clean) throw new Error('A sound needs a name');
        if (clean.length > Sound.MAX_NAME_LENGTH) throw new Error(`A sound's name can be at most ${Sound.MAX_NAME_LENGTH} characters`);
        const lower = clean.toLowerCase();
        if (this.list().some(S_ => S_.sound_cid !== own_cid && S_.name.toLowerCase() === lower)) {
            throw new Error(`There is already a sound called "${clean}"`);
        }
        return clean;
    }

    _checkHeading(heading) {
        if (!SOUND_HEADINGS.includes(heading)) throw new Error(`"${heading}" is not a heading`);
    }

    /** The shipped library. One reader of the config key, so one default. */
    _shippedDir() {
        return this.App.config?.sounds_dir || './sounds';
    }

    /**
     * The server's own library — outside the release, so an update keeps it.
     * The installer links ./house_sounds to <prefix>/sounds; a working
     * checkout has it as a plain (ignored) folder.
     */
    _houseDir() {
        return this.App.config?.house_sounds_dir || './house_sounds';
    }
}
