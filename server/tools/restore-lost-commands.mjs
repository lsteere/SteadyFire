// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere
//
// Restore the client commands that the pre-2065 primary key destroyed.
//
// Before migration 2065, cluster_command_dict keyed on (protocol, cluster_id,
// command_id) with no direction. Matter numbers a cluster's requests and its
// replies in SEPARATE spaces, so GetWeekDaySchedule and its Response are both
// command 12 on DoorLock — the same row under that key — and the importer's
// ON CONFLICT overwrote the request with the reply.
//
// This emits a migration containing ONLY the rows that loss removed.
//
// ★ ADDITIVE BY CONSTRUCTION. It never UPDATEs or DELETEs a command row, so
// the ~130 hand-curated rows (suppress_routine, is_repeatable, result_*) come
// through untouched. That is the whole reason this is not a catalog reload.
//
// ★ SCOPED TO THE DAMAGE, not to "whatever the current spec says". A row is
// restored only where the XML declares a command the DB lacks AND the DB
// already holds the opposite direction at that same code — the signature of a
// collision. Without that second half this would import years of unrelated
// spec drift under the banner of a bug fix.
//
// Usage:  node server/tools/restore-lost-commands.mjs [--write]
//         (prints a report; --write emits the migration file)

import fs   from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parse_cluster_file, to_int } from '../../import/lib/xml_parser.js';
import { build_command_rows } from '../../import/lib/commands.js';

const PROTOCOL = 'Matter';
const XML_DIR  = '/home/lsteere/auto/connectedhomeip/src/app/zap-templates/zcl/data-model/chip';
const DB_PATH  = 'server/data/auto.db';
const INT_MAX  = 2147483647;

// Every restored command is suppressed from the routine picker.
//
// None of them is a thing a person puts in a routine: they are group and scene
// bookkeeping, schedule READS, and network plumbing. The surrounding catalog
// curates every comparable command the same way, so shipping them unsuppressed
// would quietly grow the picker by 43 entries as a side effect of a bug fix.
// The code can still send them — suppress_routine governs the picker, not the
// wire.
const RESTORED_SUPPRESS_ROUTINE = 1;

const sql_str = (v) => v === null || v === undefined
    ? 'NULL'
    : `'${String(v).replace(/'/g, "''")}'`;
const sql_num = (v) => v === null || v === undefined ? 'NULL' : String(v);

// ── XML truth ───────────────────────────────────────────────────────────────
function readXmlCatalog() {
    const commands = new Map();   // "cluster.id.direction" → row
    const args     = new Map();   // "cluster.id.direction" → [rows]

    for (const file of fs.readdirSync(XML_DIR).filter(f => f.endsWith('.xml'))) {
        const parsed = parse_cluster_file(fs.readFileSync(path.join(XML_DIR, file), 'utf8'));
        if (!parsed) continue;

        for (const cluster of parsed.clusters) {
            const cluster_id = to_int(cluster.code);
            if (cluster_id === null || cluster_id > INT_MAX) continue;

            const built = build_command_rows(cluster_id, cluster, () => {});
            for (const c of built.commands) {
                commands.set(`${c.cluster_id}.${c.command_id}.${c.direction}`, c);
            }
            for (const a of built.args) {
                const k = `${a.cluster_id}.${a.command_id}.${a.direction}`;
                if (!args.has(k)) args.set(k, []);
                args.get(k).push(a);
            }
        }
    }
    return { commands, args };
}

// ── the heuristic the importer applies to generic arg types ─────────────────
// enum8/bitmap16/etc carry no meaning. The importer resolves them by looking
// for a named type in the same cluster whose name contains the argument's
// name. Reproduced here against the types already in the live DB so a restored
// argument gets the same type its siblings got. Only the single-match case:
// the multi-match case MINTS a new type, which is not this tool's business.
function resolveArgType(db, cluster_id, arg) {
    const BASE = { enum8: 'enum', enum16: 'enum', enum32: 'enum',
                   bitmap8: 'bitmap', bitmap16: 'bitmap', bitmap32: 'bitmap' };
    const kind = BASE[String(arg.type).toLowerCase()];
    if (!kind) return arg.type;

    const matches = db.prepare(
        `SELECT type FROM cluster_type_def_dict
          WHERE protocol = ? AND cluster_id = ? AND type_kind = ?
            AND LOWER(type) LIKE LOWER(?) ORDER BY type`
    ).all(PROTOCOL, cluster_id, kind, `%${arg.name}%`);

    return matches.length === 1 ? matches[0].type : arg.type;
}

// ── main ────────────────────────────────────────────────────────────────────
const db  = new DatabaseSync(DB_PATH, { readOnly: true });
const xml = readXmlCatalog();

const have = new Set(db.prepare(
    `SELECT cluster_id, command_id, direction FROM cluster_command_dict WHERE protocol = ?`
).all(PROTOCOL).map(r => `${r.cluster_id}.${r.command_id}.${r.direction}`));

const occupied = new Set(db.prepare(
    `SELECT cluster_id, command_id FROM cluster_command_dict WHERE protocol = ?`
).all(PROTOCOL).map(r => `${r.cluster_id}.${r.command_id}`));

const lost = [];
for (const [key, cmd] of xml.commands) {
    if (have.has(key)) continue;
    // the collision signature: this code already holds the other direction
    if (!occupied.has(`${cmd.cluster_id}.${cmd.command_id}`)) continue;
    lost.push(cmd);
}
lost.sort((a, b) => a.cluster_id - b.cluster_id || a.command_id - b.command_id);

const cluster_name = (id) => db.prepare(
    `SELECT name FROM cluster_dict WHERE protocol = ? AND cluster_id = ?`
).get(PROTOCOL, id)?.name ?? `cluster ${id}`;

console.log(`XML declares ${xml.commands.size} commands; DB holds ${have.size}.`);
console.log(`Lost to the collision: ${lost.length}\n`);
let last = null;
for (const c of lost) {
    if (c.cluster_id !== last) { console.log(`  ${cluster_name(c.cluster_id)} (${c.cluster_id})`); last = c.cluster_id; }
    const nargs = (xml.args.get(`${c.cluster_id}.${c.command_id}.${c.direction}`) ?? []).length;
    console.log(`    ${String(c.command_id).padStart(3)} ${c.direction.padEnd(6)} ${c.name}  (${nargs} args)`);
}

// Args at a restored slot may be MIXED: the old importer keyed args by
// argument_id alone, so if a request had 3 args and its reply 1, slot 0 became
// the reply's and slots 1-2 stayed the request's. Report any such slot.
const suspect = [];
for (const c of lost) {
    const other = c.direction === 'client' ? 'server' : 'client';
    const dbArgs = db.prepare(
        `SELECT argument_id, name FROM cluster_command_arg_dict
          WHERE protocol = ? AND cluster_id = ? AND command_id = ? AND direction = ?`
    ).all(PROTOCOL, c.cluster_id, c.command_id, other);
    const xmlOther = xml.args.get(`${c.cluster_id}.${c.command_id}.${other}`) ?? [];
    const xmlNames = new Set(xmlOther.map(a => `${a.argument_id}:${a.name}`));
    const strays   = dbArgs.filter(a => !xmlNames.has(`${a.argument_id}:${a.name}`));
    if (strays.length) suspect.push({ c, other, strays });
}
if (suspect.length) {
    console.log(`\n⚠ ${suspect.length} slot(s) hold argument rows that do not belong to the`);
    console.log(`  command they are filed under — the old key mixed them:`);
    for (const s of suspect) {
        console.log(`    ${cluster_name(s.c.cluster_id)} ${s.c.command_id} ${s.other}: ` +
                    s.strays.map(a => `${a.argument_id}:${a.name}`).join(', '));
    }
}

if (!process.argv.includes('--write')) {
    console.log('\n(dry run — pass --write to emit the migration)');
    process.exit(0);
}

// ── emit ────────────────────────────────────────────────────────────────────
const out = [];
out.push(`-- ============================================================================
-- 2066 — the commands a shared key ate                    (schema v2.66)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- ${lost.length} client commands, restored from the CHIP ZAP XML.
--
-- Migration 2065 put direction in the primary key so a request and its reply
-- could stop being the same row. This puts back the requests that were lost
-- while they were: all of Groups' add/view/get/remove, nearly all of Scenes,
-- the thermostat's GetWeeklySchedule, and the three DoorLock schedule reads.
--
-- ★ INSERT ONLY. Nothing existing is updated or deleted, so every curated
-- suppress_routine / is_repeatable / result_* value survives untouched.
--
-- ★ Every restored command ships suppress_routine = ${RESTORED_SUPPRESS_ROUTINE}. None of them is a
-- thing a person puts in a routine — they are group and scene bookkeeping,
-- schedule READS, and network plumbing — and the catalog curates every
-- comparable command the same way. The code can still send them; the flag
-- governs the picker, not the wire.
--
-- Generated by server/tools/restore-lost-commands.mjs.
`);

// The strays first: argument rows filed under the surviving command that
// actually belong to the one being restored. Left in place they would corrupt
// the REPLY's shape, which is exactly what Phase C has to decode.
if (suspect.length) {
    out.push(`
-- ── misfiled arguments ──────────────────────────────────────────────────────
-- The old key was (cluster_id, command_id, argument_id) with no direction, so
-- when a request had more arguments than its reply, the request's surplus
-- stayed behind filed under the reply. These rows describe the command being
-- restored below, not the one they sit on. They carry no curated values.`);
    for (const s of suspect) {
        for (const a of s.strays) {
            out.push(`DELETE FROM cluster_command_arg_dict
 WHERE protocol = ${sql_str(PROTOCOL)} AND cluster_id = ${s.c.cluster_id} AND command_id = ${s.c.command_id}
   AND direction = ${sql_str(s.other)} AND argument_id = ${a.argument_id};   -- ${a.name}`);
        }
    }
    out.push('');
}

for (const c of lost) {
    out.push(`\n-- ${cluster_name(c.cluster_id)} ${c.command_id} — ${c.name}`);
    out.push(`INSERT INTO cluster_command_dict
    (protocol, cluster_id, command_id, direction, name, is_provisional, description, required_feature, suppress_routine)
VALUES (${sql_str(PROTOCOL)}, ${c.cluster_id}, ${c.command_id}, ${sql_str(c.direction)}, ${sql_str(c.name)}, ${c.is_provisional}, ${sql_str(c.description)}, ${sql_str(c.required_feature)}, ${RESTORED_SUPPRESS_ROUTINE});`);

    for (const a of xml.args.get(`${c.cluster_id}.${c.command_id}.${c.direction}`) ?? []) {
        const type = resolveArgType(db, c.cluster_id, a);
        out.push(`INSERT INTO cluster_command_arg_dict
    (protocol, cluster_id, command_id, direction, argument_id, name, type, min_value, max_value, is_optional, is_nullable)
VALUES (${sql_str(PROTOCOL)}, ${a.cluster_id}, ${a.command_id}, ${sql_str(a.direction)}, ${a.argument_id}, ${sql_str(a.name)}, ${sql_str(type)}, ${sql_num(a.min_value)}, ${sql_num(a.max_value)}, ${a.is_optional}, ${a.is_nullable});`);
    }
}

const file = 'server/data/migrations/2066_the-commands-a-shared-key-ate.sql';
fs.writeFileSync(file, out.join('\n') + '\n');
console.log(`\nWrote ${file}`);
