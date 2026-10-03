// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { CommandError, requireParams } from './_shared.js';
import { COMMANDS, EVENTS, ERRORS } from '../../../../shared/Shared.js';
import { log } from '../../../../shared/Utils.js';
import { imageStatesProblem, isDefaultImageRow } from '../../../../shared/ImageStates.js';

// ============================================================================
// CATALOG HANDLERS — Device Catalog editor (dev tools)
// ============================================================================
// catalog.get returns the editable slices of the runtime dictionary tables
// (endpoint_type_dict + attribute_dict + cluster_command_dict + cluster_event_dict) plus the
// structure the client needs to present them device-type-first (which clusters
// a type carries, cluster names, and how many types share each cluster — the
// attribute-edit blast radius).
//
// catalog.update applies only the changed rows transactionally, RELOADS the
// affected in-memory dictionary (so the "never query *_dict after init" rule
// holds — we edit DB + memory together, never re-query on the hot path), and
// broadcasts DEVICE_LIST_CHANGED so every client refetches and re-renders with
// the new type images / flags — no restart. Mirrors the Security Policy editor
// (authz.get / authz.update).
//
// Only display/behaviour columns are editable; identity/key columns (name,
// ids, class) are read-only here and change only via migrations, because code
// resolves clusters/types/attributes BY name.
//
// HOT POLARITY (cluster_adapter_dict.hot_value) is the third editable slice.
// It is scoped to a type's PRIMARY attribute — the one driving the card image
// and state text — and only when that attribute has exactly two mapped values,
// which is the only shape a single "which state is hot" picker can describe
// honestly (bitmaps aggregate hot_value across active bits, so they are out).
// Edits always land as a per-TYPE override row, never on the generic
// (endpoint_type_id=0) row a dozen other types inherit — see _writeHotState.

// ============================================================================
// DICT FLAG MEANINGS — ★★ THE ONE PLACE A FLAG COLUMN'S MEANING IS WRITTEN
// ============================================================================
// Every boolean column on attribute_dict, cluster_command_dict and
// cluster_event_dict, with THE
// QUESTION IT ANSWERS. dictFlags.test.js asserts this covers the schema, so a new flag column cannot be added without stating its meaning.
//
// ★ WHY THIS EXISTS. The schema is an immutable migration stream, so a column
// is defined in a historical file nobody may edit — no comment, no owner, no
// reader list. With the meaning written down nowhere, the next person infers it
// from the DATA, and the data misleads: a flag's rows almost always CORRELATE
// with a second, plausible reading. `user_interactive` is set on exactly
// LockState / OnOff / CurrentLevel, which are also exactly the attributes that
// deserve a control — so it reads like "earns a control" when it means "a
// PERSON physically operated this." The two only diverge at the first row where
// the answers differ (SystemMode earns a control and is not physically
// touched), which arrives months after the overload and is a silent bug.
//
// ★★ THE RULE, BEFORE REUSING ANY FLAG BELOW FOR A NEW PURPOSE:
//
//        Would I ever want a row where the old answer and the new answer
//        DIFFER? If yes, it is a DIFFERENT FIELD. Stop.
//
// Reuse is otherwise the house default and stays that way — this is the one
// place it must be argued rather than assumed.
//
// ★ WHEN THE ANSWER IS "different field": DERIVE, do not overload. is_telemetry
// is the worked example. The dict column keeps ONE meaning ("record this as a
// time series", Event.js ~431), and the display question is answered by a
// separate computed field in the projection (managers/Device.js ~630,
// `declares_telemetry && has_reported`). Source flag untouched, new question
// answered by a new field, one chokepoint to change later.
//
//   means     — the question the column answers, in one sentence.
//   editable  — the editor owns it. False = a protocol/spec fact imported from
//               the definitions, not a curation choice a user may flip.
const _ATTR_FLAG_MEANING = Object.freeze({
    suppress_watch: {
        editable: true,
        means:    'Do NOT offer this attribute as a WATCH SOURCE.',
    },
    suppress_routine: {
        editable: true,
        means:    'Do NOT offer this attribute as a routine WRITE TARGET. '
                + '⚠ The identically-named cluster_command_dict column is a '
                + 'DIFFERENT flag on a different table — see below.',
    },
    log_changes: {
        editable: true,
        means:    'Write this to the event_log audit trail — a change of the '
                + 'attribute, or (on cluster_event_dict, migration 2054) an '
                + 'occurrence of the event. One question, asked of both kinds '
                + 'of thing a device reports; the answer is read in one place.',
    },
    user_interactive: {
        editable: true,
        means:    'A report of this attribute that nothing else explains means A '
                + 'PERSON PHYSICALLY OPERATED THE DEVICE — a flipped switch, a '
                + 'turned dimmer, a thrown deadbolt. It is an ORIGIN ATTRIBUTION '
                + 'flag: it feeds source=\'user\' / ORIGIN.PHYSICAL and from '
                + 'there the override machinery and the event history. '
                + '⚠⚠ IT IS NOT "this attribute earns a control" — that question '
                + 'has its own column, `earns_control` (migration 2070), which '
                + 'diverged from this one at the first row that needed it. '
                + 'Seeding this one wider to render controls would attribute '
                + 'routine-driven changes to a person.',
    },
    earns_control: {
        editable: true,
        means:    'This attribute DESERVES A CONTROL on the service page — a '
                + 'toggle, a slider, a mode picker. It is what a person goes to '
                + 'the app to change. '
                + '⚠⚠ IT IS NOT `user_interactive`, which says a person operated '
                + 'the device BY HAND. The two agreed on all six rows that '
                + 'existed until Thermostat SystemMode, which earns a control and '
                + 'is never physically touched (migration 2070). Config that is '
                + 'set once and forgotten — setpoint LIMITS, PIR delays, ballast '
                + 'factor — is writable and does NOT earn a control; the catalog '
                + 'editor is where those live.',
    },
    is_telemetry: {
        editable: true,
        means:    'Record every value of this attribute as a TIME SERIES rather '
                + 'than as audit rows. Governs capture only — whether a chart is '
                + 'SHOWN is the derived facet in managers/Device.js.',
    },
    hide_by_default: {
        editable: true,
        means:    'Leave a change of this attribute out of the Event Viewer\'s '
                + 'TIDY view; "Show all data" brings it back (migration 3019). '
                + 'Read by EVENTS_GET and nothing else — the change is still '
                + 'RECORDED (that is log_changes) and still watchable. '
                + '★ THE TEST: hide only what nobody would choose as a watch '
                + 'source, because the tidy view already shows the same fact '
                + 'another way (counters, plumbing, a by-product). The tidy log '
                + 'is how a new device is LEARNED — press it, read what appears, '
                + 'watch that — so a distinct trigger must never be hidden (3020).',
    },
    display_in_ui: {
        editable: true,
        means:    'Show this attribute as a descriptor badge when it earned no '
                + 'other visible role (PowerMode AC/DC and its like).',
    },
    coalesce_transitions: {
        editable: false,
        means:    'This attribute RAMPS — a dimmer sweeping to a level emits a '
                + 'flood of intermediate values. Collapse a run of them into one '
                + 'event once it goes quiet, instead of logging every step.',
    },
    is_writable: {
        editable: false,
        means:    'PROTOCOL FACT: the spec says this attribute accepts a write. '
                + 'Declared, not proven — see project_declared_vs_reported.',
    },
    is_optional: {
        editable: false,
        means:    'PROTOCOL FACT: the spec makes this attribute optional for the '
                + 'cluster, so its absence on a device is not a fault.',
    },
    is_nullable: {
        editable: false,
        means:    'PROTOCOL FACT: the spec allows this attribute to report null.',
    },
    is_fixed: {
        editable: false,
        means:    'PROTOCOL FACT: the spec marks this attribute FIXED — declared '
                + 'once by the device and never changing while it runs (Matter '
                + '"F" quality, migration 3018). Never a watch source '
                + '(Dictionaries.offeredToWatches) and never a useful headline. '
                + 'NOT suppress_watch: that is a curation choice, this is a fact.',
    },
});

const _CMD_FLAG_MEANING = Object.freeze({
    suppress_routine: {
        editable: true,
        means:    'Do NOT offer this COMMAND in an authoring picker. '
                + '★ A COMMAND CARRIES ITS OWN suppress_routine, ON A DIFFERENT '
                + 'TABLE. Excluding every attribute of a cluster does NOT exclude '
                + 'its commands: the routine action picker offers commands '
                + '(Routine.js ROUTINE_GET_ENDPOINT_ACTIONS) and reads this '
                + 'column, so "Identify" went on being offered while both Identify '
                + 'ATTRIBUTES were flagged. 68 commands were curated this way by '
                + 'hand-written migration before the flag had an editor. '
                + '⚠ DELIBERATELY NOT applied in DeviceService.eligibleCommands — '
                + 'it is a presentation choice, not a fact about what the device '
                + 'can run, and Local\'s `On` carries it AND reaches a state.',
    },
    is_repeatable: {
        editable: false,
        means:    'Sending this command again when the device is ALREADY in the '
                + 'resulting state still does something (Play sounds again), so '
                + 'the already-in-state short-circuit must not skip it.',
    },
    is_provisional: {
        editable: false,
        means:    'PROTOCOL FACT: the spec marks this command provisional — not '
                + 'ratified, never offered. Dropped by eligibleCommands.',
    },
});

const _EVENT_FLAG_MEANING = Object.freeze({
    suppress_watch: {
        editable: true,
        means:    'Do NOT offer this cluster EVENT as a WATCH SOURCE (migration '
                + '3010). The same question the attribute column answers, asked '
                + 'of the other thing a device reports — so a bridged device\'s '
                + 'BridgedDeviceBasicInformation StartUp/Leave stop being offered.',
    },
    log_changes: {
        editable: true,
        means:    'Write each occurrence of this event to the event_log audit '
                + 'trail (migration 2054). Same meaning as the attribute column. '
                + 'ON for every event since 3019, so every event-fired watch has '
                + 'a cause row to link its chain from.',
    },
    hide_by_default: {
        editable: true,
        means:    'Leave this event out of the Event Viewer\'s TIDY view (3019). '
                + 'Same meaning and same test as the attribute column: mostly '
                + 'ECHO events, which only repeat an attribute already shown. '
                + 'Never a button\'s presses — each is its own trigger (3020).',
    },
    is_optional: {
        editable: false,
        means:    'PROTOCOL FACT: the spec makes this event optional for the '
                + 'cluster, so a device that never sends it is not at fault.',
    },
    is_provisional: {
        editable: false,
        means:    'PROTOCOL FACT: the spec marks this event provisional — not '
                + 'ratified.',
    },
});

// The flag columns this editor owns, derived from the registry above so the
// meanings and the editable set can never drift apart.
const _editable = (meaning) => Object.keys(meaning).filter(f => meaning[f].editable);

const _ATTR_FLAGS = _editable(_ATTR_FLAG_MEANING);
const _CMD_FLAGS  = _editable(_CMD_FLAG_MEANING);
const _EVENT_FLAGS = _editable(_EVENT_FLAG_MEANING);

export { _ATTR_FLAG_MEANING, _CMD_FLAG_MEANING, _EVENT_FLAG_MEANING };

// service_image is a bare image-name token (resolved to <name>-hot/cold.svg on
// the client). Guard against anything that isn't a plain token, or null/'' to clear.
const _IMAGE_RE = /^[A-Za-z0-9 _-]+$/;

export function catalogHandlers(app) {

    /**
     * The two values a type's IDENTITY attribute can take, with their polarity —
     * or null when the type has no primary cluster, or the attribute is not
     * two-valued.
     *
     * The identity attribute, not the headline: polarity is what picks the hot
     * or cold IMAGE, and the image follows identity_attribute_id. The two are
     * the same attribute for nearly every type; where they differ
     * (ElectricalSensor), editing the headline's polarity here changed nothing
     * the image read.
     *
     * Reads through Dictionaries.adapterValues(), the ONE place the generic ⇢
     * override fallback is spelled out, so the editor shows exactly the rows the
     * resolver would use. Sorted inbound_value descending so the truthy state
     * ('true' > 'false', '1' > '0') reads first.
     */
    function hotStateOf(Type_) {
        if (Type_.primary_cluster_id == null) return null;
        const attribute_id = Type_.identity_attribute_id ?? 0;
        const Rows_ = Object.values(app.Dictionaries.adapterValues(
            Type_.protocol, Type_.primary_cluster_id, attribute_id, Type_.endpoint_type_id));
        if (Rows_.length !== 2) return null;
        Rows_.sort((a, b) => String(b.inbound_value).localeCompare(String(a.inbound_value)));
        return {
            protocol:      Type_.protocol,
            endpoint_type_id: Type_.endpoint_type_id,
            cluster_id:    Type_.primary_cluster_id,
            attribute_id,
            // Whether this type already carries its own rows, or is reading the
            // generic ones — drives the "inherited / overridden" hint.
            is_override:   Rows_.some(r => r.endpoint_type_id) ? 1 : 0,
            values: Rows_.map(r => ({
                inbound_value:  r.inbound_value,
                internal_value: r.internal_value,
                hot_value:      r.hot_value ?? null,
            })),
        };
    }

    /**
     * The values each primary-cluster attribute of this type can hold, by the
     * name the server stores — what an image-state condition compares against.
     * Only attributes with a mapped vocabulary are listed; any other is typed
     * as a number. Read through adapterValues() for the same reason as
     * hotStateOf: the editor offers exactly what the resolver stores.
     */
    function imageValuesOf(Type_) {
        if (Type_.primary_cluster_id == null) return null;
        const Attrs_ = app.Dictionaries.ATTRIBUTE_DICT?.[Type_.protocol]?.[Type_.primary_cluster_id] ?? {};
        const attrs = [];
        for (const attribute_id of Object.keys(Attrs_).map(Number)) {
            const values = [...new Set(Object.values(app.Dictionaries.adapterValues(
                Type_.protocol, Type_.primary_cluster_id, attribute_id, Type_.endpoint_type_id))
                .map(R_ => R_.internal_value))];
            if (values.length) attrs.push({ attribute_id, values });
        }
        return { protocol: Type_.protocol, endpoint_type_id: Type_.endpoint_type_id, attrs };
    }

    // Snapshot the editable catalog (shared by get and update's return value).
    async function readCatalog() {
        const endpoint_types = await app.Database.all(
            `SELECT protocol, endpoint_type_id, name, class, service_image, icon_always_hot,
                    is_overridable, is_annunciator,
                    primary_cluster_id, primary_attribute_id, identity_attribute_id
               FROM endpoint_type_dict ORDER BY protocol, name`);
        const type_clusters = await app.Database.all(
            `SELECT protocol, endpoint_type_id, cluster_id
               FROM endpoint_type_cluster_dict
              ORDER BY protocol, endpoint_type_id, cluster_id`);
        const attributes = await app.Database.all(
            `SELECT protocol, cluster_id, attribute_id, name,
                    ${_ATTR_FLAGS.join(', ')}
               FROM attribute_dict ORDER BY protocol, cluster_id, attribute_id`);
        // Only the commands the routine/watch editors could ever offer:
        // 'server' rows are responses and is_provisional ones are dropped by
        // eligibleCommands regardless, so showing either would be a toggle that
        // changes nothing.
        const commands = await app.Database.all(
            `SELECT protocol, cluster_id, command_id, name,
                    ${_CMD_FLAGS.join(', ')}
               FROM cluster_command_dict
              WHERE direction = 'client' AND is_provisional = 0
              ORDER BY protocol, cluster_id, command_id`);
        const events = await app.Database.all(
            `SELECT protocol, cluster_id, event_id, name,
                    ${_EVENT_FLAGS.join(', ')}
               FROM cluster_event_dict ORDER BY protocol, cluster_id, event_id`);
        const cluster_names = await app.Database.all(
            `SELECT protocol, cluster_id, name, is_common
               FROM cluster_dict ORDER BY protocol, cluster_id`);
        // How many endpoint types reference each cluster — the honest blast
        // radius shown as a "⚠ N types" badge on each attribute row.
        const cluster_type_counts = await app.Database.all(
            `SELECT protocol, cluster_id, COUNT(DISTINCT endpoint_type_id) AS type_count
               FROM endpoint_type_cluster_dict GROUP BY protocol, cluster_id`);
        // Polarity comes from the in-memory dicts, not a query — the merge of
        // generic and override rows only exists there.
        const hot_states = endpoint_types.map(hotStateOf).filter(Boolean);
        // Every type's list, empty ones included: an empty list is a state the
        // editor shows ("none — hot/cold decides"), not a missing one.
        const image_states = endpoint_types.map(T_ => ({
            protocol: T_.protocol, endpoint_type_id: T_.endpoint_type_id,
            rows: app.Dictionaries.imageStatesOf(T_.protocol, T_.endpoint_type_id),
        }));
        const image_values = endpoint_types.map(imageValuesOf).filter(Boolean);
        return { endpoint_types, type_clusters, attributes, commands, events, cluster_names,
                 cluster_type_counts, hot_states, image_states, image_values };
    }

    return {

        [COMMANDS.CATALOG_GET]: async (_params, _user) => {
            return await readCatalog();
        },

        [COMMANDS.CATALOG_UPDATE]: async (params, user) => {
            requireParams(params, ['endpoint_types', 'attributes']);
            const { endpoint_types, attributes } = params;
            const hot_states = params.hot_states ?? [];
            const commands   = params.commands ?? [];
            const events     = params.events ?? [];
            const image_states = params.image_states ?? [];
            const fail  = (msg) => { throw new CommandError(ERRORS.INVALID_REQUEST, msg); };
            const b01   = (v) => (v ? 1 : 0);

            if (![endpoint_types, attributes, hot_states, commands, events, image_states].every(Array.isArray)) {
                fail('endpoint_types, attributes, hot_states, commands, events and image_states must be arrays');
            }

            const ETD  = app.Dictionaries?.ENDPOINT_TYPE_DICT ?? {};
            const ATTR = app.Dictionaries?.ATTRIBUTE_DICT ?? {};
            const CMD  = app.Dictionaries?.CLUSTER_COMMAND_DICT ?? {};
            const EVT  = app.Dictionaries?.CLUSTER_EVENT_DICT ?? {};

            // ── Shape / existence validation (against the in-memory dicts) ────
            for (const et of endpoint_types) {
                if (!ETD?.[et?.protocol]?.[et?.endpoint_type_id]) {
                    fail(`Unknown endpoint type ${et?.protocol}/${et?.endpoint_type_id}`);
                }
                if (et.service_image != null && et.service_image !== ''
                    && !_IMAGE_RE.test(et.service_image)) {
                    fail(`Invalid service_image "${et.service_image}"`);
                }
                // Identity/headline pointers: non-negative integers. When the
                // type has a primary cluster, a non-zero pointer must name an
                // attribute that cluster actually defines — catching typos at
                // save time instead of silently losing the card's headline.
                const primary_cluster_id = ETD[et.protocol][et.endpoint_type_id].primary_cluster_id ?? null;
                for (const col of ['primary_attribute_id', 'identity_attribute_id']) {
                    const v = et[col] ?? 0;
                    if (!Number.isInteger(v) || v < 0) {
                        fail(`Invalid ${col} "${et[col]}" for ${et.protocol}/${et.endpoint_type_id}`);
                    }
                    if (v !== 0 && (primary_cluster_id == null
                        || !ATTR?.[et.protocol]?.[primary_cluster_id]?.[v])) {
                        fail(`${col} ${v} is not an attribute of ${et.protocol} cluster ${primary_cluster_id} (${et.protocol}/${et.endpoint_type_id})`);
                    }
                }
            }
            for (const a of attributes) {
                if (!ATTR?.[a?.protocol]?.[a?.cluster_id]?.[a?.attribute_id]) {
                    fail(`Unknown attribute ${a?.protocol}/${a?.cluster_id}/${a?.attribute_id}`);
                }
            }
            for (const c of commands) {
                if (!CMD?.[c?.protocol]?.[c?.cluster_id]?.[c?.command_id]) {
                    fail(`Unknown command ${c?.protocol}/${c?.cluster_id}/${c?.command_id}`);
                }
            }
            for (const e of events) {
                if (!EVT?.[e?.protocol]?.[e?.cluster_id]?.[e?.event_id]) {
                    fail(`Unknown event ${e?.protocol}/${e?.cluster_id}/${e?.event_id}`);
                }
            }
            // Polarity: the target must be a real type (never endpoint_type_id 0
            // — an override is by definition type-scoped), a real attribute, and
            // two-valued, with the nominated hot state among those two values.
            for (const hs of hot_states) {
                if (!hs?.endpoint_type_id || !ETD?.[hs?.protocol]?.[hs.endpoint_type_id]) {
                    fail(`Unknown endpoint type ${hs?.protocol}/${hs?.endpoint_type_id} in hot_states`);
                }
                if (!ATTR?.[hs.protocol]?.[hs.cluster_id]?.[hs.attribute_id]) {
                    fail(`Unknown attribute ${hs.protocol}/${hs.cluster_id}/${hs.attribute_id} in hot_states`);
                }
                const Rows_ = Object.values(app.Dictionaries.adapterValues(
                    hs.protocol, hs.cluster_id, hs.attribute_id, hs.endpoint_type_id));
                if (Rows_.length !== 2) {
                    fail(`${hs.protocol}/${hs.cluster_id}/${hs.attribute_id} is not a two-valued attribute`);
                }
                if (!Rows_.some(r => r.inbound_value === hs.hot_inbound_value)) {
                    fail(`hot_inbound_value "${hs.hot_inbound_value}" is not a value of `
                       + `${hs.protocol}/${hs.cluster_id}/${hs.attribute_id}`);
                }
            }

            // Image states — a type's WHOLE list, replaced. Conditions name an
            // attribute of the type's primary cluster: those are the only ones
            // a service is guaranteed to carry in primary_attrs, which is all
            // the client evaluates against.
            for (const is of image_states) {
                const Type_ = ETD?.[is?.protocol]?.[is?.endpoint_type_id];
                if (!Type_) fail(`Unknown endpoint type ${is?.protocol}/${is?.endpoint_type_id} in image_states`);
                if (!Array.isArray(is.rows)) fail(`image_states rows for ${is.protocol}/${is.endpoint_type_id} must be an array`);
                const problem = imageStatesProblem(is.rows);
                if (problem) fail(`${Type_.name}: ${problem}`);
                for (const Row_ of is.rows) {
                    if (isDefaultImageRow(Row_)) continue;
                    if (Row_.cluster_id !== Type_.primary_cluster_id
                        || !ATTR?.[is.protocol]?.[Row_.cluster_id]?.[Row_.attribute_id]) {
                        fail(`${Type_.name}: an image state must test an attribute of its primary cluster`);
                    }
                }
            }

            // ── Transactional replace of the changed rows ─────────────────────
            // Use the transaction's own tx handle for every write (calling
            // app.Database.run() here would re-enter the write-serialization
            // chain the transaction already holds and deadlock it).
            await app.Database.transaction(async (tx) => {
                for (const et of endpoint_types) {
                    // ⚠ 8 placeholders, 8 params — counted deliberately. node:sqlite
                    // binds a MISSING param as NULL without complaining (only too
                    // MANY throws), so a params array one short of its column list
                    // silently writes a NULL into a NOT NULL column instead of
                    // failing. Both flags added here are NOT NULL DEFAULT 0.
                    await tx.run(
                        `UPDATE endpoint_type_dict
                            SET service_image = ?, icon_always_hot = ?,
                                is_overridable = ?, is_annunciator = ?,
                                primary_attribute_id = ?, identity_attribute_id = ?
                          WHERE protocol = ? AND endpoint_type_id = ?`,
                        [et.service_image || null, b01(et.icon_always_hot),
                         b01(et.is_overridable), b01(et.is_annunciator),
                         et.primary_attribute_id ?? 0, et.identity_attribute_id ?? 0,
                         et.protocol, et.endpoint_type_id]);
                }
                for (const a of attributes) {
                    const set = _ATTR_FLAGS.map(f => `${f} = ?`).join(', ');
                    await tx.run(
                        `UPDATE attribute_dict SET ${set}
                          WHERE protocol = ? AND cluster_id = ? AND attribute_id = ?`,
                        [..._ATTR_FLAGS.map(f => b01(a[f])),
                         a.protocol, a.cluster_id, a.attribute_id]);
                }
                for (const c of commands) {
                    const set = _CMD_FLAGS.map(f => `${f} = ?`).join(', ');
                    await tx.run(
                        `UPDATE cluster_command_dict SET ${set}
                          WHERE protocol = ? AND cluster_id = ? AND command_id = ?
                            AND direction = 'client'`,
                        [..._CMD_FLAGS.map(f => b01(c[f])),
                         c.protocol, c.cluster_id, c.command_id]);
                }
                for (const e of events) {
                    const set = _EVENT_FLAGS.map(f => `${f} = ?`).join(', ');
                    await tx.run(
                        `UPDATE cluster_event_dict SET ${set}
                          WHERE protocol = ? AND cluster_id = ? AND event_id = ?`,
                        [..._EVENT_FLAGS.map(f => b01(e[f])),
                         e.protocol, e.cluster_id, e.event_id]);
                }
                // ── Hot polarity — rewrite this type's override rows ──────────
                // Replace rather than UPDATE: the type may have no override rows
                // yet (it was inheriting the generic pair), and a full 2-row
                // replace covers mint and edit with one path.
                //
                // ⚠ internal_value is CARRIED OVER from the row currently in
                // effect, never regenerated. An override exists for two
                // independent reasons — custom value NAMES (Valve's Open/Closed
                // vs the generic On/Off) and polarity — and rewriting polarity
                // must not silently rename a type's states back to the generic.
                // It is also the stored state (`new_value`) that watches compare
                // against, so changing it here would strand live rows.
                for (const hs of hot_states) {
                    const Rows_ = Object.values(app.Dictionaries.adapterValues(
                        hs.protocol, hs.cluster_id, hs.attribute_id, hs.endpoint_type_id));
                    const Generic_ = app.Dictionaries.adapterValues(
                        hs.protocol, hs.cluster_id, hs.attribute_id, 0);
                    const hotOf = (r) => (r.inbound_value === hs.hot_inbound_value ? 1 : 0);

                    // An override that would say exactly what the generic rows
                    // already say is deleted instead of stored — that is both
                    // "revert to default" and the reason this table doesn't silt
                    // up with redundant rows. BOTH columns must match: matching
                    // polarity alone would drop a type's custom value names.
                    const redundant = Rows_.every(r => {
                        const G_ = Generic_[r.inbound_value];
                        return G_ && (G_.hot_value ?? 0) === hotOf(r)
                                  && G_.internal_value === r.internal_value;
                    });

                    // Scoped to this type — the generic rows are never touched.
                    await tx.run(
                        `DELETE FROM cluster_adapter_dict
                          WHERE protocol = ? AND cluster_id = ? AND attribute_id = ?
                            AND endpoint_type_id = ?`,
                        [hs.protocol, hs.cluster_id, hs.attribute_id, hs.endpoint_type_id]);

                    if (redundant) continue;
                    const type_name = ETD[hs.protocol][hs.endpoint_type_id].name ?? null;
                    for (const R_ of Rows_) {
                        await tx.run(
                            `INSERT INTO cluster_adapter_dict
                                (protocol, cluster_id, attribute_id, internal_value,
                                 inbound_value, endpoint_type_id, endpoint_type_name, hot_value)
                             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                            [hs.protocol, hs.cluster_id, hs.attribute_id, R_.internal_value,
                             R_.inbound_value, hs.endpoint_type_id, type_name, hotOf(R_)]);
                    }
                }
                for (const is of image_states) {
                    await tx.run(
                        `DELETE FROM endpoint_type_image_dict
                          WHERE protocol = ? AND endpoint_type_id = ?`,
                        [is.protocol, is.endpoint_type_id]);
                    for (const [i, Row_] of is.rows.entries()) {
                        const isDefault = isDefaultImageRow(Row_);
                        await tx.run(
                            `INSERT INTO endpoint_type_image_dict
                                (protocol, endpoint_type_id, sort, image_state, cluster_id,
                                 attribute_id, comparison_operator, internal_value, threshold_value)
                             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                            [is.protocol, is.endpoint_type_id, i + 1, Row_.image_state,
                             isDefault ? null : Row_.cluster_id,
                             isDefault ? null : Row_.attribute_id,
                             isDefault ? 'eq' : Row_.comparison_operator,
                             isDefault ? null : String(Row_.internal_value),
                             isDefault || Row_.threshold_value == null || Row_.threshold_value === ''
                                 ? null : String(Row_.threshold_value)]);
                    }
                }
            });

            // ── Live re-load of the affected in-memory dictionaries ───────────
            // endpoint_type_dict is a flat map; attribute_dict rebuilds its
            // universal-attribute fan-out — loadDictionary handles both.
            if (endpoint_types.length) {
                await app.Dictionaries.loadDictionary('endpoint_type_dict',
                    ['protocol', 'endpoint_type_id']);
            }
            if (attributes.length) {
                await app.Dictionaries.loadDictionary('attribute_dict',
                    ['protocol', 'cluster_id', 'attribute_id']);
            }
            // eligibleCommands() reads CLUSTER_COMMAND_DICT on every call, so the
            // routine picker drops the command as soon as this reload lands.
            if (commands.length) {
                await app.Dictionaries.loadDictionary('cluster_command_dict',
                    ['protocol', 'cluster_id', 'command_id']);
            }
            // The watch picker and Event.js's log_changes check both read
            // CLUSTER_EVENT_DICT per call, so the reload is the whole change.
            if (events.length) {
                await app.Dictionaries.loadDictionary('cluster_event_dict',
                    ['protocol', 'cluster_id', 'event_id']);
            }
            // Its own loader — the generic/override split and the merge cache
            // are built there, not by the generic loadDictionary path.
            if (hot_states.length) {
                await app.Dictionaries.loadClusterAdapterDict();
            }
            if (image_states.length) {
                await app.Dictionaries.loadDictionary('endpoint_type_image_dict',
                    ['protocol', 'endpoint_type_id', 'sort']);
            }

            // Every client refetches DEVICE_GET_ALL on this event, so icons,
            // images, and flag-derived UI refresh with no restart.
            app.broadcastEvent(EVENTS.DEVICE_LIST_CHANGED, {});

            log(app, 'INFO', 'Catalog',
                `Device catalog updated by ${user.email || user.user_id}`,
                { endpoint_types: endpoint_types.length, attributes: attributes.length,
                  commands: commands.length, events: events.length,
                  hot_states: hot_states.length, image_states: image_states.length });

            return await readCatalog();
        },
    };
}
