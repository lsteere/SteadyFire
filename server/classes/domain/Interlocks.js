// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// SAFETY INTERLOCKS (migration 2044)
// ============================================================================
// A rule that REFUSES a command unless another service's condition holds:
// never lock a door that is not closed, never open the valve while the leak
// sensor is wet. See shared/Interlock.js for why this cannot live on a
// watch, and migration 2044 for the shape of a rule.
//
// Held in memory for the same reason DeviceService.DISABLED_SERVICES is: the
// gate sits on the command hot path and a per-command SELECT to decide whether
// to send a command is not a trade worth making. Absence of a key means nothing
// guards that command, which is also what a house with no rules at all
// must mean.
//
// ★ BOTH CHOKEPOINTS ARE GUARDED — processClusterCommand and
// writeClusterAttribute — because a service can be driven either way and a
// guard with one door open is not a guard. Migration 2044 shipped the
// command half alone and said so here; 2045 added `guard_kind` once the
// editor showed how a write could be NAMED (ROUTINE_GET_ENDPOINT_ACTIONS
// already offers commands and writable attributes as one list, each tagged
// with its kind, so the rule just records which one the user chose).
//
// ⚠ THE TWO KINDS ARE SEPARATE NAMESPACES IN THE MAP. That is what stops an
// interlock on LockDoor from also refusing an attribute write, and it is
// the reason interlockKey (shared/Interlock.js) takes the kind rather than
// just the name.
//
// The rule itself — does a set of conditions block — is pure and lives in
// shared/Interlock.js. This holds the rules, decides what a command must be
// checked under, and words a refusal. A sensor's current value is read through
// DeviceService.readConditionValue, the one fail-closed reader.
// ============================================================================

import { ORIGIN, COMMAND_STATUS } from '../../../shared/Shared.js';
import { evaluateInterlocks, interlockKey, guardOp } from '../../../shared/Interlock.js';
import { log, buildCid, cidName, enabledFlag } from '../../../shared/Utils.js';
import { ENTITY, parseId, isKitCid, buildId } from '../../../shared/cid.js';

export class Interlocks {
    constructor(app) {
        this.app = app;
        // interlockKey(cluster_cid, guard_kind, op) -> [rule rows]. Empty until
        // load(): absence of a key means nothing guards that command.
        this.RULES = {};
    }

    /** Load every interlock rule, at startup, keyed by what it guards. */
    async load() {
        const rows = await this.app.Database.all(
            `SELECT interlock_cid, cluster_cid, guard_kind, command_name, attribute_id,
                    target_cid, comparison_operator, internal_value, threshold_value, enabled
               FROM service_interlock
              ORDER BY evaluation_order, interlock_cid`,
            []
        );

        // Rows are AND-ed, so this ordering is COSMETIC — it decides only which
        // refusal gets reported when more than one rule would block, never
        // whether the command is blocked. That is why the dialects disagreeing
        // about where NULLs sort does not matter here.
        this.RULES = {};
        for (const row of rows) {
            const key = interlockKey(row.cluster_cid, row.guard_kind, guardOp(row));
            (this.RULES[key] ??= []).push(row);
        }

        log(this.app, 'INFO', 'Interlocks.load',
            `${rows.length} safety interlock(s) loaded`);
    }

    /**
     * True when any rule guards this service, enabled or not — the device
     * page's Behaviors card shows a lock for it. Read from the in-memory map,
     * which save and delete reload before answering.
     *
     * @param {string} endpoint_cid
     * @returns {boolean}
     */
    has(endpoint_cid) {
        const prefix = `${endpoint_cid}.`;
        return Object.values(this.RULES ?? {})
            .some(rows => rows.some(r => r.cluster_cid === endpoint_cid || r.cluster_cid?.startsWith(prefix)));
    }

    /**
     * Every rule guarding one service, for its editor. A service's rules are
     * keyed on its clusters; a KIT's Open / Close on the kit cid itself, so
     * both the exact cid and anything under it are its own.
     */
    async getFor(endpoint_cid) {
        return await this.app.Database.all(
            `SELECT * FROM service_interlock
              WHERE cluster_cid = ? OR cluster_cid LIKE ? || '.%'
              ORDER BY evaluation_order, interlock_cid`,
            [endpoint_cid, endpoint_cid]
        );
    }

    /**
     * Write a rule and put it into effect, or remove one.
     *
     * ★★ BOTH GO THROUGH load() RATHER THAN PATCHING THE MAP. Patching
     * is what every other in-memory index here does, and it is wrong for this
     * one: the map is keyed by what a rule GUARDS, so editing a rule can move it
     * between keys, and a patch that removes it from the old key and fails to
     * add it to the new one leaves a lock unguarded with the row still sitting
     * in the table looking correct. A full reload is a single small query on a
     * table with one row per rule in the house, and it cannot half-apply.
     *
     * ⚠ THE RELOAD IS AWAITED BEFORE RETURNING, so the client that saved a rule
     * cannot command the service back before the rule it just wrote is live.
     */
    async save(row) {
        const interlock_cid = row.interlock_cid ?? buildCid(ENTITY.INTERLOCK);
        await this.app.Database.run(
            `INSERT INTO service_interlock
                 (interlock_cid, cluster_cid, guard_kind, command_name, attribute_id,
                  target_cid, target_type, comparison_operator, internal_value,
                  threshold_value, enabled, evaluation_order, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (interlock_cid) DO UPDATE SET
                 cluster_cid         = excluded.cluster_cid,
                 guard_kind          = excluded.guard_kind,
                 command_name        = excluded.command_name,
                 attribute_id        = excluded.attribute_id,
                 target_cid          = excluded.target_cid,
                 target_type         = excluded.target_type,
                 comparison_operator = excluded.comparison_operator,
                 internal_value      = excluded.internal_value,
                 threshold_value     = excluded.threshold_value,
                 enabled             = excluded.enabled,
                 evaluation_order    = excluded.evaluation_order`,
            [interlock_cid, row.cluster_cid, row.guard_kind ?? 'command',
             row.command_name ?? null, row.attribute_id ?? null,
             row.target_cid, row.target_type ?? 'cluster',
             row.comparison_operator ?? 'eq', row.internal_value ?? null,
             row.threshold_value ?? null, enabledFlag(row.enabled),
             row.evaluation_order ?? null, new Date().toISOString()]
        );
        await this.load();
        return interlock_cid;
    }

    /** Remove a rule and stop enforcing it. */
    async delete(interlock_cid) {
        await this.app.Database.run(
            `DELETE FROM service_interlock WHERE interlock_cid = ?`, [interlock_cid]);
        await this.load();
    }

    /**
     * Is a safety interlock refusing this command right now?
     *
     * ★★ IT ALSO DECIDES WHO HEARS ABOUT IT, because this is the one place that
     * knows a refusal happened at all. Both chokepoints — the command path and
     * the attribute write — ask here, so telling somebody from here covers both
     * by construction; doing it at the two call sites would be the same decision
     * written twice, and the copy that drifts is the one guarding the door.
     *
     * Three ways a refusal reaches somebody, decided here and nowhere else:
     *   · a tap in the app — the status object below is what the card toasts
     *   · part of a RUN (the context carries its report) — the refused step
     *     fails, and the run's report says it: to the person who pressed Run, or
     *     in the run's one `run.failed` notice. Announcing it here as well was
     *     how pressing Run got both a toast and a notice for one refusal.
     *   · anything else — a curve, a hold indicator, whatever is added later — is
     *     announced on its own (Notification.reportInterlock). Deciding it HERE
     *     is what covers a caller nobody has written yet.
     *
     * ORIGIN.UI is exactly the set with a live caller waiting on the answer,
     * which is why the test is on the origin rather than on a list of the things
     * that are allowed to be quiet.
     *
     * @param {string} cluster_cid  - PRE-swap cluster, matching how rules are keyed
     * @param {string} guard_kind   - 'command' | 'attribute'
     * @param {string} op           - the command's name, or the attribute's id
     * @param {string} initiated_by - ORIGIN.*, who asked for this
     * @param {object} [context]    - the caller's; a run's carries its report
     * @returns {Promise<{status: string, message: string}|null>} null when permitted
     */
    async refusal(cluster_cid, guard_kind, op, initiated_by = ORIGIN.ROUTINE, context = null) {
        const rules = this.RULES?.[interlockKey(cluster_cid, guard_kind, op)];
        if (!rules?.length) return null;

        const verdict = evaluateInterlocks(rules, cid => this.app.DeviceService.readConditionValue(cid).value ?? null);
        if (!verdict.blocked) return null;

        // A kit's rule names the state it was asked to reach — "Closed on" a
        // door reads as nonsense, "to Closed" does not.
        const message = isKitCid(cluster_cid)
            ? `Moving ${await cidName(this.app, cluster_cid)} to ${op} was refused — ` +
              `${await this._reason(verdict.target_cid)}`
            : `${await this._opLabel(cluster_cid, guard_kind, op)} on ` +
              `${await cidName(this.app, parseId(cluster_cid).endpoint_cid)} was refused — ` +
              `${await this._reason(verdict.target_cid)}`;

        if (initiated_by !== ORIGIN.UI && !context?.report) {
            // ⚠ NOT AWAITED, DELIBERATELY. The refusal is the answer to a command
            // in flight, and a notice can reach a mail server or a routine
            // carrying a delay — neither of which the door should wait on to be
            // told it stayed locked.
            this.app.Notification?.reportInterlock(cluster_cid, message)
                .catch(error => log(this.app, 'ERROR', 'Interlocks.refusal',
                    `Could not announce a blocked command: ${error.message}`));
        }

        return { status: COMMAND_STATUS.SUPPRESSED_INTERLOCK, message };
    }

    /**
     * Every (cluster, command) a command must be checked under — the rules that
     * guard what it will DO, not only the one that shares its name.
     *
     *   · the command as sent, and as resolved (YoLink and Local turn Toggle into
     *     On/Off; a level curve turns On into MoveToLevelWithOnOff), plus any side
     *     effect the resolution declares
     *   · a resolved command the dictionary says INVERTS an attribute (Toggle,
     *     where the adapter leaves it as one): the static commands on that attribute it
     *     will act as, judged from the current reading
     *   · MoveToLevelWithOnOff: On on the sibling on/off cluster for a level
     *     above 0, Off for 0
     *   · a press of a kit's opener: the state it moves the kit to, on the kit
     *
     * ★ FAIL-CLOSED, like every interlock reading: when the current state or the
     * level cannot be told, the command is checked as EVERY outcome it could
     * have, so any rule that might apply refuses it.
     *
     * @param {string} cluster_cid   - as sent
     * @param {string} command_name  - as sent
     * @param {*}      value         - as sent
     * @param {object} resolved      - resolveCommand + _applyLevelCurve result
     * @returns {Array<{cluster_cid: string, op: string}>}
     */
    async guards(cluster_cid, command_name, value, resolved) {
        const guards = [];
        const add = (cid, op) => {
            if (!guards.some(g => g.cluster_cid === cid && g.op === op)) guards.push({ cluster_cid: cid, op });
        };
        add(cluster_cid, command_name);
        add(resolved.cluster_cid, resolved.command_name);
        for (const se of resolved.side_effects ?? []) add(se.cluster_cid, se.command_name);

        // Only the RESOLVED command: an adapter that already turned Toggle into
        // On/Off knows which it will be, and a second guess from the reading
        // could disagree with it and refuse for nothing.
        for (const op of this._invertedOutcomes(resolved.cluster_cid, resolved.command_name)) add(resolved.cluster_cid, op);
        for (const Guard_ of this._levelOnOffOutcomes(cluster_cid, command_name, value)) add(Guard_.cluster_cid, Guard_.op);
        for (const Guard_ of await this._kitPressOutcomes(cluster_cid)) add(Guard_.cluster_cid, Guard_.op);
        return guards;
    }

    /**
     * What a press of a kit's opener will DO: move the kit's headline to its
     * other state — checked on the KIT, where a rule on Open or Closed is keyed
     * (the same cid and state a routine's kit step stores). Covers every way
     * the opener is pressed, the kit's own toggle and a raw Toggle alike,
     * because both arrive here.
     *
     * ★ FAIL-CLOSED: when the headline cannot be read, or the kit can no longer
     * say what a press does (a part gone), the press is checked as every state
     * the kit's rules name.
     */
    async _kitPressOutcomes(cluster_cid) {
        const endpoint_cid = parseId(cluster_cid).endpoint_cid;
        const Kit_ = endpoint_cid ? this.app.Kit?.kitOf(endpoint_cid) : null;
        if (!Kit_ || !this.has(Kit_.kit_cid)) return [];
        if (this.app.DeviceService.getPressClusterCid(endpoint_cid) !== cluster_cid) return [];

        const named = Object.values(this.RULES)
            .flat()
            .filter(r => r.cluster_cid === Kit_.kit_cid)
            .map(r => r.command_name);
        const Op_ = await this.app.Kit.operable(Kit_.kit_cid);
        const now = Op_ ? this.app.DeviceService.readState(Op_.head_cid) : null;
        const ops = now == null ? named : Op_.states.filter(s => s !== String(now));
        return [...new Set(ops)].map(op => ({ cluster_cid: Kit_.kit_cid, op }));
    }

    /**
     * The commands an inverting command (result_type 'inverted' — Toggle) will
     * act as: the static commands driving the same attribute to a value other
     * than the current one. All of them when the current value is unknown.
     */
    _invertedOutcomes(cluster_cid, op) {
        const { protocol, cluster_id } = parseId(cluster_cid);
        const cmds = Object.values(this.app.Dictionaries.CLUSTER_COMMAND_DICT?.[protocol]?.[cluster_id] ?? {});
        const Cmd_ = cmds.find(c => c.name === op);
        if (Cmd_?.result_type !== 'inverted' || Cmd_.result_attribute_id == null) return [];

        const statics = cmds.filter(c => c.result_type === 'static'
                                      && c.result_attribute_id === Cmd_.result_attribute_id);
        const reading = this.app.DeviceService.readConditionValue(buildId(cluster_cid, Cmd_.result_attribute_id));
        if (!('value' in reading)) return statics.map(c => c.name);

        const current = String(reading.value);
        return statics
            .filter(c => this.app.DeviceService.resolveCommandExpectedValue(cluster_cid, c.name)?.expected_value !== current)
            .map(c => c.name);
    }

    /**
     * The on/off outcome of a MoveToLevelWithOnOff: On for a level above 0, Off
     * for 0, both when the level cannot be read — checked on the service's on/off
     * cluster, where a rule on On or Off is keyed.
     */
    _levelOnOffOutcomes(cluster_cid, op, value) {
        if (op !== 'MoveToLevelWithOnOff' || !this.app.DeviceService.isLevelCluster(cluster_cid)) return [];
        const onOffCid = this.app.DeviceService.getOnOffClusterCid(parseId(cluster_cid).endpoint_cid);
        if (!onOffCid) return [];

        let raw = value;
        if (value && typeof value === 'object') {
            const key = Object.keys(value).find(k => k.toLowerCase() === 'level');
            raw = key == null ? null : value[key];
        }
        const level = raw == null || raw === '' ? NaN : Number(raw);
        const ops   = Number.isNaN(level) ? ['On', 'Off'] : level > 0 ? ['On'] : ['Off'];
        return ops.map(o => ({ cluster_cid: onOffCid, op: o }));
    }

    /**
     * What the house was asked to do, named the way the rule names it.
     *
     * A command is its own label; an attribute is an id, and an id in a sentence
     * a person reads is a cid by another name.
     */
    async _opLabel(cluster_cid, guard_kind, op) {
        if (guard_kind !== 'attribute') return op;
        const { protocol, cluster_id } = parseId(cluster_cid);
        const name = this.app.Dictionaries?.ATTRIBUTE_DICT?.[protocol]?.[cluster_id]?.[op]?.name;
        return `Setting ${name ?? op}`;
    }

    /**
     * Why the guard said no, as a sentence naming the sensor and what it says.
     *
     * ★ "NOT REPORTING" IS ITS OWN ANSWER. Offline, out of service, never
     * reported and deleted all read as null here — one path, exactly as the
     * fail-closed design intends — but "the sensor is not reporting" and "the
     * door is open" send a person to two different places, and a message that
     * collapsed them would send them to the wrong one half the time.
     */
    async _reason(target_cid) {
        const name  = await cidName(this.app, parseId(target_cid).endpoint_cid);
        const { value } = this.app.DeviceService.readConditionValue(target_cid);
        return value == null ? `${name} is not reporting` : `${name} is ${value}`;
    }
}
