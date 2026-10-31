// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import fs   from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import db   from './lib/db.js';
import {
    to_int,
    ensure_array,
    parse_device_types_file
} from './lib/xml_parser.js';

const _dir = path.dirname(fileURLToPath(import.meta.url));

const PROTOCOL         = 'Matter';
const DEVICE_TYPE_FILE = path.join(_dir, '..', 'connectedhomeip/src/app/zap-templates/zcl/data-model/chip/matter-devices.xml');

const counts = {
    device_types:     0,
    cluster_mappings: 0,
    skipped:          []
};


// ─────────────────────────────────────────────────────────────
// Convert Space Case to PascalCase  e.g. Mounted Dimmable Load Control → MountedDimmableLoadControl
// ─────────────────────────────────────────────────────────────
function space_to_pascal(str) {
    if (!str) return null;
    return str
        .trim()
        .split(/\s+/)
        .map(w => w.charAt(0).toUpperCase() + w.slice(1))
        .join('');
}

// ─────────────────────────────────────────────────────────────
// endpoint_type_dict
// ─────────────────────────────────────────────────────────────
const INT_MAX = 2147483647;

async function upsert_device_type(client, device_type) {
    const device_type_id = to_int(device_type.deviceId?.['#text'] || device_type.deviceId);
    if (!device_type_id) return null;
    if (device_type_id > INT_MAX) {
        console.warn(`  SKIP: device_type_id ${device_type_id} (0x${device_type_id.toString(16).toUpperCase()}) out of integer range`);
        return null;
    }

    const type_name   = device_type.typeName?.trim() || null;
    const pascal_name = space_to_pascal(type_name);

    await client.query(`
        INSERT INTO endpoint_type_dict
            (protocol, endpoint_type_id, name, code_name, class, scope,
             revision, superset, description, system_name)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
        ON CONFLICT (protocol, endpoint_type_id) DO UPDATE SET
            name        = EXCLUDED.name,
            code_name   = EXCLUDED.code_name,
            class       = EXCLUDED.class,
            scope       = EXCLUDED.scope,
            revision    = EXCLUDED.revision,
            superset    = EXCLUDED.superset,
            description = EXCLUDED.description,
            system_name = EXCLUDED.system_name
    `, [
        PROTOCOL,
        device_type_id,
        pascal_name,
        device_type.name?.trim()     || null,
        device_type.class?.trim()    || null,
        device_type.scope?.trim()    || null,
        to_int(device_type.revision),
        device_type.superset?.trim() || null,
        null,
        pascal_name  // system_name — always the PascalCase name
    ]);

    counts.device_types++;
    return device_type_id;
}

// ─────────────────────────────────────────────────────────────
// endpoint_type_cluster_dict
// ─────────────────────────────────────────────────────────────

async function upsert_device_type_clusters(client, device_type_id, includes) {
    for (const inc of includes) {
        const cluster_name = inc['@_cluster'];
        if (!cluster_name) continue;

        const lookup = await client.query(
            `SELECT cluster_id FROM cluster_dict WHERE protocol = $1 AND LOWER(name) = LOWER($2) LIMIT 1`,
            [PROTOCOL, cluster_name]
        );
        if (lookup.rows.length === 0) {
            console.warn(`    WARN: no cluster_dict match for "${cluster_name}" — skipped`);
            continue;
        }
        const cluster_id = lookup.rows[0].cluster_id;
        const is_server  = inc['@_server'] === 'true' ? 1 : 0;

        await client.query(`
            INSERT INTO endpoint_type_cluster_dict
                (protocol, endpoint_type_id, cluster_id, is_server, is_required)
            VALUES ($1, $2, $3, $4, $5)
            ON CONFLICT (protocol, endpoint_type_id, cluster_id) DO UPDATE SET
                is_server   = EXCLUDED.is_server,
                is_required = EXCLUDED.is_required
        `, [PROTOCOL, device_type_id, cluster_id, is_server, 1]);

        counts.cluster_mappings++;
    }
}

// ─────────────────────────────────────────────────────────────
// Main
// ─────────────────────────────────────────────────────────────
async function main() {
    const xml_content  = fs.readFileSync(DEVICE_TYPE_FILE, 'utf8');
    const device_types = parse_device_types_file(xml_content);
    console.log(`Found ${device_types.length} device types\n`);

    const client = await db.connect();
    try {
        await client.query('BEGIN');
        try {
            for (const device_type of device_types) {
                const device_type_id = await upsert_device_type(client, device_type);
                if (!device_type_id) {
                    console.warn(`  SKIP: no device_type_id for ${device_type.name}`);
                    continue;
                }
                const includes = ensure_array(device_type.clusters?.include);
                await upsert_device_type_clusters(client, device_type_id, includes);
                console.log(`  Processed device type ${device_type_id} — ${device_type.typeName} (${includes.length} clusters)`);
            }
            await client.query('COMMIT');
        } catch (err) {
            await client.query('ROLLBACK');
            throw err;
        }
    } finally {
        client.release();
        await db.end();
    }

    console.log('\n─── Import Summary ───────────────────────────────');
    console.log(`  Device types:     ${counts.device_types}`);
    console.log(`  Cluster mappings: ${counts.cluster_mappings}`);
    if (counts.skipped.length > 0) {
        console.log(`  Skipped:          ${counts.skipped.length}`);
        counts.skipped.forEach(s => console.log(`    - ${s}`));
    }
    console.log('──────────────────────────────────────────────────');
}

main().catch(err => {
    console.error('Fatal error:', err);
    process.exit(1);
});