// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// AUTO NAME
// ============================================================================
// Generates the name and description of records that can describe themselves
// from their own configuration — today watches and routines, by design more
// later.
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

import { COMMANDS }                     from '../../../shared/Shared.js';
import { ENTITY, parseId, baseCid }     from '../../../shared/cid.js';
import { log, cidName, isAutoName, markAutoName, stripAutoName, AUTO_NAME_PREFIX } from '../../../shared/Utils.js';
import { resolveSourceDisplayValue }    from '../client/command/_shared.js';
import { cidExists }                    from '../storage/CidReferences.js';
import { PARAM_MARK, referenceValue, routineDisplayName } from '../../../shared/RoutineParam.js';

// What a name says when the thing it describes has been deleted. The record is
// flagged dangling too (CID_REFERENCES), so this is the wording that flag reads
// as in a list — deliberately plain, and never the raw cid.
const _DELETED_TARGET = '(deleted)';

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
    COMMANDS.WATCH_SOURCE_ADD, COMMANDS.WATCH_SOURCE_DELETE, COMMANDS.WATCH_SOURCE_REORDER,
    COMMANDS.ROUTINE_CREATE, COMMANDS.ROUTINE_UPDATE, COMMANDS.ROUTINE_DELETE,
    // Names those records quote
    COMMANDS.GROUP_CREATE,   COMMANDS.GROUP_UPDATE,   COMMANDS.GROUP_DELETE,
    COMMANDS.MODE_CREATE,    COMMANDS.MODE_UPDATE,    COMMANDS.MODE_DELETE,
    COMMANDS.ALERT_CREATE,   COMMANDS.ALERT_UPDATE,   COMMANDS.ALERT_DELETE,
    COMMANDS.LOCATION_CREATE, COMMANDS.LOCATION_UPDATE, COMMANDS.LOCATION_DELETE, COMMANDS.LOCATION_MOVE,
    COMMANDS.ENDPOINT_RENAME, COMMANDS.NODE_RENAME,   COMMANDS.DEVICE_UPDATE,
    // Service type labels come from the catalog, so editing it renames devices
    COMMANDS.CATALOG_UPDATE,
]);

// Sweeps coalesce: a save that fires several commands in a row should rebuild
// names once, after the last of them.
const _SWEEP_DEBOUNCE_MS = 400;

export class AutoName {

    constructor(app) {
        this.App = app;

        // entity prefix → { table, key, fallback, derive(cid) }
        // The extension point: an entity becomes auto-namable by appearing here
        // and nowhere else. Everything downstream — the write path, the sweep,
        // the "*" marker — is already generic.
        this._DERIVERS = {};
        this._sweepTimer = null;

        this._registerWatch();
        this._registerRoutine();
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
     */
    static pending(text) {
        return isAutoName(text) ? AUTO_NAME_PREFIX : String(text).trim();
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

        const unchanged = { text: { name: row.name, description: row.description }, changed: false };

        const nameAuto = isAutoName(row.name);
        const descAuto = isAutoName(row.description);
        if (!nameAuto && !descAuto) return unchanged;

        let derived;
        try {
            derived = await deriver.derive(cid);
        } catch (err) {
            // A record that cannot describe itself keeps the text it has. Showing
            // a stale name beats losing the name altogether.
            log(this.App, 'ERROR', 'autoname',
                `Could not derive ${entity} ${cid}: ${err.message}`);
            return unchanged;
        }

        const name = nameAuto
            ? markAutoName(derived.name || deriver.fallback)
            : row.name;
        const description = descAuto
            ? markAutoName(derived.description)
            : row.description;

        if (name === row.name && description === row.description) return unchanged;

        await this.App.Database.run(
            `UPDATE ${deriver.table} SET name = ?, description = ? WHERE ${deriver.key} = ?`,
            [name, description, cid]
        );
        return { text: { name, description }, changed: true };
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
                 WHERE name LIKE ? OR name IS NULL
                    OR description LIKE ? OR description IS NULL`,
                [marked, marked]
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
        clearTimeout(this._sweepTimer);
        this._sweepTimer = setTimeout(() => {
            this.refreshAll().catch(err =>
                log(this.App, 'ERROR', 'autoname', `Sweep failed: ${err.message}`));
        }, _SWEEP_DEBOUNCE_MS);
        this._sweepTimer.unref?.();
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
     *   gone         the authority says the record was deleted. Worth writing:
     *                the name says so, and the record is flagged dangling by
     *                CID_REFERENCES, which is what the wording reads as.
     *   unresolvable the record exists but nothing can name it right now — an
     *                index still loading, a protocol that has not come up. THROW,
     *                so _refreshRow keeps the text the record already has. A cold
     *                index used to rewrite every name in the database to raw cids
     *                here; refusing to write is what makes that impossible.
     *
     * A name BORROWED from another record drops that record's own "*": the marker
     * says "the server wrote this text" and belongs to the record it marks, not
     * to every record mentioning it. Left in, a watch running an auto-named
     * routine reads 'Runs "*Valve (Garage) — Off"', marking the wrong thing.
     */
    async _label(cid, resolved) {
        if (resolved && resolved !== cid) return stripAutoName(resolved);
        if (!(await cidExists(this.App, cid))) return _DELETED_TARGET;
        throw new Error(`Nothing can name ${cid} yet`);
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

    /** Name of a routine — see _label for what an empty lookup means. */
    async _routineName(routine_cid) {
        if (!routine_cid) return '?';
        const row = await this.App.Database.get(
            `SELECT name FROM routine WHERE routine_cid = ?`, [routine_cid]);
        return this._label(routine_cid, row?.name);
    }

    /**
     * Name of an alert. Not routed through _label: an alert cid is untracked by
     * CID_REFERENCES, so the registry has no opinion on whether it exists — but
     * `alert_` is its own authority and we just asked it, so a missing row means
     * deleted and says so. What it must never do is fall back to the id, which
     * is how a raw cid used to reach a user reading a routine's description.
     */
    async _alertName(alert_id) {
        if (!alert_id) return '?';
        const row = await this.App.Database.get(
            `SELECT name FROM alert_ WHERE alert_id = ?`, [alert_id]);
        return row?.name ? stripAutoName(row.name) : _DELETED_TARGET;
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
        const name = isScheduleDo
            ? 'Schedule'
            : (sources[0] ? await this._sourceSummary(sources[0]) : null);

        // ── Description ───────────────────────────────────────────────────
        const parts = [];

        // The "when <condition>" clause is deliberately absent for a condition
        // watch: the NAME is already that condition, so repeating it here would
        // make every such watch describe itself twice. A Do schedule keeps its
        // schedule line, which is not a condition and so does not repeat.
        if (isScheduleDo) {
            parts.push(`runs a ${sources.length}-step schedule`);
        }

        const modeCids = await this._watchModeCids(watch_cid);
        if (modeCids.length > 0) {
            const names = [];
            for (const cid of modeCids) names.push(await this._modeName(cid));
            parts.push(`in ${names.join('/')} mode`);
        }

        // A Do schedule's runs are per-row, so only a condition watch has a single
        // shared run list worth naming here.
        if (!isScheduleDo) {
            const runs = await this.App.Database.all(
                `SELECT action_cid FROM action
                 WHERE owner_cid = ? ORDER BY execution_order`, [watch_cid]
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
     * What one entry in a watch's run list is called.
     *
     * A run is a routine OR an alert — `action` stores both and tells them apart
     * by the cid's own entity prefix, which is the whole point of the prefix.
     * This used to be a JOIN to `routine` alone, so a watch whose only action is
     * an alert described itself as running nothing at all, on a card sitting
     * next to the alert it very much does run.
     */
    async _runName(action_cid) {
        return parseId(action_cid).type_id === ENTITY.ALERT
            ? this._alertName(action_cid)
            : this._routineName(action_cid);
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
            fallback: 'Routine',
            derive:   (cid) => this._deriveRoutine(cid),
        };
    }

    async _deriveRoutine(routine_cid) {
        const actions = await this.App.Database.all(
            `SELECT * FROM routine_action WHERE routine_cid = ? ORDER BY execution_order`,
            [routine_cid]
        );
        if (actions.length === 0) return { name: null, description: null };

        // The name leads with the DEVICE ("Lamp - Kitchen — On") because a list
        // of routines is scanned by what each one acts on. The description spells
        // out every step in order, so it leads with the verb instead.
        const summaries = [];
        for (const action of actions) summaries.push(await this._actionSummary(action, false));

        return {
            name:        await this._actionSummary(actions[0], true),
            description: summaries.join(' → '),
        };
    }

    /**
     * One routine action in words. `deviceFirst` swaps "On — Lamp" for
     * "Lamp — On".
     */
    async _actionSummary(action, deviceFirst) {
        const compose = async (verb, detail) => {
            const suffix = detail ? ` (${detail})` : '';
            const label  = await this._targetLabel(action.target_cid);
            return deviceFirst ? `${label} — ${verb}${suffix}` : `${verb} — ${label}${suffix}`;
        };

        switch (action.action_type) {
            case 'write_attribute': {
                // A marked value prints as "?" and so does a missing one — the
                // same glyph this function has always used for a value it can't
                // read, and the reason the mark needs no special case here. The
                // derived name therefore ends "…Setpoint (?)", which is exactly
                // the placeholder routineDisplayName() hangs each caller's value
                // off at the call sites: "…Setpoint (?=72)".
                const p = _tryParse(action.params);
                return await compose(`Set ${_toWords(action.command || 'Attribute')}`,
                                     p.value !== undefined ? String(p.value) : PARAM_MARK);
            }
            case 'command': {
                const p = _tryParse(action.params);
                const detail = Object.entries(p).map(([k, v]) => {
                    // A curve argument is a lookup table, not a value to print.
                    const shown = (v && typeof v === 'object' && Array.isArray(v.curve))
                        ? 'By time of day' : v;
                    return `${_toWords(k)}: ${shown}`;
                }).join(', ');
                return await compose(_toWords(action.command || '?'), detail);
            }
            case 'delay': {
                const s = (action.delay_ms ?? 0) / 1000;
                return `Wait ${s} second${s === 1 ? '' : 's'}`;
            }
            case 'run_routine': {
                // A routine calling a routine is a caller like any other, so this
                // line answers the "?" the called routine is named after:
                // "Run routine: Cool To (?=73)". Supplying nothing (an ordinary
                // routine, or the mark passed straight down a chain) leaves the
                // name as it stands.
                const value = referenceValue(action.params);
                const name  = await this._routineName(action.target_routine_cid);
                return `Run routine: ${routineDisplayName(name, value !== undefined, value)}`;
            }
            case 'alert':
                return await this._alertName(_tryParse(action.params).alert_id);
            case 'set_mode':
                return `Change mode: ${await this._modeName(_tryParse(action.params).mode_cid)}`;
            case 'clear_mode':
                return 'Clear active mode';
            default:
                return action.action_type ?? 'Unknown action';
        }
    }
}

// ============================================================================
// Local helpers
// ============================================================================

function _tryParse(json) {
    if (!json) return {};
    try { return JSON.parse(json); } catch { return {}; }
}

/** "MoveToLevel" → "Move To Level" */
function _toWords(str) {
    if (!str) return '';
    return str
        .replace(/([A-Z])/g, ' $1')
        .replace(/^\s/, '')
        .replace(/^(.)/, s => s.toUpperCase());
}
