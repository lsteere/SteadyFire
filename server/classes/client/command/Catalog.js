// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { CommandError, requireParams } from './_shared.js';
import { COMMANDS, EVENTS, ERRORS } from '../../../../shared/Shared.js';
import { log } from '../../../../shared/Utils.js';

// ============================================================================
// CATALOG HANDLERS — Device Catalog editor (dev tools)
// ============================================================================
// catalog.get returns the editable slices of the runtime dictionary tables
// (endpoint_type_dict + attribute_dict) plus the structure the client needs to
// present them device-type-first (which clusters a type carries, cluster names,
// and how many types share each cluster — the attribute-edit blast radius).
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

// The attribute_dict flag columns this editor owns. All booleans.
const _ATTR_FLAGS = [
    'suppress_watch', 'suppress_routine', 'log_changes',
    'user_interactive', 'is_telemetry', 'display_in_ui',
];

// service_image is a bare image-name token (resolved to <name>-hot/cold.svg on
// the client). Guard against anything that isn't a plain token, or null/'' to clear.
const _IMAGE_RE = /^[A-Za-z0-9 _-]+$/;

export function catalogHandlers(app) {

    // Snapshot the editable catalog (shared by get and update's return value).
    async function readCatalog() {
        const endpoint_types = await app.Database.all(
            `SELECT protocol, endpoint_type_id, name, class, service_image, icon_always_hot,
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
        const cluster_names = await app.Database.all(
            `SELECT protocol, cluster_id, name, is_common
               FROM cluster_dict ORDER BY protocol, cluster_id`);
        // How many endpoint types reference each cluster — the honest blast
        // radius shown as a "⚠ N types" badge on each attribute row.
        const cluster_type_counts = await app.Database.all(
            `SELECT protocol, cluster_id, COUNT(DISTINCT endpoint_type_id) AS type_count
               FROM endpoint_type_cluster_dict GROUP BY protocol, cluster_id`);
        return { endpoint_types, type_clusters, attributes, cluster_names, cluster_type_counts };
    }

    return {

        [COMMANDS.CATALOG_GET]: async (_params, _user) => {
            return await readCatalog();
        },

        [COMMANDS.CATALOG_UPDATE]: async (params, user) => {
            requireParams(params, ['endpoint_types', 'attributes']);
            const { endpoint_types, attributes } = params;
            const fail  = (msg) => { throw new CommandError(ERRORS.INVALID_REQUEST, msg); };
            const b01   = (v) => (v ? 1 : 0);

            if (![endpoint_types, attributes].every(Array.isArray)) {
                fail('endpoint_types and attributes must be arrays');
            }

            const ETD  = app.Dictionaries?.ENDPOINT_TYPE_DICT ?? {};
            const ATTR = app.Dictionaries?.ATTRIBUTE_DICT ?? {};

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

            // ── Transactional replace of the changed rows ─────────────────────
            // Use the transaction's own tx handle for every write (calling
            // app.Database.run() here would re-enter the write-serialization
            // chain the transaction already holds and deadlock it).
            await app.Database.transaction(async (tx) => {
                for (const et of endpoint_types) {
                    await tx.run(
                        `UPDATE endpoint_type_dict
                            SET service_image = ?, icon_always_hot = ?,
                                primary_attribute_id = ?, identity_attribute_id = ?
                          WHERE protocol = ? AND endpoint_type_id = ?`,
                        [et.service_image || null, b01(et.icon_always_hot),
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

            // Every client refetches DEVICE_GET_ALL / ENDPOINT_GET_ALL on this
            // event, so icons, images, and flag-derived UI refresh with no restart.
            app.broadcastEvent(EVENTS.DEVICE_LIST_CHANGED, {});

            log(app, 'INFO', 'Catalog',
                `Device catalog updated by ${user.email || user.user_id}`,
                { endpoint_types: endpoint_types.length, attributes: attributes.length });

            return await readCatalog();
        },
    };
}
