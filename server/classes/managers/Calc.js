// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// CALC — calculated readings
// ============================================================================
// A value no device sends, computed from readings devices do send — dew point
// and dew point gap from a temperature and a humidity (design/Ranges_Design.md
// §5). Once computed it behaves like a sent reading: telemetry, a chart, a tag.
// The formulas and the kinds live in shared/Calc.js; this class owns the
// records, the live value and the history backfill.
//
// ★★ THE HOST IS A SERVICE OR A KIT, NEVER A DEVICE. A device does not read,
// its services do. Hosting on the device let one reading span two services —
// a composition nobody chose, with a rule to pick which service wore it. A
// reading that needs two services needs them combined into a kit, which is
// the explicit version of the same thing (§5.5). A reading shows wherever its
// host shows.
//
// ★ THE VALUE IS READ, NOT KEPT. valueOf() computes from the inputs' current
// state in the DeviceService index every time it is asked, so there is no
// cached copy to go stale. An offline node's clusters are dropped from that
// index (SyncService._handleNodeOffline), which is what makes "an input is
// offline → no reading" true without a status hook of its own.
//
// ★★ MADE BY CAPABILITY, NOT BY A PERSON (2026-10-29). Every service and kit
// that has the inputs of a kind gets it — dew point and dew point gap wherever
// there is a temperature and a humidity — and a person hides one they do not
// want (the Attributes sheet) rather than adding one they do. The rule is
// shared/Calc.js calcsFrom; a service's are made here (syncNode), a kit's in
// Kit.syncCalcs. There is no create or delete on the wire.
//
// ★ A SERVICE'S ARE MADE ON SIGHT AND NEVER UNMADE HERE. syncNode reads the
// live index, which is empty for a node offline at boot; deleting on what it
// cannot see would cost a reading its Ranges, its watches and its history every
// time a sensor's battery died. A reading goes with its service (the cid sweep)
// or reads as no reading while an input is gone.
//
// ★ PAIRED REPORTS ARE ONE ROW. A YoLink sensor reports temperature and
// humidity as two events a millisecond apart, so recomputing on each would
// record one row from a new temperature and an old humidity, then a second
// row. onInput() waits _SETTLE_MS for the partner before it writes telemetry
// and broadcasts.
//
// Mounted on App.Calc.
// ============================================================================

import { log, buildCid } from '../../../shared/Utils.js';
import { ENTITY, parseId } from '../../../shared/cid.js';
import { EVENTS } from '../../../shared/Shared.js';
import { CALC_KINDS, computeCalc, calcsFrom } from '../../../shared/Calc.js';
import { REMOVED_HOW } from './RemovedNames.js';

// How long a reading waits for its partner input before it is recorded.
const _SETTLE_MS = 2000;

// How long the history backfill carries an input's last hourly value across
// hours that have none. A sensor that reports on change leaves an hour empty
// when nothing changed, so an empty hour is usually "same as before" — but
// history cannot say whether the device was offline, so the carry is capped.
const _BACKFILL_CARRY_HOURS = 24;

const _HOUR_MS = 3600 * 1000;

export class Calc {
    constructor(App) {
        this.App = App;
        // calc_cid -> { calc_cid, name, kind, host_cid, window_seconds, created_at, inputs: { role: source_cid } }
        this.CALCS = {};
        // source_cid (attribute cid) -> Set<calc_cid>
        this.BY_SOURCE = new Map();
        this._pending = new Map();   // calc_cid -> timeout handle
    }

    // ========================================================================
    // LOAD
    // ========================================================================

    async load() {
        this.CALCS = {};
        this.BY_SOURCE = new Map();

        const calc_rows  = await this.App.Database.all(
            `SELECT calc_cid, name, kind, host_cid, window_seconds, created_at FROM calc_reading`);
        const input_rows = await this.App.Database.all(
            `SELECT calc_cid, role, source_cid FROM calc_input`);

        for (const r of calc_rows) {
            this.CALCS[r.calc_cid] = { ...r, inputs: {} };
        }
        for (const r of input_rows) {
            const Calc_ = this.CALCS[r.calc_cid];
            if (!Calc_) continue;
            Calc_.inputs[r.role] = r.source_cid;
            this._index(r.calc_cid, r.source_cid);
        }
        log(this.App, 'INFO', 'Calc', `${calc_rows.length} calculated reading(s) loaded`);
    }

    // ========================================================================
    // VALUES
    // ========================================================================

    /**
     * The reading right now, in system units, or null when any input has no
     * current value (missing, offline, or its service deleted).
     */
    valueOf(calc_cid) {
        const Calc_ = this.CALCS[calc_cid];
        if (!Calc_) return null;
        const values = {};
        for (const [role, source_cid] of Object.entries(Calc_.inputs)) {
            values[role] = this.App.DeviceService?.readNumber(source_cid) ?? null;
        }
        return computeCalc(Calc_.kind, values);
    }

    /**
     * An input reported. Called from Event._processEndpointAttributeChange for
     * every attribute change; a cid no calc reads costs one Map lookup.
     */
    onInput(source_cid) {
        const calc_cids = this.BY_SOURCE.get(source_cid);
        if (!calc_cids) return;
        for (const calc_cid of calc_cids) {
            if (this._pending.has(calc_cid)) continue;   // already waiting for its partner
            this._pending.set(calc_cid, setTimeout(() => this._settle(calc_cid), _SETTLE_MS));
        }
    }

    _settle(calc_cid) {
        this._pending.delete(calc_cid);
        if (!this.CALCS[calc_cid]) return;   // deleted while waiting
        const value = this.valueOf(calc_cid);
        if (value != null) this.App.TelemetryLog?.record({ target_cid: calc_cid, value });
        this.App.broadcastEvent?.(EVENTS.CALC_CHANGED, { calc_cid, value });
        // A calculated reading wears a Range like a sent one does.
        this.App.Range?.onValue(calc_cid);
    }

    // ========================================================================
    // PROJECTION
    // ========================================================================
    // One shape, read by the device POJO (the device page's list) and the
    // service POJO (the card's tags). Built here so the two cannot disagree.

    pojo(calc_cid) {
        const Calc_ = this.CALCS[calc_cid];
        if (!Calc_) return null;
        return {
            calc_cid,
            name:         Calc_.name,
            kind:         Calc_.kind,
            type:         CALC_KINDS[Calc_.kind]?.type ?? null,
            host_cid:     Calc_.host_cid,
            inputs:       Object.entries(Calc_.inputs).map(([role, source_cid]) => ({ role, source_cid })),
            created_at:   Calc_.created_at,
            value:        this.valueOf(calc_cid),
            band:         this.App.Range?.bandOf(calc_cid) ?? null,
        };
    }

    getById(calc_cid) {
        return this.pojo(calc_cid);
    }

    /** The attribute cids a calculated reading is computed from ([] for none). */
    inputsOf(calc_cid) {
        return Object.values(this.CALCS[calc_cid]?.inputs ?? {});
    }

    /** The service or kit that shows a calculated reading, or null. */
    hostOf(calc_cid) {
        return this.CALCS[calc_cid]?.host_cid ?? null;
    }

    /** What a calculated reading is called ("Dew point gap"), or null for none. */
    nameOf(calc_cid) {
        return this.CALCS[calc_cid]?.name ?? null;
    }

    /** Which CALC_KINDS key a calculated reading is, or null for none. */
    kindOf(calc_cid) {
        return this.CALCS[calc_cid]?.kind ?? null;
    }

    /** Readings a service or a kit hosts — the ones it shows. */
    forHost(host_cid) {
        return Object.values(this.CALCS)
            .filter(c => c.host_cid === host_cid)
            .map(c => this.pojo(c.calc_cid))
            .sort((a, b) => a.name.localeCompare(b.name));
    }

    // ========================================================================
    // CRUD
    // ========================================================================

    /**
     * @param {object} p
     * @param {string} p.name
     * @param {string} p.kind      a CALC_KINDS key
     * @param {string} p.host_cid  the service (endpoint cid) or kit that shows it
     * @param {Object<string,string>} p.inputs  role -> attribute cid
     */
    async create({ name, kind, host_cid, inputs }) {
        if (!name?.trim()) throw new Error('A calculated attribute needs a name');
        const Kind_ = CALC_KINDS[kind];
        if (!Kind_) throw new Error(`Unknown calculated attribute kind: ${kind}`);
        const host_services = await this._hostServices(host_cid);
        if (!host_services) throw new Error(`No such service or kit: ${host_cid}`);
        for (const { role, attr_type } of Kind_.roles) {
            const source_cid = inputs?.[role];
            if (!source_cid) throw new Error(`Missing the ${role} attribute`);
            if (this._attrType(source_cid) !== attr_type) {
                throw new Error(`The ${role} attribute must be a ${attr_type} attribute`);
            }
            // ★ THE HOST'S OWN SERVICES ONLY — the service itself, or a kit's
            // members. Readings on two services belong on a kit.
            if (!host_services.includes(parseId(source_cid).endpoint_cid)) {
                throw new Error(`The ${role} attribute must be one of this service's own attributes`);
            }
        }

        // The same kind on the same inputs is the same reading twice.
        const duplicate = Object.values(this.CALCS).some(c =>
            c.kind === kind && Kind_.roles.every(({ role }) => c.inputs[role] === inputs[role]));
        if (duplicate) throw new Error('That calculated attribute already exists');

        const calc_cid   = buildCid(ENTITY.CALC);
        const created_at = new Date().toISOString();
        await this.App.Database.transaction(async (tx) => {
            await tx.run(
                `INSERT INTO calc_reading (calc_cid, name, kind, host_cid, window_seconds, created_at)
                 VALUES (?, ?, ?, ?, NULL, ?)`,
                [calc_cid, name.trim(), kind, host_cid, created_at]);
            for (const { role } of Kind_.roles) {
                await tx.run(
                    `INSERT INTO calc_input (calc_cid, role, source_cid) VALUES (?, ?, ?)`,
                    [calc_cid, role, inputs[role]]);
            }
        });

        const Calc_ = { calc_cid, name: name.trim(), kind, host_cid, window_seconds: null, created_at, inputs: {} };
        for (const { role } of Kind_.roles) {
            Calc_.inputs[role] = inputs[role];
            this._index(calc_cid, inputs[role]);
        }
        this.CALCS[calc_cid] = Calc_;

        await this._backfill(calc_cid);
        // The first live point, so the chart does not wait for the next report.
        const value = this.valueOf(calc_cid);
        if (value != null) this.App.TelemetryLog?.record({ target_cid: calc_cid, value });

        log(this.App, 'INFO', 'Calc', `Calculated reading created: ${Calc_.name} (${kind})`);
        this._announce();
        return this.pojo(calc_cid);
    }

    /**
     * Make the readings each of a node's services is capable of and does not
     * have yet. Called once the node's sync has indexed its clusters and
     * written its service rows (SyncService._syncNode), and after a re-pair.
     *
     * One per kind per service: a service that already hosts a kind keeps the
     * one it has, whatever its inputs. A KIT MEMBER is skipped — it has no page
     * of its own, and what it measures is the kit's to show (Kit.syncCalcs).
     */
    async syncNode(node_cid) {
        const rows = await this.App.Database.all(
            `SELECT ds.endpoint_cid FROM device_service ds
               JOIN device d ON d.device_cid = ds.device_cid
              WHERE d.node_cid = ?`, [node_cid]);
        for (const { endpoint_cid } of rows) {
            if (this.App.Kit?.kitOf(endpoint_cid)) continue;
            await this._dedupe(endpoint_cid);
            const hosted = Object.values(this.CALCS).filter(C_ => C_.host_cid === endpoint_cid);
            for (const { kind, inputs } of calcsFrom(this._measured(endpoint_cid))) {
                if (hosted.some(C_ => C_.kind === kind)) continue;
                try {
                    await this.create({ name: CALC_KINDS[kind].name, kind, host_cid: endpoint_cid, inputs });
                } catch (error) {
                    log(this.App, 'ERROR', 'Calc', `Could not make ${kind} on ${endpoint_cid}`, error);
                }
            }
        }
    }

    /**
     * What a service measures, from the live index: each attribute it reports
     * that the catalog records as telemetry, with its type. Telemetry is what
     * tells a measurement from a setting — a thermostat's setpoints and a
     * sensor's Min/MaxMeasuredValue are temperatures too. In cluster, then
     * attribute, order.
     */
    _measured(endpoint_cid) {
        const out = [];
        for (const Cluster_ of this.App.DeviceService?.getClustersByEndpoint(endpoint_cid) ?? []) {
            const { protocol } = parseId(Cluster_.cluster_cid);
            for (const attribute_id of Cluster_.getAttributeIds().sort((a, b) => a - b)) {
                const Attr_ = this.App.Dictionaries?.ATTRIBUTE_DICT?.[protocol]?.[Cluster_.cluster_id]?.[attribute_id];
                if (Attr_?.is_telemetry && Attr_.type) {
                    out.push({ attribute_cid: `${Cluster_.cluster_cid}.${attribute_id}`, type: Attr_.type });
                }
            }
        }
        return out;
    }

    /**
     * The same kind on the same inputs twice on one host is the same reading
     * twice. A re-pair makes exactly that: the incoming unit's own reading,
     * made the moment it was paired, and the old unit's, moved onto the same
     * cids. The OLDEST stays — the one with the name, the Ranges and the
     * history a person built up.
     */
    async _dedupe(host_cid) {
        const seen = new Set();
        const hosted = Object.values(this.CALCS)
            .filter(C_ => C_.host_cid === host_cid)
            .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
        for (const C_ of hosted) {
            const key = `${C_.kind}|${Object.entries(C_.inputs).sort().join('|')}`;
            if (seen.has(key)) await this.delete(C_.calc_cid, REMOVED_HOW.MISSING);
            else seen.add(key);
        }
    }

    async rename(calc_cid, name) {
        if (!this.CALCS[calc_cid]) throw new Error(`Calculated attribute not found: ${calc_cid}`);
        if (!name?.trim()) throw new Error('A calculated attribute needs a name');
        await this.App.Database.run(
            `UPDATE calc_reading SET name = ? WHERE calc_cid = ?`, [name.trim(), calc_cid]);
        this.CALCS[calc_cid].name = name.trim();
        this._announce();
        return this.pojo(calc_cid);
    }

    /**
     * Its telemetry stays, as all history does (CidReferences: telemetry is
     * `keep`), and ages out through retention.
     *
     * @param {'deleted'|'missing'} [how] - RemovedNames: 'missing' when the
     *        sync retires it (a kit's members changed, a re-pair's duplicate),
     *        rather than a person
     */
    async delete(calc_cid, how = REMOVED_HOW.DELETED) {
        const Calc_ = this.CALCS[calc_cid];
        if (!Calc_) return;
        await this.App.RemovedNames.record([calc_cid], how);
        await this.App.Database.transaction(async (tx) => {
            await tx.run(`DELETE FROM calc_input WHERE calc_cid = ?`, [calc_cid]);
            await tx.run(`DELETE FROM calc_reading WHERE calc_cid = ?`, [calc_cid]);
        });
        for (const source_cid of Object.values(Calc_.inputs)) {
            this.BY_SOURCE.get(source_cid)?.delete(calc_cid);
        }
        await this.App.Range?.forget(calc_cid);
        clearTimeout(this._pending.get(calc_cid));
        this._pending.delete(calc_cid);
        delete this.CALCS[calc_cid];
        log(this.App, 'INFO', 'Calc', `Calculated reading deleted: ${Calc_.name}`);
        this._announce();
    }

    /**
     * Rows changed underneath memory — the cid sweep deleted a host's readings,
     * or a re-pair rewrote an input's cid. Reload from the tables.
     */
    async reload() {
        await this.load();
        this._announce();
    }

    // A reading appearing or going changes the device list's shape, not one
    // value in it — the same event a group's membership change sends.
    _announce() {
        this.App.broadcastEvent?.(EVENTS.DEVICE_LIST_CHANGED, { event: 'calc' });
    }

    _index(calc_cid, source_cid) {
        if (!this.BY_SOURCE.has(source_cid)) this.BY_SOURCE.set(source_cid, new Set());
        this.BY_SOURCE.get(source_cid).add(calc_cid);
    }

    /**
     * The services a host may read from — [itself] for a service, its members
     * for a kit — or null when the host does not exist.
     */
    async _hostServices(host_cid) {
        const Kit_ = this.App.Kit?.getKit(host_cid);
        if (Kit_) return [...Kit_.members];
        const row = await this.App.Database.get(
            `SELECT endpoint_cid FROM device_service WHERE endpoint_cid = ?`, [host_cid]);
        return row ? [host_cid] : null;
    }

    _attrType(source_cid) {
        const { protocol, cluster_id, attribute_id } = parseId(source_cid);
        return this.App.Dictionaries?.ATTRIBUTE_DICT?.[protocol]?.[cluster_id]?.[attribute_id]?.type ?? null;
    }

    // ========================================================================
    // HISTORY BACKFILL
    // ========================================================================
    // Fill the new reading's history from its inputs' hourly averages, every
    // hour BEFORE the hour it was created in (that hour onward is recorded
    // live). Approximate: dew point is not linear,
    // so a dew point from hourly averages is near, not exact, and the chart says
    // so for the backfilled span.
    //
    // Hours not yet rolled up are read from raw telemetry, so the hours just
    // before creation are not left empty until the next maintenance sweep.

    async _backfill(calc_cid) {
        const Calc_ = this.CALCS[calc_cid];
        const roles = Object.keys(Calc_.inputs);
        const created_hour = Math.floor(Date.parse(Calc_.created_at) / _HOUR_MS) * _HOUR_MS;
        const before = new Date(created_hour).toISOString();

        const series = {};   // role -> Map<hour_ms, value>
        for (const role of roles) {
            series[role] = await this._hourly(Calc_.inputs[role], before);
        }

        // Start at the first hour every input has reported in.
        const starts = roles.map(r => Math.min(...series[r].keys()));
        if (starts.some(s => !Number.isFinite(s))) return;
        const first_hour = Math.max(...starts);

        const last  = {};    // role -> { hour, value }
        for (const role of roles) {
            // Seed with the latest value at or before the first hour.
            for (const [h, v] of series[role]) {
                if (h <= first_hour && (!last[role] || h > last[role].hour)) last[role] = { hour: h, value: v };
            }
        }

        const rows = [];
        for (let h = first_hour; h < created_hour; h += _HOUR_MS) {
            const values = {};
            for (const role of roles) {
                const v = series[role].get(h);
                if (v != null) last[role] = { hour: h, value: v };
                const carry = last[role] && (h - last[role].hour) <= _BACKFILL_CARRY_HOURS * _HOUR_MS;
                values[role] = carry ? last[role].value : null;
            }
            const value = computeCalc(Calc_.kind, values);
            if (value != null) rows.push([_bucket(h), value, new Date(h).toISOString()]);
        }
        if (rows.length === 0) return;

        // ★ BOTH TABLES. A chart of the last 14 days reads raw `telemetry` for
        // every hour raw retention still holds, and the rollup only for older
        // hours (TELEMETRY_GET_SERIES), so a rollup-only backfill would leave the
        // 24 h and 7 d charts empty. Raw rows past retention are rolled up (a
        // no-op: the row is already there) and pruned by Maintenance like any
        // other reading.
        await this.App.Database.transaction(async (tx) => {
            for (const [bucket, value, recorded_at] of rows) {
                await tx.run(
                    `INSERT INTO telemetry_rollup
                         (target_cid, granularity, bucket, min_value, max_value, avg_value, sample_count)
                     VALUES (?, 'hour', ?, ?, ?, ?, 1)
                     ON CONFLICT (target_cid, granularity, bucket) DO NOTHING`,
                    [calc_cid, bucket, value, value, value]);
                await tx.run(
                    `INSERT INTO telemetry (target_cid, value, recorded_at) VALUES (?, ?, ?)`,
                    [calc_cid, value, recorded_at]);
            }
        });
        log(this.App, 'INFO', 'Calc', `Backfilled ${rows.length} hour(s) for ${Calc_.name}`);
    }

    /** One input's hourly averages before `before`: rollups, then raw for hours not yet rolled up. */
    async _hourly(source_cid, before) {
        const hourBucket = this.App.Database.bucketExpr('hour', 'recorded_at');
        const raw = await this.App.Database.all(
            `SELECT ${hourBucket} AS bucket, avg(value) AS avg_value FROM telemetry
              WHERE target_cid = ? AND recorded_at < ?
              GROUP BY ${hourBucket}`,
            [source_cid, before]);
        const rolled = await this.App.Database.all(
            `SELECT bucket, avg_value FROM telemetry_rollup
              WHERE target_cid = ? AND granularity = 'hour' AND bucket < ?`,
            [source_cid, before]);
        const out = new Map();
        for (const r of raw)    out.set(Date.parse(r.bucket), r.avg_value);
        for (const r of rolled) out.set(Date.parse(r.bucket), r.avg_value);   // a rollup wins
        return out;
    }
}

// The hour bucket label the rollup table uses: "2026-10-07T03:00:00Z".
function _bucket(hour_ms) {
    return new Date(hour_ms).toISOString().slice(0, 13) + ':00:00Z';
}
