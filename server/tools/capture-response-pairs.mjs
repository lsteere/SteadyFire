// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere
//
// Emit the migration that tells the catalog what each command's REPLY is.
//
// The CHIP XML states it — `<command … response="GetWeekDayScheduleResponse">`
// — and nothing has ever read it. Without it a caller that needs an answer has
// to guess which row describes the answer's shape, and the obvious guess
// (same command id) is wrong on every cluster that shares one id space between
// requests and replies.
//
// Usage:  node server/tools/capture-response-pairs.mjs [--write]

import fs   from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parse_cluster_file, to_int } from '../../import/lib/xml_parser.js';
import { build_command_rows } from '../../import/lib/commands.js';

const PROTOCOL = 'Matter';
const XML_DIR  = '/home/lsteere/auto/connectedhomeip/src/app/zap-templates/zcl/data-model/chip';
const INT_MAX  = 2147483647;

const db = new DatabaseSync('server/data/auto.db', { readOnly: true });
const have = new Set(db.prepare(
    `SELECT cluster_id, command_id, direction FROM cluster_command_dict WHERE protocol = ?`
).all(PROTOCOL).map(r => `${r.cluster_id}.${r.command_id}.${r.direction}`));

const pairs = [];
const unpaired = [];
for (const file of fs.readdirSync(XML_DIR).filter(f => f.endsWith('.xml'))) {
    const parsed = parse_cluster_file(fs.readFileSync(path.join(XML_DIR, file), 'utf8'));
    if (!parsed) continue;
    for (const cluster of parsed.clusters) {
        const cluster_id = to_int(cluster.code);
        if (cluster_id === null || cluster_id > INT_MAX) continue;
        for (const c of build_command_rows(cluster_id, cluster, () => {}).commands) {
            if (!c.response_name) continue;
            if (!have.has(`${c.cluster_id}.${c.command_id}.${c.direction}`)) continue;
            if (c.response_command_id === null ||
                !have.has(`${c.cluster_id}.${c.response_command_id}.server`)) {
                unpaired.push(c);
                continue;
            }
            pairs.push(c);
        }
    }
}

const cname = (id) => db.prepare(
    `SELECT name FROM cluster_dict WHERE protocol = ? AND cluster_id = ?`
).get(PROTOCOL, id)?.name ?? `cluster ${id}`;

console.log(`Commands declaring a reply, both halves present in the catalog: ${pairs.length}`);
for (const c of pairs.filter(c => [257, 513, 4, 98].includes(c.cluster_id))) {
    console.log(`  ${cname(c.cluster_id)} ${c.name} (${c.command_id}) → ${c.response_name} (${c.response_command_id})`);
}
if (unpaired.length) {
    console.log(`\n${unpaired.length} declare a reply the catalog does not hold — left NULL:`);
    for (const c of unpaired) console.log(`  ${cname(c.cluster_id)} ${c.name} → ${c.response_name}`);
}

if (!process.argv.includes('--write')) {
    console.log('\n(dry run — pass --write to emit the migration)');
    process.exit(0);
}

const out = [`-- ============================================================================
-- 2067 — a command can say what its answer looks like     (schema v2.67)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- \`cluster_command_dict.response_command_id\` — which command carries this
-- one's reply, or NULL for the fire-and-forget majority.
--
-- Every command we send today is fire-and-forget plus an attribute echo, so
-- nothing needed this. The lock broke that: GetUser, GetCredentialStatus and
-- the three schedule reads exist ONLY for their answers, and an answer has a
-- shape that has to be looked up before its fields can be named or its enums
-- resolved.
--
-- ★ THE PAIRING IS DECLARED, NOT INFERRED. It cannot be derived from the ids:
-- DoorLock numbers requests and replies in separate spaces, so
-- GetWeekDaySchedule and its reply are BOTH command 12 — while
-- OperationalCredentials shares one space and pairs CSRRequest (4) with
-- CSRResponse (5). Same question, opposite answers. The CHIP XML states the
-- pairing on every such command and nothing had ever read it; these values come
-- from there, via server/tools/capture-response-pairs.mjs.
--
-- ⚠ A reply is addressed by (cluster_id, response_command_id, 'server'), which
-- only became a unique row in migration 2065.

ALTER TABLE cluster_command_dict ADD COLUMN response_command_id integer;
`];

for (const c of pairs) {
    out.push(`UPDATE cluster_command_dict SET response_command_id = ${c.response_command_id}
 WHERE protocol = '${PROTOCOL}' AND cluster_id = ${c.cluster_id} AND command_id = ${c.command_id} AND direction = '${c.direction}';   -- ${c.name} → ${c.response_name}`);
}

const file = 'server/data/migrations/2067_a-command-can-say-what-its-answer-looks-like.sql';
fs.writeFileSync(file, out.join('\n') + '\n');
console.log(`\nWrote ${file}`);
