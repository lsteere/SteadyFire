// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// AUTO NAME
// ============================================================================
// Generates the name and description of records that can describe themselves
// from their own configuration — today watches, routines and services, by
// design more later.
//
// The convention is defined in shared/Utils.js: a leading "·" means "the server
// owns this text". There is no boolean column. The client's Auto toggle puts the
// marker there and takes it away — it is never typed — and while it is on the
// field is read-only. Because the generator owns the whole string, everything
// after the "·" is discarded and rebuilt — an auto name cannot be hand-tweaked.
//
// WHY THIS LIVES ON THE SERVER
// Derivation used to happen in the client editors at save time. That made an
// auto name a snapshot: it described the configuration as it stood the moment
// somebody pressed Save in that one editor. Rename a group, a mode, an alert or
// a location and every auto name mentioning it went quietly stale, because the
// only code able to rebuild those names was an editor nobody had open. Moving
// derivation here is what makes re-derivation possible at all — see refreshAll.
//
// Responsibilities:
// - Deciding whether a field is auto (isAutoName) and what to store meanwhile
// - Holding one deriver per entity — the registry is the extension point
// - Rebuilding a single record (refresh) or every auto-named record (refreshAll)
// - Sweeping after any command that could have changed a name it quotes
//
// Does NOT know about:
// - Which editor or client triggered a change
// - Protocol specifics — every device label goes through cidName()
// ============================================================================

import { BLOCK, STEP, STOP_WITH_ERROR, isBlockMarker, repeatSpec } from '../../../shared/RoutineBlocks.js';
import { COMMANDS, DAYS }               from '../../../shared/Shared.js';
import { ENTITY, parseId, baseCid } from '../../../shared/cid.js';
import { log, cidName, answerName, endpointIdentity, hardwareName, isAutoName, markAutoName, stripAutoName, AUTO_NAME_PREFIX, isEnabled } from '../../../shared/Utils.js';
import { resolveSourceDisplayValue }    from '../client/command/_shared.js';
import { cidExists }                    from '../storage/CidReferences.js';
import { PARAM_MARK, marksTarget, answerOf, routineDisplayName } from '../../../shared/RoutineParam.js';
import { NOTIFY_CHANNELS }              from '../../../shared/Notify.js';
import { withOffset, momentSpec }       from '../../../shared/TimeSpec.js';
import { loadSteps }                    from '../routine/Steps.js';

// How a Tell Someone step reaches a person, in English — this deriver's language
// (see the header: stored text is single-language, so it uses plain literals
// where the editor uses i18n). The words are the editor's own labels for the
// same ticks, because a description that invents a synonym for "TTS" describes a
// setting the user cannot find.
//
// ⚠ THE ORDER COMES FROM NOTIFY_CHANNELS, not from params: two steps ticked the
// same way must read the same however they were ticked, and that list is already
// the order the editor lists them under "How".
const _CHANNEL_WORDS = {
    app_notification: 'App',
    email:            'Email',
    sound:            'Sound',
    tts:              'TTS',
};

/**
 * Registry key for a SERVICE.
 *
 * Every other key is an ENTITY prefix, because every other auto-named record is
 * keyed by an entity cid it minted for itself. A service is keyed by its
 * protocol endpoint cid ("Matter.<fabric>.<node>.<endpoint>"), which has no
 * prefix of its own — so the key is spelled here instead, and matches the name
 * CID_REFERENCES already gives the same authority.
 */
export const ENDPOINT_ENTITY = 'endpoint';

// Commands after which auto-named text may no longer match reality. A derived
// string quotes the names of OTHER records — a group, a mode, an alert, a
// routine, a location, a device type — so renaming any of them is what makes a
// sweep necessary; editing the watch/routine itself is only the obvious half.
//
// Deliberately a list rather than "every mutating command": device control
// (turning a light on) also flows through the dispatcher, and sweeping on those
// would rebuild every name each time somebody touched a switch. A command
// missing from here costs a stale name until the next relevant edit, which is
// the old behaviour, not a new failure.
const REFRESH_AFTER = new Set([
    // The records themselves
    COMMANDS.WATCH_CREATE,   COMMANDS.WATCH_UPDATE,   COMMANDS.WATCH_DELETE,
    COMMANDS.ROUTINE_CREATE, COMMANDS.ROUTINE_UPDATE, COMMANDS.ROUTINE_DELETE,
    COMMANDS.SCHEDULE_ALLOW_CREATE, COMMANDS.SCHEDULE_ALLOW_UPDATE,
    COMMANDS.CURVE_CREATE, COMMANDS.CURVE_UPDATE,
    // A service is named by the same rename that can UNname it — handing the
    // field back to the server is a rename to blank, and the sweep is what
    // fills it in.
    COMMANDS.ENDPOINT_RENAME,
    // Names those records quote
    COMMANDS.GROUP_CREATE,   COMMANDS.GROUP_UPDATE,   COMMANDS.GROUP_DELETE,
    COMMANDS.MODE_CREATE,    COMMANDS.MODE_UPDATE,    COMMANDS.MODE_DELETE,
    COMMANDS.LOCATION_CREATE, COMMANDS.LOCATION_UPDATE, COMMANDS.LOCATION_DELETE, COMMANDS.LOCATION_MOVE,
    COMMANDS.DEVICE_UPDATE,
    // Service type labels come from the catalog, so editing it renames devices
    COMMANDS.CATALOG_UPDATE,
    // A holiday-anchored Allow segment's description quotes the date's name,
    // so renaming one of the user's dates is a rename an Allow's description
    // is quoting.
    COMMANDS.CALENDAR_SET_CUSTOM,
]);

// Sweeps coalesce: a save that fires several commands in a row should rebuild
// names once, after the last of them.
const _SWEEP_DEBOUNCE_MS = 400;

export class AutoName {

    constructor(app) {
        this.App = app;

        // entity → { table, key, fields, fallback, derive(cid) }
        // The extension point: an entity becomes auto-namable by appearing here
        // and nowhere else. Everything downstream — the write path, the sweep,
        // the "·" marker — is already generic.
        //
        // `fields` names the auto-namable columns, because not every record has
        // both: a service has a name and no description column at all, and the
        // sweep would have asked for one. A record's NAME is what a list shows,
        // so it is the field every entry must have; a description is optional.
        this._DERIVERS = {};
        this._sweepTimer = null;

        // A sweep names records from the DEVICE INDEX, and boot spends its whole
        // length filling that index one adapter at a time. Sweeping before it is
        // settled cannot name what has not arrived yet, so every such pass was a
        // full re-derivation of every record that ended in a page of "nothing can
        // name it yet" — self-healing, and pure noise. `_sweeping_enabled` holds
        // sweeps until Server says boot is done; `_sweep_owed` remembers that one
        // was asked for meanwhile, so the wait costs a delay and never a sweep.
        this._sweeping_enabled = false;
        this._sweep_owed       = false;

        this._registerWatch();
        this._registerRoutine();
        this._registerDevice();
        this._registerService();
        this._registerScheduleAllow();
        this._registerCurve();
    }

    // ------------------------------------------------------------------
    // Write path
    // ------------------------------------------------------------------

    /**
     * What to STORE for a name/description field right now, before derivation
     * has run. An auto field becomes a bare marker: it satisfies NOT NULL, it is
     * already correctly marked, and if derivation never runs the row still
     * reads as auto rather than as a name someone chose.
     *
     * Callers pass whatever the client sent. The old text is NOT consulted —
     * discarding it is the point (see the file header).
     *
     * ⚠ PASS THE FIELD FOR A DESCRIPTION. A blank description is a person saying
     * "none" and is stored as the blank it is; a blank name is a record nobody
     * has named and becomes the marker. See OPTIONAL_AUTO_FIELDS.
     */
    static pending(text, field = 'name') {
        return isAutoName(text, field) ? AUTO_NAME_PREFIX : String(text).trim();
    }

    /**
     * Rebuild one record's auto fields from its current configuration.
     * A custom field is never touched.
     *
     * Returns the text the record now carries — `{ name, description }` — so a
     * create/update handler can hand the derived wording straight back to the
     * client instead of the client having to guess it or re-fetch.
     */
    async refresh(entity, cid) {
        return (await this._refreshRow(entity, cid))?.text ?? null;
    }

    /** refresh() plus whether a write actually happened — what the sweep counts. */
    async _refreshRow(entity, cid) {
        const deriver = this._DERIVERS[entity];
        if (!deriver || !cid) return null;

        const row = await this.App.Database.get(
            `SELECT * FROM ${deriver.table} WHERE ${deriver.key} = ?`, [cid]
        );
        if (!row) return null;

        const current   = Object.fromEntries(deriver.fields.map(f => [f, row[f]]));
        const unchanged = { text: current, changed: false };

        const auto = deriver.fields.filter(f => isAutoName(row[f], f));
        if (auto.length === 0) return unchanged;

        let derived;
        let writes = auto;
        try {
            derived = await deriver.derive(cid);
        } catch (err) {
            // A record that cannot describe itself keeps the text it has. Showing
            // a stale name beats losing the name altogether.
            //
            // ⚠ "Nothing can name it YET" is not an error, and logging it as one
            // is how a sweep landing mid-boot turns a self-healing wait into a
            // page of red — one line per row, on a channel that can notify a
            // person. _label throws that case tagged, and the next sweep fixes
            // it; anything else is a real failure and still says so. A deleted
            // reference (`gone`) is not a failure either — the dangling flag is
            // what reports it.
            // ⚠ THE CID RIDES IN `data`, NOT IN THE SENTENCE. This branch fires
            // precisely when nothing can name the record, so no resolver can
            // rescue a cid written into the prose — scrubbing hands it straight
            // back. 736 of one live log's 20,000 lines were this one message.
            // The sentence says what happened; the handle stays a diagnostic.
            log(this.App, (err.transient || err.gone) ? 'DEBUG' : 'ERROR', 'autoname',
                `Could not derive a name for this ${entity}: ${err.message}`, { cid });
            if (!err.gone) return unchanged;

            // A name that is only the bare marker has nothing to keep (a copy of
            // a broken routine, left on Auto), so it takes the fallback rather
            // than reading as blank until somebody fixes the reference.
            writes = auto.filter(f => f === 'name' && deriver.fallback && !stripAutoName(row[f]));
            if (writes.length === 0) return unchanged;
            derived = {};
        }

        // Only `name` takes the fallback: a record has to be called something in
        // a list, while a description it cannot write is better left empty.
        const text = { ...current };
        for (const field of writes) {
            text[field] = markAutoName(
                field === 'name' ? (derived.name || deriver.fallback) : derived[field]
            );
        }

        if (deriver.fields.every(f => text[f] === row[f])) return unchanged;

        await this.App.Database.run(
            `UPDATE ${deriver.table} SET ${deriver.fields.map(f => `${f} = ?`).join(', ')}
              WHERE ${deriver.key} = ?`,
            [...deriver.fields.map(f => text[f]), cid]
        );
        // ⚠ THE ROW IS NOT ALWAYS WHAT THE CLIENT READS. Most auto-named records
        // are answered from the database, so the UPDATE above is the whole job;
        // a curve is answered from a MEMORY MAP, and a description written only
        // to the row is invisible until the next restart. `applied` is how an
        // owner that caches its rows hears about a write it did not make — the
        // save path already tells its own map (Curve._describe), this is the
        // sweep path saying the same thing.
        await deriver.applied?.(cid, text);
        return { text, changed: true };
    }

    /**
     * Rebuild every auto-named record.
     *
     * A sweep rather than a reference walk, and that is the deliberate choice:
     * following "who mentions this group" would need a map of every way one
     * record can quote another, kept in step with every future deriver. Getting
     * that map wrong fails silently — as a name that never updates, which is
     * indistinguishable from the bug this whole change exists to fix. At this
     * system's scale (tens of records) the whole pass is cheaper than the
     * bookkeeping, and it cannot miss a reference it was never told about.
     */
    async refreshAll() {
        let changed = 0;
        for (const [entity, deriver] of Object.entries(this._DERIVERS)) {
            // The marker is BOUND, not embedded, so shared/Utils.js is the only
            // place the character is written down. It is not a LIKE wildcard, so
            // the pattern matches it literally with no ESCAPE clause.
            const marked = `${AUTO_NAME_PREFIX}%`;
            const rows = await this.App.Database.all(
                `SELECT ${deriver.key} AS cid FROM ${deriver.table}
                  WHERE ${deriver.fields.map(f => `${f} LIKE ? OR ${f} IS NULL`).join(' OR ')}`,
                deriver.fields.map(() => marked)
            );
            for (const row of rows) {
                if ((await this._refreshRow(entity, row.cid))?.changed) changed++;
            }
        }
        if (changed > 0) {
            log(this.App, 'INFO', 'autoname', `Rebuilt ${changed} auto-generated name(s)`);
        }
        return changed;
    }

    /**
     * Called from the command dispatcher after every successful command — the
     * one hook, so a command added later cannot forget to maintain names. Only
     * the commands in REFRESH_AFTER actually schedule a sweep.
     */
    noteCommand(command) {
        if (!REFRESH_AFTER.has(command)) return;
        this.sweepSoon();
    }

    /**
     * Schedule a sweep for something that is NOT a command.
     *
     * A protocol sync is the case that needs this: commissioning a node creates
     * its services, and nothing a user typed did it. Sweeping remains SAFE at any
     * moment — a deriver that cannot resolve throws rather than writing, so a
     * sweep landing mid-sync leaves those rows as they were. That is the safety
     * net, not the plan: _runSweep waits for the index to settle so the net is
     * not what boot relies on.
     */
    sweepSoon() {
        this._sweep_owed = true;
        if (!this._sweeping_enabled) return;   // startSweeping() runs the owed one

        clearTimeout(this._sweepTimer);
        this._sweepTimer = setTimeout(() => this._runSweep(), _SWEEP_DEBOUNCE_MS);
        this._sweepTimer.unref?.();
    }

    /**
     * Open the gate, once, when boot has finished bringing every adapter up.
     *
     * Until then the index is still being filled, and a name derived from a
     * half-filled index is not wrong — it is REFUSED, which is why nothing was
     * ever damaged. What it cost was a boot-long stream of DEBUG lines saying so,
     * plus a full re-derivation pass behind each one.
     */
    startSweeping() {
        if (this._sweeping_enabled) return;
        this._sweeping_enabled = true;
        this.sweepIfOwed();
    }

    /** Re-arm a sweep that was deferred. Does nothing when none is owed. */
    sweepIfOwed() {
        if (this._sweep_owed) this.sweepSoon();
    }

    /**
     * Run the owed sweep — unless a full sync is rebuilding the index right now.
     *
     * Boot is not the only time the index is unsettled: an adapter reconnect and
     * a re-commission both run syncAdapter(), which CLEARS the fabric's entries
     * before refilling them. The sweep stays owed and SyncService re-arms it when
     * the last sync in flight finishes.
     */
    _runSweep() {
        if (this.App.SyncService?.isSyncing()) return;

        this._sweep_owed = false;
        this.refreshAll().catch(err =>
            log(this.App, 'ERROR', 'autoname', `Sweep failed`, err));
    }

    // ------------------------------------------------------------------
    // Shared label helpers
    // ------------------------------------------------------------------

    /**
     * Turn "the name of this cid, or nothing" into text a NAME may contain.
     *
     * Every label in a derived name comes through here, because every resolver
     * this class uses has the same fallback: when it cannot find the record, it
     * hands back the cid. That is correct for its own callers — scrubbing
     * free-form text must leave an unrecognised token alone — and wrong for a
     * name, where the user ends up reading "Group.019f26da-7c0c-7e6d-…". A cid
     * must never reach a user, so a resolver's fallback can never be a name.
     *
     * The two ways a lookup comes back empty are different facts, and this is
     * where they are told apart:
     *
     *   gone         the authority says the record was deleted. THROW, tagged
     *                `gone`, so _refreshRow keeps the text the record already
     *                has. That text is the only place left that says what the
     *                record acted on — writing "(deleted)" over it turned two
     *                routines on one garage kit into "(deleted) — Open" and
     *                "(deleted) — Close" — and CID_REFERENCES has already flagged
     *                the record dangling, which is what says it is broken.
     *                Re-pointing or removing the reference re-derives it.
     *                ★ Rare since RemovedNames: cidName answers a removed
     *                record with the name it had, so a name quoting it keeps
     *                deriving the same words. Only a record removed before
     *                that ledger existed — no name on file — reaches here.
     *   unresolvable the record exists but nothing can name it right now — an
     *                index still loading, a protocol that has not come up. THROW,
     *                so _refreshRow keeps the text the record already has. A cold
     *                index used to rewrite every name in the database to raw cids
     *                here; refusing to write is what makes that impossible.
     *
     * A name BORROWED from another record drops that record's own marker: it
     * says "the server wrote this text" and belongs to the record it marks, not
     * to every record mentioning it. Left in, a watch running an auto-named
     * routine reads 'Runs "*Valve (Garage) — Off"', marking the wrong thing.
     */
    async _label(cid, resolved) {
        if (resolved && resolved !== cid) return stripAutoName(resolved);
        if (!(await cidExists(this.App, cid))) {
            const gone = new Error('something it names was deleted');
            gone.gone = true;
            gone.cid  = cid;
            throw gone;
        }

        // Tagged, because this branch is transient BY DEFINITION — the record is
        // there and only the naming is not ready yet. _refreshRow logs it
        // quietly for that reason; the write it refuses is the point, not a
        // failure worth waking anybody for.
        // No cid in the text — this message is logged, and the one thing known
        // here is that the cid resolves to nothing, so printing it would put a
        // raw one in front of a person. The caller carries it as data.
        const wait = new Error('nothing can name it yet');
        wait.transient = true;
        wait.cid = cid;
        throw wait;
    }

    /**
     * The human label for whatever a source or action points at.
     *
     * Targets are stored at attribute depth ("…endpoint.cluster.attribute"), but
     * a name wants the SERVICE ("Motion Sensor - Kitchen"), not the attribute
     * path — so the cid is trimmed to its endpoint before resolving. Group
     * targets carry a ":attribute_id" suffix that is likewise not part of any
     * name. Everything goes through cidName(), the one cid→text resolver, so an
     * auto name reads the way logs and alerts read.
     */
    async _targetLabel(target_cid) {
        if (!target_cid) return '?';

        // "Group.<uuid>:<attribute_id>" — trim the pinned attribute.
        const cid = baseCid(target_cid);

        const { endpoint_cid, depth } = parseId(cid);
        const resolvable = depth >= 4 ? endpoint_cid : cid;
        return this._label(resolvable, await cidName(this.App, resolvable));
    }

    /**
     * The value a write_attribute step sets, as text.
     *
     * The mark and a missing value print as the SAME "?" — the glyph this class
     * has always used for a value it cannot read — which is why the parameter
     * mark needs no case of its own: the derived name ends "…Setpoint (?)", the
     * placeholder each caller's answer is hung off ("…Setpoint (?=71 °F)").
     *
     * A group target names no cluster, so its value prints as stored.
     */
    _attrValueText(action) {
        const value = action.args?.value;
        if (value === undefined || value === PARAM_MARK) return PARAM_MARK;

        const { protocol, cluster_id } = parseId(action.target_cid ?? '');
        return this.App.ValueResolver?.displayOf(
            protocol, cluster_id, action.attribute_id, value) ?? String(value);
    }

    /** Name of a routine — see _label for what an empty lookup means. */
    async _routineName(routine_cid) {
        if (!routine_cid) return '?';
        const row = await this.App.Database.get(
            `SELECT name FROM routine WHERE routine_cid = ?`, [routine_cid]);
        return this._label(routine_cid, row?.name);
    }

    /** Name of a mode — see _label for what an empty lookup means. */
    async _modeName(mode_cid) {
        if (!mode_cid) return '?';
        return this._label(mode_cid, (await this.App.Mode?.getModeById?.(mode_cid))?.name);
    }

    // ------------------------------------------------------------------
    // WATCH
    // ------------------------------------------------------------------

    _registerWatch() {
        this._DERIVERS[ENTITY.WATCH] = {
            table:    'watch',
            key:      'watch_cid',
            fields:   ['name', 'description'],
            fallback: 'Watch',
            derive:   (cid) => this._deriveWatch(cid),
        };
    }

    async _deriveWatch(watch_cid) {
        const sources = await this.App.Database.all(
            `SELECT * FROM watch_source WHERE watch_cid = ?
             ORDER BY evaluation_order, created_at`, [watch_cid]
        );
        const isScheduleDo = sources.some(s => s.fire_mode === 'schedule_do');

        // ── Name ──────────────────────────────────────────────────────────
        // A condition watch names itself after the condition that fires it; a
        // Do schedule has no single condition to name, so it says what it is.
        // Several Whens on ONE device — a fob's buttons, a switch's On and Off —
        // have no single condition either, but they do have one device, and
        // that is what the watch is about.
        let name = null;
        if (isScheduleDo) {
            name = 'Schedule';
        } else if (sources.length > 1) {
            const targets = new Set();
            for (const s of sources) targets.add(await this._targetLabel(s.target_cid));
            name = targets.size === 1 ? [...targets][0] : await this._sourceSummary(sources[0]);
        } else if (sources[0]) {
            name = await this._sourceSummary(sources[0]);
        }

        // ── Description ───────────────────────────────────────────────────
        const parts = [];

        // The "when <condition>" clause is deliberately absent for a condition
        // watch: the NAME is already that condition, so repeating it here would
        // make every such watch describe itself twice. A Do schedule keeps its
        // schedule line, which is not a condition and so does not repeat.
        if (isScheduleDo) {
            const times = this._momentsText(sources);
            if (times) parts.push(times);
        }

        const modeCids = await this._watchModeCids(watch_cid);
        if (modeCids.length > 0) {
            const names = [];
            for (const cid of modeCids) names.push(await this._modeName(cid));
            parts.push(`in ${names.join('/')} mode`);
        }

        // What a condition watch runs, across all its Whens — each source owns
        // its own Run (3009), and a routine two Whens share is named once. A Do
        // schedule's rows are named by the grid, not here.
        if (!isScheduleDo) {
            const runs = await this.App.Database.all(
                `SELECT a.action_cid
                   FROM action a
                   JOIN watch_source s ON s.source_cid = a.owner_cid
                  WHERE s.watch_cid = ?
                  GROUP BY a.action_cid
                  ORDER BY MIN(s.evaluation_order), MIN(a.execution_order)`, [watch_cid]
            );
            const names = [];
            for (const run of runs) names.push(`"${await this._runName(run.action_cid)}"`);
            if (names.length > 0) parts.push(`runs ${names.join(', ')}`);
        }

        const text = parts.join(', ');
        return {
            name,
            description: text ? text.charAt(0).toUpperCase() + text.slice(1) : null,
        };
    }

    /**
     * A Do schedule's time-frames: "Weekdays at 06:00, 22:00; Weekends at 09:00".
     * Times that land on the same days are said together. Held time-frames are
     * left out, as an Allow's held segments are — the description says what the
     * schedule DOES. Null when none is in force.
     */
    _momentsText(sources) {
        const frames = sources.filter(s => isEnabled(s.enabled))
            .map(s => {
                const spec = momentSpec(s);
                return { days: _recurrenceWords(this._momentRecurrence(spec)), time: _specWords(spec) };
            })
            .filter(f => f.days && f.time);
        if (frames.length === 0) return null;

        const timesByDays = new Map();
        for (const { days, time } of frames.slice(0, _POINTS_SHOWN)) {
            const times = timesByDays.get(days) ?? timesByDays.set(days, []).get(days);
            times.push(time);
        }
        const text = [...timesByDays].map(([days, times]) => `${days} at ${times.join(', ')}`).join('; ');
        const more = frames.length - _POINTS_SHOWN;
        return more > 0 ? `${text}, +${more} more` : text;
    }

    /**
     * The days a Do moment lands on, in the shape an Allow segment's recurrence
     * has, so one reader words both. The reading is ScheduleDoEngine's
     * (nextMomentEdge): a special date replaces the days, and no `days` is every day.
     */
    _momentRecurrence(spec) {
        if (!spec) return null;
        if (spec.special_date) {
            const { special_date_cid, offset_days } = spec.special_date;
            return { type: 'holiday', name: this.App.Calendar?.nameOf(special_date_cid) ?? null, offset_days };
        }
        const days = Array.isArray(spec.days)
            ? spec.days.reduce((mask, day) => mask | (1 << day), 0)
            : DAYS.ALL;
        return { type: 'weekly', days, holidays: spec.holidays };
    }

    /**
     * What one entry in a watch's run list is called.
     *
     * A run is a routine OR an alert — `action` stores both and tells them apart
     * ★ Every action_cid is a 'Rout.…' now (migration 2036), so this no longer
     * forks on the prefix. It once did — a watch whose only action was an alert
     * described itself as running nothing at all, on a card sitting next to the
     * alert it very much did run — and that JOIN-to-`routine`-alone bug is worth
     * remembering if a second kind ever returns to the `action` table.
     */
    async _runName(action_cid) {
        return this._routineName(action_cid);
    }

    /** The mode cids on a watch's mode modifier ([] when it has none). */
    async _watchModeCids(watch_cid) {
        const Mods = await this.App.Watch.readMods(watch_cid);
        return Mods.get('mode') ?? [];
    }

    /** "Motion Sensor - Kitchen → Occupied" — one condition, as the user set it. */
    async _sourceSummary(source) {
        if (!source.target_cid) return null;
        const value = await resolveSourceDisplayValue(this.App, source)
                      ?? source.internal_value ?? '?';
        return `${await this._targetLabel(source.target_cid)} → ${value}`;
    }

    // ------------------------------------------------------------------
    // ROUTINE
    // ------------------------------------------------------------------

    _registerRoutine() {
        this._DERIVERS[ENTITY.ROUTINE] = {
            table:    'routine',
            key:      'routine_cid',
            fields:   ['name', 'description'],
            fallback: 'Routine',
            derive:   (cid) => this._deriveRoutine(cid),
        };
    }

    async _deriveRoutine(routine_cid) {
        const actions = await loadSteps(this.App.Database, routine_cid);
        if (actions.length === 0) return { name: null, description: null };

        // The name leads with the DEVICE ("Lamp - Kitchen — On") because a list
        // of routines is scanned by what each one acts on. The description spells
        // out every step in order, so it leads with the verb instead.
        const summaries = [];
        for (const action of actions) summaries.push(await this.actionSummary(action, false));

        // Named after the first step that DOES something: "If" leads a routine
        // that checks before it acts, and says nothing about what it acts on.
        const first = actions.find(a => !isBlockMarker(a)) ?? actions[0];
        return {
            name:        await this.actionSummary(first, true),
            description: summaries.join(' → '),
        };
    }

    /**
     * One routine action in words.
     *
     * ★ ONE FLAG, ONE QUESTION: `forName` is "is this the routine's NAME", and
     * both of the differences are DERIVED from it rather than passed alongside
     * it — the name leads with the device ("Lamp — On"), and the description is
     * the side with room to spell a step's settings out.
     */
    async actionSummary(action, forName) {
        const compose = async (verb, detail) => {
            const suffix = detail ? ` (${detail})` : '';
            const label  = await this._targetLabel(action.target_cid);
            return forName ? `${label} — ${verb}${suffix}` : `${verb} — ${label}${suffix}`;
        };

        switch (action.action_type) {
            case STEP.WRITE_ATTRIBUTE: {
                // A marked value prints as "?" and so does a missing one — the
                // same glyph this function has always used for a value it can't
                // read, and the reason the mark needs no special case here. The
                // derived name therefore ends "…Setpoint (?)", which is exactly
                // the placeholder routineDisplayName() hangs each caller's value
                // off at the call sites: "…Setpoint (?=72)".
                //
                // ⚠ String() IS NOT ENOUGH FOR A NUMBER. The value stored is the
                // system's (21.666… °C for a setpoint typed as 71 °F), so the
                // raw spelling would put a sixteen-digit float in a name. The
                // dictionary already knows how to print it — precision and unit
                // — and that is the same rule every reading is reported with.
                return await compose(`Set ${_toWords(action.command || 'Attribute')}`,
                                     this._attrValueText(action));
            }
            case STEP.COMMAND: {
                const detail = (await Promise.all(Object.entries(action.args ?? {}).map(async ([k, v]) => {
                    // A curve argument is a lookup table, not a value to print;
                    // a sound is stored as its cid, and printed as its name.
                    const shown = (v && typeof v === 'object' && Array.isArray(v.curve)) ? 'By time of day'
                        : (typeof v === 'string' && v.startsWith(`${ENTITY.SOUND}.`)) ? await cidName(this.App, v)
                        : v;
                    return `${_toWords(k)}: ${shown}`;
                }))).join(', ');
                return await compose(_toWords(action.command || '?'), detail);
            }
            case STEP.DELAY: {
                const s = (action.delay_ms ?? 0) / 1000;
                return `Wait ${s} second${s === 1 ? '' : 's'}`;
            }
            case STEP.RUN_ROUTINE: {
                // A routine calling a routine is a caller like any other, so this
                // line answers the "?" the called routine is named after:
                // "Run routine: Cool To (?=73)". Supplying nothing (an ordinary
                // routine, or the mark passed straight down a chain) leaves the
                // name as it stands.
                // A mode answer is a cid, named through answerName.
                const answer = answerOf(action);
                const name   = await this._routineName(action.target_routine_cid);
                return `Run routine: ${routineDisplayName(name, answer !== undefined, await answerName(this.App, answer))}`;
            }
            // ⚠ THE NAME IS THE STEP AND DELIBERATELY NOT ITS AUDIENCE. A name
            // wants the step's identity, not its settings — same shape as
            // 'clear_mode' below — and the audience has real rules behind it (an
            // app-only step stores none because it HAS none, so printing one
            // would mean re-deriving that reasoning here, a second copy of what
            // the editor's row already says once).
            //
            // ★ THE DESCRIPTION ANSWERS "HOW", because every other step spells
            // its settings out there and this one read as the only step with no
            // configuration at all: three routines all describing themselves
            // "Tell Someone" while one emails, one sounds a siren and one speaks.
            // The channels are the one part that needs no rules to state — they
            // are ticked, stored and printed as ticked.
            //
            // `notify` was missing entirely before that: a live action type with
            // rows on the box, so a routine auto-named from one was called
            // "notify" — the code word, leaked through `default` onto a screen.
            case STEP.NOTIFY: {
                if (forName) return 'Tell Someone';
                const how = NOTIFY_CHANNELS
                    .filter(c => (action.channels ?? []).includes(c))
                    .map(c => _CHANNEL_WORDS[c])
                    .join(' + ');
                // No readable channel (an unsaveable row, or one written around
                // notifyProblem) says nothing rather than "by" and a blank.
                return how ? `Tell Someone by ${how}` : 'Tell Someone';
            }
            case STEP.SET_MODE:
                // ⚠ THE MARK IS NOT A CID AND MUST NOT BE RESOLVED. _modeName
                // would hand "?" to _label, where cidExists answers true for
                // anything it does not track — so the lookup would throw
                // `transient` and _refreshRow would refuse to write the name at
                // all, leaving a parameterized step permanently unnamed. Same
                // answer the marked attribute value and the marked command
                // already give: the mark IS the text, and it is the "?"
                // routineDisplayName then answers with the caller's mode.
                return `Change mode: ${marksTarget(action)
                    ? PARAM_MARK
                    : await this._modeName(action.target_cid)}`;
            case STEP.CLEAR_MODE:
                return 'Clear active mode';
            // The block markers. The tests themselves are not spelled out — a
            // description long enough to carry them is one nobody reads.
            case BLOCK.IF:   return 'If';
            case BLOCK.ELSE: return 'Else';
            case BLOCK.END:  return 'End';
            // How many is the whole of what makes one Repeat differ from
            // another — "Repeat" alone would name every loop the same.
            case BLOCK.REPEAT: {
                const Spec_ = repeatSpec(action);
                if (!Spec_) return 'Repeat';
                return Spec_.times != null
                    ? `Repeat ${Spec_.times} time${Spec_.times === 1 ? '' : 's'}`
                    : `Repeat for ${Spec_.seconds} second${Spec_.seconds === 1 ? '' : 's'}`;
            }
            case BLOCK.END_REPEAT: return 'End Repeat';
            // The message is the step's reason, not its identity — same rule
            // as Tell Someone's sentence.
            case STOP_WITH_ERROR: return 'Stop with error';
            default:
                return action.action_type ?? 'Unknown action';
        }
    }

    // ------------------------------------------------------------------
    // DEVICE
    // ------------------------------------------------------------------
    // A device names itself after the HARDWARE — the name the hardware reports
    // for itself if it has one, else the vendor's identity for it ("Eve
    // Energy"): what its owner recognises on a shelf or in the vendor's app.
    // hardwareName in shared/Utils.js is the rule. Its services name themselves after their types; those are
    // two different questions with two different answers, and the device row is
    // where the first one now lives.
    //
    // Every `device` row is a real node (groups and kits are their own tables),
    // so there is no shape here that has no hardware to be named after.
    //
    // No description: `device` has no such column, and a device has nothing to
    // say about itself that its product identity does not already say.

    _registerDevice() {
        this._DERIVERS[ENTITY.DEVICE] = {
            table:    'device',
            key:      'device_cid',
            fields:   ['name'],
            fallback: 'Device',
            derive:   (cid) => this._deriveDevice(cid),
        };
    }

    /**
     * ★ SAME COLD-INDEX HAZARD AS _deriveService — see the block there.
     *
     * The hardware identity comes from the adapter, which loses it while a
     * sync rebuilds its state (the node index, Matter's sync cache). Falling
     * back to the "Device" fallback then would rename every device in the database
     * to the word "Device" the first time a sweep landed in that window. So an
     * unindexed node resolves to nothing, _label throws transient, _refreshRow
     * keeps the text the row already has, and the next sweep names it.
     */
    async _deriveDevice(device_cid) {
        // The DEVICE's identity, not its node's — a bridged child's node is its
        // bridge's (see Device.hardwareIdentity).
        const Identity_ = await this.App.Device?.hardwareIdentityOf(device_cid);

        // NOT KNOWN YET is the transient case, and the only one that may
        // refuse to write: ask _label, which throws so the row keeps its text.
        if (!Identity_) return { name: await this._label(device_cid, null) };

        // Known, but the protocol never told us what the hardware is. That is
        // a PERMANENT answer, not a wait — some nodes simply report no product
        // name — so it returns empty and lets _refreshRow apply the fallback.
        // Throwing here instead would leave the row on its bare "·" marker
        // forever, re-derived and re-refused on every sweep for all time.
        return { name: hardwareName(Identity_) };
    }

    // ------------------------------------------------------------------
    // SERVICE
    // ------------------------------------------------------------------
    // A service names itself after what it IS — its type, plus whatever name the
    // protocol already gave it. That is the same string the card has always
    // shown for an unnamed service; what changes is that it is now STORED, and
    // so is finally distinguishable from a name a person typed. Rows reading
    // "Contact Sensor 1" beside "Tuna" were the reason: both were plain text in
    // one column, and nothing could tell which one somebody had chosen.
    //
    // ⚠ THE TYPE IS THE WHOLE ANSWER, sibling count included. A device's ONLY
    // service used to borrow the vendor identity instead (serviceIdentity's
    // `sole` flag), because the card WAS the service and had to read as the
    // device. That is gone: the DEVICE row carries the vendor identity now, so
    // "Light" under "Eve Energy" is two names for two things rather than one
    // name doing double duty. See productIdentity in shared/Utils.js.
    //
    // No description: device_service has no such column, and a service has
    // nothing to say about itself that its type does not already say.

    _registerService() {
        this._DERIVERS[ENDPOINT_ENTITY] = {
            table:    'device_service',
            key:      'endpoint_cid',
            fields:   ['name'],
            fallback: 'Service',
            derive:   (cid) => this._deriveService(cid),
        };
    }

    /**
     * ★★ THE ONE THING THIS MUST NOT DO IS GUESS.
     *
     * Its whole input is the DeviceService index, and a boot sync EMPTIES that
     * index before refilling it (see SyncService). Every other deriver reads
     * records that sit still; this one reads the one structure that is briefly
     * and legitimately empty on every restart. A fallback here — the "Service"
     * that endpointIdentity() hands back for an endpoint with no type — would
     * therefore rename every service in the database to the word "Service" the
     * first time a sweep landed in that window, silently, exactly as a cold
     * index once rewrote 11 of 13 auto names to raw cids.
     *
     * So an unindexed or untyped endpoint resolves to nothing and _label throws,
     * which makes _refreshRow keep the text the row already has. The next sweep
     * names it. (The `gone` branch is unreachable from the sweep — the row
     * came from device_service, which is the authority for whether a service
     * exists — but refresh() can be called with anything, so _label still asks.)
     */
    async _deriveService(endpoint_cid) {
        const Endpoint = this.App.DeviceService?.getEndpoint?.(endpoint_cid);
        if (!Endpoint?.endpoint_type_name) return { name: await this._label(endpoint_cid, null) };

        return {
            name: await this._label(endpoint_cid, endpointIdentity(this.App, Endpoint)),
        };
    }

    // ------------------------------------------------------------------
    // ALLOW SCHEDULE  /  TIME-CURVE
    // ------------------------------------------------------------------
    // ★★ DESCRIPTION ONLY, AND THAT IS THE WHOLE POINT. `fields` names the
    // columns the server may write, so leaving 'name' out of it is how a record
    // says "my name is the user's". Both of these are met in a PICKLIST — a
    // watch reaches for an Allow by name, a service reaches for a curve by name
    // — and a name derived from segments or sun anchors is a sentence, which is
    // the one thing a picklist row cannot be. The description is the half that
    // can afford the length, and it is the half nobody wants to type twice after
    // moving a time by ten minutes.
    //
    // ★★ THE CURVE DERIVER IS BACK BY USER DECISION (2026-09-04), reversing
    // migration 2083 — which had removed it on the grounds that a curve is
    // nothing but its points and cardCurve already drew every one of them
    // through specLabel, live and in the reader's own clock format. The
    // derived sentence is an OFFER, not an imposition: the Auto toggle beside
    // the field is what puts the marker there, and anyone who wants the box for
    // what the points cannot say — "Kitchen counters, bright for cooking" —
    // types in it and keeps it.
    //
    // ★★ AND IT IS NO LONGER MERELY AN OFFER (2026-09-12). cardCurve's own
    // point list is GONE: it was the one card in the set whose top line carried
    // the DETAIL rather than a count (the watch, routine and Allow cards all
    // say "(3 actions) (1 watch)" there), so an auto-described curve stated its
    // points twice, in two different vocabularies. The description is now the
    // only place a curve's points appear on a card, which makes this deriver
    // load-bearing — re-remove it and the card goes blank below the name.
    // Do not re-remove this on 2083's reasoning; that reasoning was heard,
    // answered, and has now had its premise taken away.
    //
    // ⚠ THE ACCEPTED COST IS THE CLOCK. One stored string serves every reader,
    // so the times here are the stored 24h ones while `time_format` stays
    // per-user — measured on this server: three accounts on 12h, one on 24h, and
    // at least one of them reads a clock that is not theirs. A Do schedule's
    // description pays it too (_momentsText). Weighed and taken in exchange for
    // the card saying one thing once.
    //
    // Neither quotes another record's name, with one exception — a holiday
    // segment names its holiday — so nothing outside the record itself can make
    // these stale except a holiday rename, which REFRESH_AFTER covers.

    _registerScheduleAllow() {
        this._DERIVERS[ENTITY.SCHEDULE_ALLOW] = {
            table:  'schedule_allow',
            key:    'schedule_allow_cid',
            fields: ['description'],
            derive: (cid) => this._deriveScheduleAllow(cid),
        };
    }

    /** "Every day, 00:00 to 12:00; Weekdays, Sunset −30m to 23:00" */
    async _deriveScheduleAllow(schedule_allow_cid) {
        const schedule = await this.App.ScheduleAllow?.getById?.(schedule_allow_cid);
        // Held segments are left out: the description says what the schedule
        // DOES, and a held row does nothing. getById hands over every segment
        // because the editor needs to see the held ones — this deriver is the
        // caller that has to narrow it back down.
        const parts = (schedule?.segments ?? []).filter(seg => isEnabled(seg.enabled))
            .map(seg => _segmentWords(seg)).filter(Boolean);
        return { description: parts.length ? parts.join('; ') : null };
    }

    _registerCurve() {
        this._DERIVERS[ENTITY.CURVE] = {
            table:  'curve',
            key:    'curve_cid',
            fields: ['description'],
            derive:  (cid)       => this._deriveCurve(cid),
            // Curve is the one owner that answers from memory rather than from
            // the row — see the `applied` note in _refreshRow.
            applied: (cid, text) => this.App.Curve?.applyDescription?.(cid, text.description),
        };
    }

    /** "Sunrise +15m → 0%, 10:30 → 100%, Sunset → 50%" */
    async _deriveCurve(curve_cid) {
        // The in-memory map, not the row: Curve holds the parsed rows and is the
        // authority the follower reads, so describing from anywhere else would
        // be describing a second copy.
        const curve = this.App.Curve?.getById?.(curve_cid);
        const rows  = curve?.rows ?? [];
        if (rows.length === 0) return { description: null };

        // TIME first, then the level it goes to — the way every other surface
        // that draws a curve point says it (curveEditor's rows, the chart's
        // x-axis), and the way the point is ordered. "100% at 10:30" inverts
        // the key the rows are sorted by and reads backwards beside them.
        const words = rows.map(r =>
            `${_specWords(r.from) ?? '?'} → ${_curveValueWords(r.value, curve.value_type)}`);

        // A curve is a handful of points, but nothing stops it being thirty, and
        // a description is read in a card-width line. Past a few, the shape is
        // the first ones plus how many more there are.
        //
        // Joined with ", " and NOT with " · ": `·` is AUTO_NAME_PREFIX, the
        // cards print a description with its marker still on, and a dot
        // separator would make the flag indistinguishable from a delimiter.
        return {
            description: words.length > _POINTS_SHOWN
                ? `${words.slice(0, _POINTS_SHOWN).join(', ')}, +${words.length - _POINTS_SHOWN} more`
                : words.join(', '),
        };
    }
}

// ============================================================================
// Local helpers
// ============================================================================

/** "MoveToLevel" → "Move To Level" */
function _toWords(str) {
    if (!str) return '';
    return str
        .replace(/([A-Z])/g, ' $1')
        .replace(/^\s/, '')
        .replace(/^(.)/, s => s.toUpperCase());
}

// How many of a curve's points, or a Do schedule's time-frames, a description
// spells out before it counts the rest instead.
const _POINTS_SHOWN = 5;

const _DAY_ABBR   = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const _MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
                     'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * One time anchor as text: "20:00", "Sunset", "Sunset −30m".
 *
 * The same three shapes serve an Allow segment's ends, a curve point's start and
 * a Do moment — one spec kind stored in three tables — so one reader describes all.
 * Null (an Allow's "no start" / "no end") is the CALLER's to name, because the
 * two callers name it differently: a missing end of a window is midnight, a
 * missing curve anchor is a broken row.
 */
function _specWords(spec) {
    if (!spec) return null;
    if (spec.type === 'fixed') return spec.time ?? null;
    if (spec.type !== 'sunrise' && spec.type !== 'sunset') return null;

    // ★ CAPITALIZED, and the shape comes from shared/TimeSpec — because the
    // editor one screen away prints the same anchor through specLabel, off the
    // `timespec.sunrise` / `timespec.sunset` labels, which are capitalized for
    // the picker they also fill. This used to read `sunset−30m` against the
    // editor's `Sunset −30m`: the same point, spelled two ways, one line apart.
    // Mid-sentence in an Allow description ("00:00 to Sunset −30m") that
    // capital is the deliberate price of agreeing with what the user just
    // picked; the Allow editor's own frame summary says it the same way.
    return withOffset(spec.type === 'sunrise' ? 'Sunrise' : 'Sunset', spec.offset_minutes);
}

/** A day-of-week bitmask as words: "Every day", "Weekdays", "Mon, Wed, Fri". */
function _dayWords(mask) {
    const bits = Number(mask) || 0;
    if (bits === DAYS.ALL)      return 'Every day';
    if (bits === DAYS.WEEKDAYS) return 'Weekdays';
    if (bits === DAYS.WEEKENDS) return 'Weekends';
    const days = _DAY_ABBR.filter((_, i) => bits & (1 << i));
    return days.length ? days.join(', ') : null;
}

/** Which days an Allow segment or a Do moment lands on. */
function _recurrenceWords(r) {
    if (!r) return null;
    if (r.type === 'weekly') {
        const days = _dayWords(r.days);
        if (!days) return null;
        // The holiday rule changes WHICH of those days count, so it belongs to
        // this half rather than reading as part of the window.
        // Parenthesised, because the day list is itself comma-separated: "Sun,
        // Tue, Thu, holidays only" reads as a fourth day.
        if (r.holidays === 'skip') return `${days} (except holidays)`;
        if (r.holidays === 'only') return `${days} (holidays only)`;
        return days;
    }
    if (r.type === 'date') {
        const date = `${_MONTH_ABBR[(r.month ?? 1) - 1] ?? '?'} ${r.day ?? '?'}`;
        return r.year ? `${date}, ${r.year}` : date;
    }
    if (r.type === 'holiday') {
        const offset = Number(r.offset_days ?? 0);
        if (!offset) return r.name ?? null;
        const days = Math.abs(offset) === 1 ? 'day' : 'days';
        return `${offset > 0 ? offset : -offset} ${days} ${offset > 0 ? 'after' : 'before'} ${r.name ?? '?'}`;
    }
    return null;
}

/** One Allow segment: the days it lands on, then the window within the day. */
function _segmentWords(seg) {
    const when = _recurrenceWords(seg?.recurrence);
    if (!when) return null;
    // A null end is midnight and a null start is the top of the day — the same
    // reading ScheduleAllow's occurrence math applies (see its file header), so
    // an all-day segment describes itself as the whole day rather than as blank.
    const from = _specWords(seg.start_spec) ?? '00:00';
    const to   = _specWords(seg.end_spec)   ?? '24:00';
    // "to" rather than a dash: an end can be "Sunset −30m", and a dash between
    // two anchors that already carry signs is unreadable.
    return `${when}, ${from} to ${to}`;
}

/** A curve point's value, in the unit its curve is dialled in. */
function _curveValueWords(value, value_type) {
    return value_type === 'level_percent' ? `${value}%` : String(value);
}
