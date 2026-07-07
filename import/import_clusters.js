import fs   from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import db   from './lib/db.js';
import {
    ensure_array,
    to_int,
    mask_to_bit_position,
    parse_cluster_file
} from './lib/xml_parser.js';

const _dir = path.dirname(fileURLToPath(import.meta.url));
const VALUE_OVERRIDES = JSON.parse(
    fs.readFileSync(path.join(_dir, 'lib', 'value_overrides.json'), 'utf8')
);

const PROTOCOL        = 'Matter';
const UNIVERSAL_FLOOR = 65528;   // skip attributes 65528-65533
const INT_MAX         = 2147483647;  // skip test/internal clusters with out-of-range IDs
const XML_DIR         = '/home/lsteere/auto/connectedhomeip/src/app/zap-templates/zcl/data-model/chip';

// ─────────────────────────────────────────────────────────────
// Counters for final summary log
// ─────────────────────────────────────────────────────────────
const counts = {
    clusters:      0,
    attributes:    0,
    derived:       0,   // attributes that received at least one derived value
    types:         0,
    type_items:    0,
    features:      0,
    events:        0,
    event_fields:  0,
    commands:          0,
    command_args:      0,
    resolved_args:     0,   // args whose generic base type was resolved to a named type
    required_features: 0,   // commands whose required_feature was resolved from conformance
    adapter_rows:           0,
    endpoint_type_rows:     0,
    value_overrides: 0,
    skipped:                []
};

// ─────────────────────────────────────────────────────────────
// Derivation lookup tables
//
// These tables drive derive_attribute_defaults() below and are
// the single source of truth for all auto-derived attribute columns.
// ─────────────────────────────────────────────────────────────

// Matter spec-defined type names whose unit is intrinsic.
// Every attribute using one of these types carries the same unit
// regardless of which cluster it belongs to.
const TYPE_UNITS = {
    voltage_mv:  'mV',
    amperage_ma: 'mA',
    power_mw:    'mW',
    power_mva:   'mVA',
    power_mvar:  'mVAR',
    temperature: '°C',
};

// Types whose wire value is in milli-units (divide by 1000 for display).
// Used to derive multiplier, precision, and conversion_type together.
const MILLI_TYPES = new Set([
    'voltage_mv', 'amperage_ma', 'power_mw', 'power_mva', 'power_mvar'
]);

// Attribute names that are unique across all clusters —
// the name alone is sufficient to determine the unit.
const NAME_UNITS = {
//    LocalTemperature:                 '°C',
    LocalTemperatureCalibration:      '0.1°C',
//    AbsMinHeatSetpointLimit:          '°C',
//    AbsMaxHeatSetpointLimit:          '°C',
//    AbsMinCoolSetpointLimit:          '°C',
//    AbsMaxCoolSetpointLimit:          '°C',
//    OccupiedCoolingSetpoint:          '°C',
//    OccupiedHeatingSetpoint:          '°C',
    ColorTemperatureMireds:           'mireds',
    ColorTempPhysicalMinMireds:       'mireds',
    ColorTempPhysicalMaxMireds:       'mireds',
    TargetPositionTiltPercent100ths:  '%',
    CurrentPositionTiltPercent100ths: '%',
    IdentifyTime:                     's',
    AutoRelockTime:                   'seconds',
    RemainingTime:                    '1/10s',
    OnTime:                           '1/10s',
    OffWaitTime:                      '1/10s',
    OnOffTransitionTime:              '1/10s',
    PowerFactor:                      '%',
    Frequency:                        'mHz',
};

// Attribute names that are ambiguous across clusters (e.g. every sensor
// cluster has a MeasuredValue) — resolved by adding cluster_id as a
// second key. Cluster IDs are stable Matter spec values.
const CLUSTER_NAME_UNITS = {
    1024: { MeasuredValue: 'lux',      MinMeasuredValue: 'lux',      MaxMeasuredValue: 'lux',      Tolerance: 'lux'      },  // Illuminance
//    1026: { MeasuredValue: '°C',       MinMeasuredValue: '°C',       MaxMeasuredValue: '°C'                           },  // Temperature Measurement
    1027: { MeasuredValue: '0.1 kPa',  MinMeasuredValue: '0.1 kPa',  MaxMeasuredValue: '0.1 kPa',  Tolerance: '0.1 kPa'  },  // Pressure Measurement
    1029: { MeasuredValue: '0.01% RH', MinMeasuredValue: '0.01% RH', MaxMeasuredValue: '0.01% RH', Tolerance: '0.01% RH' },  // Relative Humidity
};

// Cluster-specific attribute conversion types.
// Keyed by cluster_id then attribute name — used where the conversion
// type cannot be determined from the attribute type or name alone.
const CLUSTER_NAME_CONVERSION = {
    8: { CurrentLevel: 'level' },   // LevelControl — 0-254 wire → 0-100%
};

// ─────────────────────────────────────────────────────────────
// Derive unit, conversion_type, multiplier, precision
//
// Called once per attribute row during upsert_attributes().
// Returns null for any column that cannot be determined from the
// available data — the UPDATE in upsert_attributes() uses COALESCE
// so only NULL columns are touched, preserving hand-curated values.
//
// Priority order for unit:
//   1. TYPE_UNITS     — spec-defined type name carries the unit
//   2. NAME_UNITS     — globally unique attribute name
//   3. CLUSTER_NAME_UNITS — ambiguous name disambiguated by cluster_id
//
// conversion_type is derived from the resolved unit, or from
// CLUSTER_NAME_CONVERSION for attributes that need a cluster-specific override.
// ─────────────────────────────────────────────────────────────
function derive_attribute_defaults(cluster_id, type, name) {

    // ── unit ────────────────────────────────────────────────────────────
    const unit = TYPE_UNITS[type]
        ?? NAME_UNITS[name]
        ?? CLUSTER_NAME_UNITS[cluster_id]?.[name]
        ?? null;

    // ── conversion_type ─────────────────────────────────────────────────
    // CLUSTER_NAME_CONVERSION takes priority — handles attributes whose
    // conversion type cannot be determined from type or unit alone.
    let conversion_type = CLUSTER_NAME_CONVERSION[cluster_id]?.[name] ?? null;
    if (conversion_type === null) {
        if      (unit === 'lux')                              conversion_type = 'illuminance';
        else if (unit === 'mireds')                           conversion_type = 'color_temp';
        else if (type === 'epoch_s' || type === 'epoch_us')   conversion_type = 'epoch';
        else if (MILLI_TYPES.has(type))                       conversion_type = 'linear';
    }
    // All other numeric attributes default to null — ValueResolver falls
    // through to resolveLinear() which is equivalent to linear with
    // multiplier=1 and no conversion overhead.

    // ── multiplier ──────────────────────────────────────────────────────
    let multiplier;
    if      (MILLI_TYPES.has(type))    multiplier = 0.001;
    else if (type === 'temperature')   multiplier = 0.01;
    else                               multiplier = 1.0;

    // ── precision ───────────────────────────────────────────────────────────
    // Default is 0 — integers, chars, arrays, and anything unrecognised
    // have no fractional part worth displaying.
    // Exceptions by decimal places needed:
    //   3 — milli-unit types (wire value divided by 1000 for display)
    //   2 — named semantic types that carry meaningful fractional values
    //   1 — (none currently; reserved for future types)
    const PRECISION_3 = MILLI_TYPES;
    const PRECISION_2 = new Set([
        'temperature', 'percent', 'percent100ths',
        'single', 'elapsed_s', 'energy_mwh',
    ]);

    let precision;
    if      (PRECISION_3.has(type))   precision = 3;
    else if (PRECISION_2.has(type))   precision = 2;
    else                              precision = 0;

    return { unit, conversion_type, multiplier, precision };
}

// ─────────────────────────────────────────────────────────────
// Convert UPPER_SNAKE_CASE define to PascalCase  e.g. SPEED_CURRENT → SpeedCurrent
// ─────────────────────────────────────────────────────────────
function define_to_pascal(str) {
    if (!str) return null;
    return str
        .split('_')
        .map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
        .join('');
}

// ─────────────────────────────────────────────────────────────
// Convert PascalCase to Space Case  e.g. WrongPowerSupply → Wrong Power Supply
// ─────────────────────────────────────────────────────────────
function pascal_to_space(str) {
    if (!str) return str;
    return str
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
        .replace(/([a-z\d])([A-Z])/g, '$1 $2')
        .trim();
}

// ─────────────────────────────────────────────────────────────
// Convert Space Case to PascalCase  e.g. Carbon Monoxide Concentration → CarbonMonoxideConcentration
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
// Safe string extraction — fast-xml-parser can return objects
// for fields that have nested XML elements
// ─────────────────────────────────────────────────────────────
function to_str(value) {
    if (typeof value === 'string') return value.trim() || null;
    return null;
}

// ─────────────────────────────────────────────────────────────
// cluster_dict
// ─────────────────────────────────────────────────────────────
async function upsert_cluster(client, cluster_id, cluster) {
    const revision     = get_revision(cluster);
    const pascal_name  = space_to_pascal(to_str(cluster.name));
    await client.query(`
        INSERT INTO cluster_dict
            (protocol, cluster_id, name, define, domain, description, revision, is_deprecated, system_name)
        VALUES ($1, $2, $3, $4, $5, $6, $7, 0, $8)
        ON CONFLICT (protocol, cluster_id) DO UPDATE SET
            name          = EXCLUDED.name,
            define        = EXCLUDED.define,
            domain        = EXCLUDED.domain,
            description   = EXCLUDED.description,
            revision      = EXCLUDED.revision,
            is_deprecated = 0,
            system_name   = EXCLUDED.system_name
    `, [
        PROTOCOL,
        cluster_id,
        pascal_name,
        to_str(cluster.define),
        to_str(cluster.domain),
        to_str(cluster.description),
        revision,
        pascal_name
    ]);
    counts.clusters++;
}

// Extract revision from globalAttribute code 0xFFFD
function get_revision(cluster) {
    const globals = ensure_array(cluster.globalAttribute);
    const rev_attr = globals.find(g => to_int(g['@_code']) === 0xFFFD);
    return rev_attr ? to_int(rev_attr['@_value']) : 1;
}

// ─────────────────────────────────────────────────────────────
// attribute_dict
// Partial upsert — operational columns are never overwritten.
// After each insert, a second UPDATE applies derived values for
// unit, conversion_type, multiplier, and precision — but only
// where the column is currently NULL (COALESCE protects any
// value that was hand-curated or previously derived).
// ─────────────────────────────────────────────────────────────
async function upsert_attributes(client, cluster_id, cluster) {
    const attributes = ensure_array(cluster.attribute)
        .filter(a => a['@_side'] === 'server' || a['@_side'] === 'either');

    for (const attr of attributes) {
        const attribute_id = to_int(attr['@_code']);

        // Skip universal attributes — handled by fan-out at server init
        if (attribute_id >= UNIVERSAL_FLOOR) continue;

        const is_deprecated = attr.deprecateConform !== undefined ? 1 : 0;
        const raw_name = (typeof attr['#text'] === 'string')
            ? attr['#text'].trim()
            : (attr['@_name'] || '').trim();
        const name = raw_name || define_to_pascal(attr['@_define']) || null;

        // Derive write_privilege from nested <access> element if present
        const access_nodes = ensure_array(attr.access);
        const write_access = access_nodes.find(a => a['@_op'] === 'write');
        const write_privilege = write_access ? write_access['@_privilege'] : null;

        const type = attr['@_type'] || null;

        await client.query(`
            INSERT INTO attribute_dict
                (protocol, cluster_id, attribute_id, name, define, type, entry_type,
                 min_value, max_value, default_value, is_writable,
                 is_optional, is_nullable, is_deprecated, write_privilege, notes,
                 system_name)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
            ON CONFLICT (protocol, cluster_id, attribute_id) DO UPDATE SET
                name            = EXCLUDED.name,
                define          = EXCLUDED.define,
                type            = EXCLUDED.type,
                entry_type      = EXCLUDED.entry_type,
                min_value       = EXCLUDED.min_value,
                max_value       = EXCLUDED.max_value,
                default_value   = EXCLUDED.default_value,
                is_writable     = EXCLUDED.is_writable,
                is_optional     = EXCLUDED.is_optional,
                is_nullable     = EXCLUDED.is_nullable,
                is_deprecated   = EXCLUDED.is_deprecated,
                write_privilege = EXCLUDED.write_privilege,
                notes           = EXCLUDED.notes,
                system_name     = EXCLUDED.system_name
                -- unit, value_category, multiplier, precision,
                -- conversion_type, access are NOT updated here
        `, [
            PROTOCOL,
            cluster_id,
            attribute_id,
            name,
            attr['@_define']       || null,
            type,
            attr['@_entryType']    || null,
            to_int(attr['@_min']),
            to_int(attr['@_max']),
            to_int(attr['@_default']),
            attr['@_writable']     === 'true' ? 1 : 0,
            attr['@_optional']     === 'true' ? 1 : 0,
            attr['@_isNullable']   === 'true' ? 1 : 0,
            is_deprecated,
            write_privilege,
            null,  // notes — spec does not provide these, hand-curated only
            name   // system_name — always the PascalCase name
        ]);
        counts.attributes++;

        // ── Apply derived defaults ─────────────────────────────────────
        // COALESCE ensures hand-curated values are never overwritten.
        // A column already set to a non-NULL value by a previous import
        // or manual edit will be left unchanged.
        const derived = derive_attribute_defaults(cluster_id, type, name);

        const result = await client.query(`
            UPDATE attribute_dict
            SET
                unit            = COALESCE(unit,            $4),
                conversion_type = COALESCE(conversion_type, $5),
                multiplier      = COALESCE(multiplier,      $6),
                precision       = COALESCE(precision,       $7)
            WHERE protocol     = $1
              AND cluster_id   = $2
              AND attribute_id = $3
              AND (unit IS NULL
                OR conversion_type IS NULL
                OR multiplier IS NULL
                OR precision IS NULL)
        `, [
            PROTOCOL,
            cluster_id,
            attribute_id,
            derived.unit,
            derived.conversion_type,
            derived.multiplier,
            derived.precision
        ]);

        if (result.rowCount > 0) counts.derived++;
    }
}

// ─────────────────────────────────────────────────────────────
// cluster_type_def_dict + cluster_type_value_dict  (enums)
// ─────────────────────────────────────────────────────────────
async function upsert_enums(client, cluster_id, enums) {
    for (const en of enums) {
        const type = en['@_name'];
        if (!type) continue;

        await client.query(`
            INSERT INTO cluster_type_def_dict
                (protocol, cluster_id, type, type_kind, base_type)
            VALUES ($1,$2,$3,'enum',$4)
            ON CONFLICT (protocol, cluster_id, type) DO UPDATE SET
                type_kind = 'enum',
                base_type = EXCLUDED.base_type
        `, [PROTOCOL, cluster_id, type, en['@_type'] || null]);
        counts.types++;

        const items = ensure_array(en.item);
        for (const item of items) {
            await client.query(`
                INSERT INTO cluster_type_value_dict
                    (protocol, cluster_id, type, item_id, name, notes)
                VALUES ($1,$2,$3,$4,$5,$6)
                ON CONFLICT (protocol, cluster_id, type, item_id) DO UPDATE SET
                    name  = EXCLUDED.name,
                    notes = EXCLUDED.notes
            `, [
                PROTOCOL,
                cluster_id,
                type,
                to_int(item['@_value']),
                item['@_name'] || null,
                item['@_description'] || null
            ]);
            counts.type_items++;
        }
    }
}

// ─────────────────────────────────────────────────────────────
// cluster_type_def_dict + cluster_type_value_dict  (bitmaps)
// ─────────────────────────────────────────────────────────────
async function upsert_bitmaps(client, cluster_id, bitmaps) {
    for (const bm of bitmaps) {
        const type = bm['@_name'];
        if (!type) continue;

        await client.query(`
            INSERT INTO cluster_type_def_dict
                (protocol, cluster_id, type, type_kind, base_type)
            VALUES ($1,$2,$3,'bitmap',$4)
            ON CONFLICT (protocol, cluster_id, type) DO UPDATE SET
                type_kind = 'bitmap',
                base_type = EXCLUDED.base_type
        `, [PROTOCOL, cluster_id, type, bm['@_type'] || null]);
        counts.types++;

        const fields = ensure_array(bm.field);
        for (const field of fields) {
            const mask = to_int(field['@_mask']);
            const bit_position = mask_to_bit_position(mask);
            await client.query(`
                INSERT INTO cluster_type_value_dict
                    (protocol, cluster_id, type, item_id, name, bit_position)
                VALUES ($1,$2,$3,$4,$5,$6)
                ON CONFLICT (protocol, cluster_id, type, item_id) DO UPDATE SET
                    name         = EXCLUDED.name,
                    bit_position = EXCLUDED.bit_position
            `, [
                PROTOCOL,
                cluster_id,
                type,
                mask,
                field['@_name'] || null,
                bit_position
            ]);
            counts.type_items++;
        }
    }
}

// ─────────────────────────────────────────────────────────────
// cluster_type_def_dict + cluster_type_value_dict  (structs)
// ─────────────────────────────────────────────────────────────
async function upsert_structs(client, cluster_id, structs) {
    for (const st of structs) {
        const type = st['@_name'];
        if (!type) continue;

        await client.query(`
            INSERT INTO cluster_type_def_dict
                (protocol, cluster_id, type, type_kind, base_type)
            VALUES ($1,$2,$3,'struct',NULL)
            ON CONFLICT (protocol, cluster_id, type) DO UPDATE SET
                type_kind = 'struct'
        `, [PROTOCOL, cluster_id, type]);
        counts.types++;

        const items = ensure_array(st.item);
        for (let item_idx = 0; item_idx < items.length; item_idx++) {
            const item    = items[item_idx];
            const item_id = item['@_fieldId'] !== undefined ? to_int(item['@_fieldId']) : item_idx;
            await client.query(`
                INSERT INTO cluster_type_value_dict
                    (protocol, cluster_id, type, item_id, name,
                     item_type, is_optional, is_nullable, notes)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
                ON CONFLICT (protocol, cluster_id, type, item_id) DO UPDATE SET
                    name        = EXCLUDED.name,
                    item_type   = EXCLUDED.item_type,
                    is_optional = EXCLUDED.is_optional,
                    is_nullable = EXCLUDED.is_nullable,
                    notes       = EXCLUDED.notes
            `, [
                PROTOCOL,
                cluster_id,
                type,
                item_id,
                item['@_name']        || null,
                item['@_type']        || null,
                item['@_optional']    === 'true' ? 1 : 0,
                item['@_isNullable']  === 'true' ? 1 : 0,
                null
            ]);
            counts.type_items++;
        }
    }
}

// ─────────────────────────────────────────────────────────────
// cluster_bit_dict
// ─────────────────────────────────────────────────────────────
async function upsert_features(client, cluster_id, cluster) {
    const features = ensure_array(cluster.features?.feature);
    for (const feature of features) {
        const bit_position = to_int(feature['@_bit']);
        await client.query(`
            INSERT INTO cluster_bit_dict
                (protocol, cluster_id, bit_position, code, name, summary, is_provisional)
            VALUES ($1,$2,$3,$4,$5,$6,$7)
            ON CONFLICT (protocol, cluster_id, bit_position) DO UPDATE SET
                code           = EXCLUDED.code,
                name           = EXCLUDED.name,
                summary        = EXCLUDED.summary,
                is_provisional = EXCLUDED.is_provisional
        `, [
            PROTOCOL,
            cluster_id,
            bit_position,
            feature['@_code']    || null,
            feature['@_name']    || null,
            feature['@_summary'] || null,
            feature.provisionalConform !== undefined ? 1 : 0
        ]);
        counts.features++;
    }
}

// ─────────────────────────────────────────────────────────────
// cluster_event_dict + cluster_event_field_dict
// ─────────────────────────────────────────────────────────────
async function upsert_events(client, cluster_id, cluster) {
    const events = ensure_array(cluster.event)
        .filter(e => e['@_side'] === 'server');

    for (const ev of events) {
        const event_id = to_int(ev['@_code']);
        await client.query(`
            INSERT INTO cluster_event_dict
                (protocol, cluster_id, event_id, name, priority,
                 is_optional, is_provisional, description)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
            ON CONFLICT (protocol, cluster_id, event_id) DO UPDATE SET
                name           = EXCLUDED.name,
                priority       = EXCLUDED.priority,
                is_optional    = EXCLUDED.is_optional,
                is_provisional = EXCLUDED.is_provisional,
                description    = EXCLUDED.description
        `, [
            PROTOCOL,
            cluster_id,
            event_id,
            ev['@_name']     || null,
            ev['@_priority'] || null,
            ev['@_optional'] === 'true' ? 1 : 0,
            ev.provisionalConform !== undefined ? 1 : 0,
            ev.description?.trim() || null
        ]);
        counts.events++;

        const fields = ensure_array(ev.field);
        for (const field of fields) {
            await client.query(`
                INSERT INTO cluster_event_field_dict
                    (protocol, cluster_id, event_id, field_id, name, type,
                     min_value, max_value, is_optional, is_nullable, notes)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
                ON CONFLICT (protocol, cluster_id, event_id, field_id) DO UPDATE SET
                    name        = EXCLUDED.name,
                    type        = EXCLUDED.type,
                    min_value   = EXCLUDED.min_value,
                    max_value   = EXCLUDED.max_value,
                    is_optional = EXCLUDED.is_optional,
                    is_nullable = EXCLUDED.is_nullable,
                    notes       = EXCLUDED.notes
            `, [
                PROTOCOL,
                cluster_id,
                event_id,
                to_int(field['@_id']),
                field['@_name']       || null,
                field['@_type']       || null,
                field['@_min']        || null,
                field['@_max']        || null,
                field['@_optional']   === 'true' ? 1 : 0,
                field['@_isNullable'] === 'true' ? 1 : 0,
                null
            ]);
            counts.event_fields++;
        }
    }
}

// ─────────────────────────────────────────────────────────────
// extract_required_feature
//
// Inspects mandatoryConform and optionalConform on a command
// element and returns the single feature code if the conformance
// is a simple single-feature expression, or null otherwise.
//
// Complex expressions (andTerm, orTerm, notTerm, multiple
// children) are logged as warnings and return null.
// ─────────────────────────────────────────────────────────────
function extract_required_feature(cmd) {
    const cmd_name = cmd['@_name'] || '(unknown)';

    const conform = cmd.mandatoryConform ?? cmd.optionalConform ?? null;
    if (!conform) return null;

    // Collect all child keys (ignore XML attributes starting with @_)
    const child_keys = Object.keys(conform).filter(k => !k.startsWith('@_'));

    // Complex if it has more than one child key, or contains boolean operators
    const COMPLEX_KEYS = new Set(['andTerm', 'orTerm', 'notTerm']);
    const is_complex = child_keys.length !== 1 || COMPLEX_KEYS.has(child_keys[0]);

    if (is_complex) {
        console.warn(`    WARN: complex conformance on command "${cmd_name}" — required_feature set to NULL`);
        return null;
    }

    if (child_keys[0] !== 'feature') {
        // Some other single child (e.g. provisionalConform, otherwiseConform)
        return null;
    }

    // feature may be a single object or an array — use ensure_array for safety
    const features = ensure_array(conform.feature);
    if (features.length !== 1) {
        console.warn(`    WARN: complex conformance on command "${cmd_name}" — required_feature set to NULL`);
        return null;
    }

    return features[0]['@_name'] || null;
}

// ─────────────────────────────────────────────────────────────
// cluster_command_dict + cluster_command_arg_dict
// ─────────────────────────────────────────────────────────────
async function upsert_commands(client, cluster_id, cluster) {
    const commands = ensure_array(cluster.command);

    for (const cmd of commands) {
        const command_id       = to_int(cmd['@_code']);
        const direction        = cmd['@_source'] === 'client' ? 'client' : 'server';
        const required_feature = extract_required_feature(cmd);

        if (required_feature) {
            console.log(`    required_feature: ${cmd['@_name']} → ${required_feature}`);
            counts.required_features++;
        }

        await client.query(`
            INSERT INTO cluster_command_dict
                (protocol, cluster_id, command_id, name, direction,
                 is_optional, is_provisional, description, required_feature,
                 system_name)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
            ON CONFLICT (protocol, cluster_id, command_id) DO UPDATE SET
                name             = EXCLUDED.name,
                direction        = EXCLUDED.direction,
                is_optional      = EXCLUDED.is_optional,
                is_provisional   = EXCLUDED.is_provisional,
                description      = EXCLUDED.description,
                required_feature = EXCLUDED.required_feature,
                system_name      = EXCLUDED.system_name
        `, [
            PROTOCOL,
            cluster_id,
            command_id,
            cmd['@_name']    || null,
            direction,
            cmd['@_optional'] === 'true' ? 1 : 0,
            cmd.provisionalConform !== undefined ? 1 : 0,
            cmd.description?.trim() || null,
            required_feature,
            cmd['@_name']    || null  // system_name — always the PascalCase name
        ]);
        counts.commands++;

        const args = ensure_array(cmd.arg);
        for (let arg_idx = 0; arg_idx < args.length; arg_idx++) {
            const arg = args[arg_idx];
            const argument_id = arg['@_id'] !== undefined ? to_int(arg['@_id']) : arg_idx;
            await client.query(`
                INSERT INTO cluster_command_arg_dict
                    (protocol, cluster_id, command_id, argument_id, name, type,
                     min_value, max_value, is_optional, is_nullable, notes)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
                ON CONFLICT (protocol, cluster_id, command_id, argument_id) DO UPDATE SET
                    name        = EXCLUDED.name,
                    type        = EXCLUDED.type,
                    min_value   = EXCLUDED.min_value,
                    max_value   = EXCLUDED.max_value,
                    is_optional = EXCLUDED.is_optional,
                    is_nullable = EXCLUDED.is_nullable,
                    notes       = EXCLUDED.notes
            `, [
                PROTOCOL,
                cluster_id,
                command_id,
                argument_id,
                arg['@_name']       || null,
                arg['@_type']       || null,
                to_int(arg['@_min']),
                to_int(arg['@_max']),
                arg['@_optional']   === 'true' ? 1 : 0,
                arg['@_isNullable'] === 'true' ? 1 : 0,
                null
            ]);
            counts.command_args++;
        }
    }
}

// ─────────────────────────────────────────────────────────────
// cluster_adapter_dict
//
// Generates lookup rows for ValueResolver from the type data
// already stored in cluster_type_def_dict and cluster_type_value_dict.
//
// Rules by attribute type:
//   enum    — one row per item, inbound_value = item_id (string)
//   bitmap  — one row per bit field, inbound_value = mask (string)
//             plus one explicit zero-value row (inbound_value = '0',
//             internal_value = 'None') so that triggers and the UI
//             always have a complete discrete set
//   boolean — two rows per attribute, inbound_value = 'true'/'false'
//   struct  — no rows, set value_category = 'complex' on attribute_dict
//   array   — no rows, set value_category = 'complex' on attribute_dict
//   numeric — no rows, ValueResolver handles directly
//
// internal_value is never overwritten once set — protects existing
// trigger mappings from being changed on re-runs.
// ─────────────────────────────────────────────────────────────
async function upsert_adapter_dict(client, cluster_id, cluster_type_items, attributes) {

    // ── Helper: insert/update one adapter row ──────────────────
    async function write_adapter_row(attribute_id, inbound_value, internal_value, endpoint_type_id = 0, endpoint_type_name = 'Default') {
        await client.query(`
            INSERT INTO cluster_adapter_dict
                (protocol, cluster_id, attribute_id, inbound_value,
                 internal_value, endpoint_type_id, endpoint_type_name)
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            ON CONFLICT (protocol, cluster_id, attribute_id, inbound_value, endpoint_type_id) DO UPDATE SET
                -- Never overwrite internal_value once set — protects existing trigger mappings
                internal_value = CASE
                    WHEN cluster_adapter_dict.internal_value IS NULL
                    THEN EXCLUDED.internal_value
                    ELSE cluster_adapter_dict.internal_value
                END,
                endpoint_type_name = EXCLUDED.endpoint_type_name
        `, [PROTOCOL, cluster_id, attribute_id, inbound_value, internal_value, endpoint_type_id, endpoint_type_name]);
        counts.adapter_rows++;
    }

    // ── Helper: set value_category on attribute_dict ───────────
    async function set_value_category(attribute_id, category) {
        await client.query(`
            UPDATE attribute_dict
            SET value_category = $4
            WHERE protocol     = $1
              AND cluster_id   = $2
              AND attribute_id = $3
              AND value_category IS NULL
        `, [PROTOCOL, cluster_id, attribute_id, category]);
    }


    for (const attr of attributes) {
        const attribute_id = attr.attribute_id;
        const type    = attr.type;
        const type_kind    = attr.type_kind;   // 'enum', 'bitmap', 'struct', null

        // ── Boolean ───────────────────────────────────────────
        if (type?.toLowerCase() === 'boolean') {
            await write_adapter_row(attribute_id, 'true',  'On');
            await write_adapter_row(attribute_id, 'false', 'Off');
            await set_value_category(attribute_id, 'mapped');

            continue;
        }

        // ── Struct or Array — mark complex, no adapter rows ───
        if (type_kind === 'struct' || attr.entry_type || (!type_kind && !type)) {
            await set_value_category(attribute_id, 'complex');

            continue;
        }

        // ── Enum — one row per item ───────────────────────────
        if (type_kind === 'enum') {
            const items = cluster_type_items.filter(i => i.type === type);
            for (const item of items) {
                await write_adapter_row(
                    attribute_id,
                    String(item.item_id),
                    pascal_to_space(item.name)
                );
            }
            await set_value_category(attribute_id, 'mapped');

            continue;
        }

        // ── Bitmap — one row per bit field plus explicit zero row ──
        if (type_kind === 'bitmap') {
            const fields = cluster_type_items.filter(i => i.type === type);
            for (const field of fields) {
                await write_adapter_row(
                    attribute_id,
                    String(field.item_id),
                    pascal_to_space(field.name)
                );
            }
            // Explicit zero-value row — represents all bits clear.
            // Gives triggers and the UI a complete discrete set with no
            // invisible states. internal_value seeded as 'None' — hand-curate
            // per attribute for context-specific labels (e.g. 'Unoccupied').
            await write_adapter_row(attribute_id, '0', 'None');
            await set_value_category(attribute_id, 'mapped');

            continue;
        }

        // ── String ────────────────────────────────────────────
        const STRING_TYPES = new Set([
            'char_string', 'long_char_string',
            'octet_string', 'long_octet_string'
        ]);
        if (type && STRING_TYPES.has(type.toLowerCase())) {
            await set_value_category(attribute_id, 'string');

            continue;
        }

        // ── Numeric and all other primitives — no rows needed ─
        await set_value_category(attribute_id, 'numeric');
    }

    // After all generic rows are written, seed per-endpoint-type overrides
    await upsert_endpoint_type_overrides(client, cluster_id);
}

// ─────────────────────────────────────────────────────────────
// upsert_endpoint_type_overrides
//
// Seeds per-endpoint-type rows in cluster_adapter_dict, but ONLY
// for endpoint types that have an explicit entry in
// value_overrides.json for this cluster. The JSON is the
// sole authority.
//
// Key format: "{endpoint_type_id}.{cluster_id}.{attribute_id}"
// Value: flat { "inbound_value": "internal_value" } map.
//
// Only the rows for the specific attribute_id in each key are
// written — other attributes in the same cluster are unaffected.
// Orphaned JSON keys are logged as warnings.
// ─────────────────────────────────────────────────────────────
async function upsert_endpoint_type_overrides(client, cluster_id) {

    // Collect every JSON key that targets this cluster.
    // Keys beginning with "_" are comments/metadata — skip them.
    const json_keys_for_cluster = Object.keys(VALUE_OVERRIDES)
        .filter(key => !key.startsWith('_') && key.split('.')[1] === String(cluster_id));

    if (json_keys_for_cluster.length === 0) return;

    // Fetch endpoint types actually associated with this cluster so we can
    // validate JSON keys and resolve endpoint_type_name for written rows.
    const { rows: endpoint_types } = await client.query(`
        SELECT etc.endpoint_type_id, etd.name AS endpoint_type_name
        FROM endpoint_type_cluster_dict etc
        LEFT JOIN endpoint_type_dict etd
            ON  etd.protocol         = etc.protocol
            AND etd.endpoint_type_id = etc.endpoint_type_id
        WHERE etc.protocol   = $1
          AND etc.cluster_id = $2
    `, [PROTOCOL, cluster_id]);

    const endpoint_type_map = new Map(
        endpoint_types.map(et => [et.endpoint_type_id, et.endpoint_type_name])
    );

    let rows_written = 0;

    for (const key of json_keys_for_cluster) {
        const [etid_str, , attr_str] = key.split('.');
        const endpoint_type_id = parseInt(etid_str, 10);
        const attribute_id     = parseInt(attr_str, 10);
        const json_entry       = VALUE_OVERRIDES[key];

        // Warn if the JSON references an endpoint type not associated with
        // this cluster — likely a typo in value_overrides.json.
        if (!endpoint_type_map.has(endpoint_type_id)) {
            console.warn(`    WARN: value_overrides key "${key}" — endpoint_type_id=${endpoint_type_id} is not associated with cluster_id=${cluster_id} in endpoint_type_cluster_dict`);
            continue;
        }

        const endpoint_type_name = endpoint_type_map.get(endpoint_type_id) ?? null;

        // Fetch only the generic rows for this specific attribute_id.
        const { rows: generic_rows } = await client.query(`
            SELECT inbound_value, internal_value
            FROM cluster_adapter_dict
            WHERE protocol         = $1
              AND cluster_id       = $2
              AND attribute_id     = $3
              AND endpoint_type_id = 0
        `, [PROTOCOL, cluster_id, attribute_id]);

        if (generic_rows.length === 0) {
            console.warn(`    WARN: value_overrides key "${key}" — no generic rows found for attribute_id=${attribute_id}`);
            continue;
        }

        for (const row of generic_rows) {
            const override_value = json_entry[row.inbound_value] !== undefined
                ? json_entry[row.inbound_value]
                : row.internal_value;

            if (json_entry[row.inbound_value] !== undefined) {
                console.log(`    value override: endpoint_type_id=${endpoint_type_id} cluster_id=${cluster_id} attribute_id=${attribute_id} inbound_value=${row.inbound_value} → "${override_value}"`);
                counts.value_overrides++;
            }

            await client.query(`
                INSERT INTO cluster_adapter_dict
                    (protocol, cluster_id, attribute_id, inbound_value,
                     internal_value, endpoint_type_id, endpoint_type_name)
                VALUES ($1, $2, $3, $4, $5, $6, $7)
                ON CONFLICT (protocol, cluster_id, attribute_id, inbound_value, endpoint_type_id) DO UPDATE SET
                    internal_value     = EXCLUDED.internal_value,
                    endpoint_type_name = EXCLUDED.endpoint_type_name
            `, [PROTOCOL, cluster_id, attribute_id, row.inbound_value,
                override_value, endpoint_type_id, endpoint_type_name]);

            rows_written++;
            counts.endpoint_type_rows++;
        }

        console.log(`    endpoint_type_id=${endpoint_type_id} (${endpoint_type_name}) attribute_id=${attribute_id}: wrote ${generic_rows.length} rows`);
    }

    console.log(`    Total endpoint_type override rows written for cluster ${cluster_id}: ${rows_written}`);
}

// ─────────────────────────────────────────────────────────────
// Load type items and attributes for a cluster from the DB so
// upsert_adapter_dict can resolve type → items without a
// per-row query. Also resolves type_kind for each attribute.
// ─────────────────────────────────────────────────────────────
async function load_cluster_type_data(client, cluster_id) {
    // All type items for this cluster
    const items_result = await client.query(`
        SELECT type, item_id, name, bit_position
        FROM cluster_type_value_dict
        WHERE protocol   = $1
          AND cluster_id = $2
    `, [PROTOCOL, cluster_id]);

    // All attributes with their resolved type_kind (joined from cluster_type_def_dict)
    const attrs_result = await client.query(`
        SELECT
            ad.attribute_id,
            ad.type,
            ad.entry_type,
            ctd.type_kind
        FROM attribute_dict ad
        LEFT JOIN cluster_type_def_dict ctd
            ON  ctd.protocol   = ad.protocol
            AND ctd.cluster_id = ad.cluster_id
            AND ctd.type  = ad.type
        WHERE ad.protocol    = $1
          AND ad.cluster_id  = $2
          AND ad.attribute_id < $3
    `, [PROTOCOL, cluster_id, UNIVERSAL_FLOOR]);

    return {
        type_items: items_result.rows,
        attributes: attrs_result.rows
    };
}

// ─────────────────────────────────────────────────────────────
// resolve_arg_base_types
//
// After all type and command data for a cluster is imported,
// finds command args that still carry a generic base type
// (enum8, enum16, bitmap8, etc.) and resolves them to a named
// type by searching cluster_type_def_dict for types whose name
// contains the arg's name.
//
// Single match  → update the arg's type directly to that named type.
// Multiple matches → create a combined "{ArgName}Enum/Bitmap" type
//   with deduplicated values (first type alphabetically wins on
//   item_id conflicts), then update the arg's type to the new name.
//
// Runs per-cluster, inside the same transaction as the rest of
// the cluster import.
// ─────────────────────────────────────────────────────────────
async function resolve_arg_base_types(client, cluster_id) {
    const BASE_ENUM_TYPES   = new Set(['enum8', 'enum16', 'enum32']);
    const BASE_BITMAP_TYPES = new Set(['bitmap8', 'bitmap16', 'bitmap32']);
    const ALL_BASE_TYPES    = [...BASE_ENUM_TYPES, ...BASE_BITMAP_TYPES];

    // Find all command args for this cluster with a generic base type
    const { rows: args } = await client.query(`
        SELECT command_id, argument_id, name, type
        FROM cluster_command_arg_dict
        WHERE protocol   = $1
          AND cluster_id = $2
          AND LOWER(type) = ANY($3)
    `, [PROTOCOL, cluster_id, ALL_BASE_TYPES]);

    for (const arg of args) {
        const type_lc = arg.type.toLowerCase();
        const kind    = BASE_ENUM_TYPES.has(type_lc) ? 'enum' : 'bitmap';

        // Find named types in this cluster whose name contains the arg name
        const { rows: matches } = await client.query(`
            SELECT type FROM cluster_type_def_dict
            WHERE protocol   = $1
              AND cluster_id = $2
              AND type_kind  = $3
              AND LOWER(type) LIKE LOWER($4)
            ORDER BY type
        `, [PROTOCOL, cluster_id, kind, `%${arg.name}%`]);

        if (matches.length === 0) continue;

        let resolved_type;

        if (matches.length === 1) {
            resolved_type = matches[0].type;
        } else {
            // Multiple matches — build a combined named type
            resolved_type = 'X_' + arg.name + (kind === 'enum' ? 'Enum' : 'Bitmap');

            await client.query(`
                INSERT INTO cluster_type_def_dict
                    (protocol, cluster_id, type, type_kind, base_type)
                VALUES ($1, $2, $3, $4, $5)
                ON CONFLICT (protocol, cluster_id, type) DO UPDATE SET
                    type_kind = EXCLUDED.type_kind,
                    base_type = EXCLUDED.base_type
            `, [PROTOCOL, cluster_id, resolved_type, kind, arg.type]);
            counts.types++;

            // Collect values from all matched types, deduplicated by item_id.
            // DISTINCT ON with ORDER BY type gives deterministic results —
            // the type that sorts first alphabetically wins on item_id conflicts.
            const placeholders = matches.map((_, i) => `$${i + 3}`).join(', ');
            const { rows: value_rows } = await client.query(`
                SELECT DISTINCT ON (item_id) item_id, name, bit_position
                FROM cluster_type_value_dict
                WHERE protocol   = $1
                  AND cluster_id = $2
                  AND type IN (${placeholders})
                ORDER BY item_id, type
            `, [PROTOCOL, cluster_id, ...matches.map(m => m.type)]);

            for (const row of value_rows) {
                await client.query(`
                    INSERT INTO cluster_type_value_dict
                        (protocol, cluster_id, type, item_id, name, bit_position)
                    VALUES ($1, $2, $3, $4, $5, $6)
                    ON CONFLICT (protocol, cluster_id, type, item_id) DO UPDATE SET
                        name         = EXCLUDED.name,
                        bit_position = EXCLUDED.bit_position
                `, [PROTOCOL, cluster_id, resolved_type,
                    row.item_id, row.name, row.bit_position ?? null]);
                counts.type_items++;
            }
        }

        await client.query(`
            UPDATE cluster_command_arg_dict
            SET    type = $5
            WHERE  protocol    = $1
              AND  cluster_id  = $2
              AND  command_id  = $3
              AND  argument_id = $4
        `, [PROTOCOL, cluster_id, arg.command_id, arg.argument_id, resolved_type]);

        console.log(`    Resolved arg: ${arg.name} (${arg.type}) → ${resolved_type}`);
        counts.resolved_args++;
    }
}

// ─────────────────────────────────────────────────────────────
// Process one XML file
// ─────────────────────────────────────────────────────────────
async function process_file(client, file_path) {
    const xml_content = fs.readFileSync(file_path, 'utf8');
    const parsed      = parse_cluster_file(xml_content);
    if (!parsed) {
        console.warn(`  SKIP: could not parse ${path.basename(file_path)}`);
        counts.skipped.push(file_path);
        return;
    }

    for (const cluster of parsed.clusters) {
        const cluster_id = to_int(cluster.code);
        if (!cluster_id) {
            console.warn(`  SKIP: no cluster code in ${path.basename(file_path)}`);
            counts.skipped.push(`unknown cluster in ${path.basename(file_path)}`);
            continue;
        }
        if (cluster_id > INT_MAX) {
            console.warn(`  SKIP: cluster_id ${cluster_id} (0x${cluster_id.toString(16).toUpperCase()}) out of integer range`);
            counts.skipped.push(`cluster ${cluster_id} in ${path.basename(file_path)}`);
            continue;
        }

        console.log(`  Processing cluster ${cluster_id} — ${cluster.name}`);

        await upsert_cluster(client, cluster_id, cluster);
        await upsert_attributes(client, cluster_id, cluster);
        await upsert_features(client, cluster_id, cluster);
        await upsert_events(client, cluster_id, cluster);
        await upsert_commands(client, cluster_id, cluster);

        // Filter type definitions belonging to this cluster
        const cluster_enums   = parsed.enums.filter(e =>
            ensure_array(e.cluster).some(c => to_int(c['@_code']) === cluster_id));
        const cluster_bitmaps = parsed.bitmaps.filter(b =>
            ensure_array(b.cluster).some(c => to_int(c['@_code']) === cluster_id));
        const cluster_structs = parsed.structs.filter(s =>
            ensure_array(s.cluster).some(c => to_int(c['@_code']) === cluster_id));

        await upsert_enums(client, cluster_id, cluster_enums);
        await upsert_bitmaps(client, cluster_id, cluster_bitmaps);
        await upsert_structs(client, cluster_id, cluster_structs);

        // Resolve generic base types (enum8, bitmap8, etc.) in command args
        // to named types — must run after all type tables are populated
        await resolve_arg_base_types(client, cluster_id);

        // adapter_dict must run after all type tables are populated
        // so it can join against cluster_type_def_dict and cluster_type_value_dict
        const { type_items, attributes } = await load_cluster_type_data(client, cluster_id);
        await upsert_adapter_dict(client, cluster_id, type_items, attributes);
    }
}

// ─────────────────────────────────────────────────────────────
// Universal attribute sentinel (cluster_id = 0)
//
// The five Matter global attributes are present on every cluster
// server but are stored ONCE in attribute_dict under the sentinel
// cluster_id=0. At server startup, Dictionaries.loadDictionary()
// fans these rows out into every real cluster in memory so that
// ValueResolver can resolve them without per-cluster DB rows.
//
// The import skips attribute_id >= UNIVERSAL_FLOOR when processing
// individual clusters, so this function is the only place these
// rows are written.
// ─────────────────────────────────────────────────────────────
async function upsert_universal_sentinel(client) {
    const UNIVERSAL_ATTRS = [
        { attribute_id: 65528, name: 'GeneratedCommandList', type: 'array',    entry_type: 'command_id' },
        { attribute_id: 65529, name: 'AcceptedCommandList',  type: 'array',    entry_type: 'command_id' },
        { attribute_id: 65531, name: 'AttributeList',        type: 'array',    entry_type: 'attrib_id'  },
        { attribute_id: 65532, name: 'FeatureMap',           type: 'bitmap32', entry_type: null         },
        { attribute_id: 65533, name: 'ClusterRevision',      type: 'int16u',   entry_type: null         },
    ];

    for (const attr of UNIVERSAL_ATTRS) {
        await client.query(`
            INSERT INTO attribute_dict
                (protocol, cluster_id, attribute_id, name, type, entry_type,
                 is_writable, is_optional, is_nullable, is_deprecated,
                 value_category)
            VALUES ($1, 0, $2, $3, $4, $5, 0, 0, 0, 0, 'ignore')
            ON CONFLICT (protocol, cluster_id, attribute_id) DO UPDATE SET
                name           = EXCLUDED.name,
                type           = EXCLUDED.type,
                entry_type     = EXCLUDED.entry_type,
                value_category = EXCLUDED.value_category
        `, [PROTOCOL, attr.attribute_id, attr.name, attr.type, attr.entry_type]);
    }

    console.log(`  Upserted ${UNIVERSAL_ATTRS.length} universal attribute sentinel rows (cluster_id=0)`);
}

// ─────────────────────────────────────────────────────────────
// Main
// ─────────────────────────────────────────────────────────────
async function main() {
    const EXTRA_CLUSTER_FILES = [
        'chip-ota.xml',
        'refrigerator-alarm.xml',
        'scene.xml',
        'window-covering.xml'
    ];    

    const files = fs.readdirSync(XML_DIR)
        .filter(f => f.endsWith('-cluster.xml') || EXTRA_CLUSTER_FILES.includes(f))
        .map(f => path.join(XML_DIR, f))
        .sort();

    console.log(`Found ${files.length} cluster XML files`);

    const client = await db.connect();
    try {
        for (const file of files) {
            console.log(`\nFile: ${path.basename(file)}`);
            await client.query('BEGIN');
            try {
                await process_file(client, file);
                await client.query('COMMIT');
            } catch (err) {
                await client.query('ROLLBACK');
                console.error(`  ERROR in ${path.basename(file)}: ${err.message}`);
                counts.skipped.push(file);
            }
        }
        console.log('\nWriting universal attribute sentinel...');
        await client.query('BEGIN');
        try {
            await upsert_universal_sentinel(client);
            await client.query('COMMIT');
        } catch (err) {
            await client.query('ROLLBACK');
            console.error(`  ERROR writing universal sentinel: ${err.message}`);
        }
    } finally {
        client.release();
        await db.end();
    }

    console.log('\n─── Import Summary ───────────────────────────────');
    console.log(`  Clusters:      ${counts.clusters}`);
    console.log(`  Attributes:    ${counts.attributes}`);
    console.log(`  Derived:       ${counts.derived}`);
    console.log(`  Types:         ${counts.types}`);
    console.log(`  Type items:    ${counts.type_items}`);
    console.log(`  Features:      ${counts.features}`);
    console.log(`  Events:        ${counts.events}`);
    console.log(`  Event fields:  ${counts.event_fields}`);
    console.log(`  Commands:      ${counts.commands}`);
    console.log(`  Command args:  ${counts.command_args}`);
    console.log(`  Required features: ${counts.required_features}`);
    console.log(`  Resolved args: ${counts.resolved_args}`);
    console.log(`  Adapter rows:        ${counts.adapter_rows}`);
    console.log(`  Endpoint type rows:  ${counts.endpoint_type_rows}`);
    console.log(`  Value overrides: ${counts.value_overrides}`);
    if (counts.skipped.length > 0) {
        console.log(`  Skipped files: ${counts.skipped.length}`);
        counts.skipped.forEach(f => console.log(`    - ${path.basename(f)}`));
    }
    console.log('──────────────────────────────────────────────────');
}

main().catch(err => {
    console.error('Fatal error:', err);
    process.exit(1);
});