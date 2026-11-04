// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// YoLink definitions lint  (OFFLINE DEV TOOL — not runtime)
// ============================================================================
// Checks every `source_field` in ../types/*.json against ./catalog.json,
// the faithful capture of YoLink's published API. A typo'd or renamed field
// silently yields null forever at runtime — the value is simply never found —
// so this catches it at dev time, when you're editing the definitions.
//
// This is the ONE check the server can't make for itself: catalog.json is
// dev-only (this whole directory is export-ignore'd), so it isn't present in a
// release. Everything else — endpoint_type_id / cluster_id / attribute_id and
// the transform + param_builder names — is validated at load by
// YoLinkAdapter._loadCatalog against the in-memory dictionaries and registries. Don't
// duplicate those checks here.
//
// Usage:  node server/data/yolink/dev/lint_definitions.mjs
// Exit:   0 clean, 1 if anything is unresolved.
// ============================================================================

import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE     = dirname(fileURLToPath(import.meta.url));
const TYPES    = join(HERE, '..', 'types');
const Catalog_ = JSON.parse(readFileSync(join(HERE, 'catalog.json'), 'utf8'));

// Filename (minus .json) is the type key, exactly as YoLinkAdapter._loadCatalog reads it.
const Defs_ = readdirSync(TYPES)
    .filter(name => name.endsWith('.json'))
    .sort()
    .map(name => [name.slice(0, -'.json'.length), JSON.parse(readFileSync(join(TYPES, name), 'utf8'))]);

// `Type.field` pairs the catalog does not tabulate but the device really sends.
// The same case the `state` exemption below documents, and it needs the same
// escape hatch: catalog.json is a faithful capture of what YoLink PUBLISHED, so
// a field their docs omit cannot be added to it without making it a lie.
//
//   Manipulator.battery — the valve's attribute table lists no battery at all,
//   while Siren's — the other type whose `state` is a bare string, so whose blob
//   has the same shape — tabulates a root `battery`. Note the spelling is moot
//   at runtime: _resolveField strips a leading `state.` and reads the leaf from
//   _stateObj, so 'state.battery' and 'battery' are the same lookup.
//
// ⚠ Only add a pair here once the device has been OBSERVED reporting it. An
// undocumented field that is also never sent is exactly the silent null this
// tool exists to catch, and an exemption would hide it forever.
//
// Manipulator.battery meets that bar: CONFIRMED 2026-08-13 — the water main
// valve's card shows a live battery reading, so the value arrives and it is
// only YoLink's published table that omits it.
//
// ★ Worth knowing where that evidence had to come from, because it is not where
// you would look first. Neither event_log nor the journal can answer "does this
// device send field X": event_log stores attribute CHANGES, and battery is not
// among them; and DEBUG logs OUTBOUND commands — an inbound report from a known
// device goes straight to _emitState and is never printed, so the raw blob
// appears nowhere at any log level. The CARD is the cheapest proof a reading is
// real, and short of adding a line to _handleReport it is the only one.
const UNDOCUMENTED_BUT_REAL = new Set(['Manipulator.battery']);

let checked = 0;
const problems = [];

for (const [type, Type_] of Defs_) {
    const documented = new Set((Catalog_[type]?.attributes ?? []).map(a => a.field));
    if (!Catalog_[type]) {
        problems.push(`${type}: type is not in catalog.json — re-run import_catalog.mjs ${type}`);
        continue;
    }
    for (const Ep_ of Type_.endpoints ?? []) {
        for (const A_ of Ep_.attributes ?? []) {
            checked++;
            // Two paths are legitimately absent from a type's catalog entry:
            //   loraInfo.*            — the MQTT-report envelope, never part of a
            //                           per-type getState response table.
            //   state / state.state   — the status enum. _resolveField hardcodes
            //                           BOTH spellings to the same value, so neither
            //                           can be typo'd into a silent null. Exempt
            //                           because the CATALOG is incomplete here, not
            //                           because the field is: GarageDoor reports a
            //                           real state that YoLink's published docs
            //                           simply never tabulate.
            if (A_.source_field.startsWith('loraInfo')) continue;
            if (A_.source_field === 'state' || A_.source_field === 'state.state') continue;
            const leaf = A_.source_field.replace(/^state\./, '');   // the lookup _resolveField actually performs
            if (UNDOCUMENTED_BUT_REAL.has(`${type}.${leaf}`)) continue;
            if (!documented.has(A_.source_field)) {
                problems.push(
                    `${type}.${Ep_.endpoint_id}: source_field '${A_.source_field}' is not a documented field`);
            }
        }
    }
    // An EVENT's source_field names an OBJECT, not a leaf — the builder reads
    // members of it (`state.event` -> keyMask, type). So it resolves when the
    // catalog documents anything BENEATH it, which is the same typo class the
    // leaf check catches: rename or misspell `state.event` and the fob goes
    // silent forever with nothing logged.
    for (const Ep_ of Type_.endpoints ?? []) {
        for (const Ev_ of Ep_.events ?? []) {
            checked++;
            const prefix = `${Ev_.source_field}.`;
            if (![...documented].some(f => f.startsWith(prefix))) {
                problems.push(
                    `${type}.${Ep_.endpoint_id}: event source_field '${Ev_.source_field}' has no documented fields`);
            }
        }
    }

    // Commands name a bare action; the adapter prefixes the type at runtime.
    const methods = new Set((Catalog_[type]?.methods ?? []).map(m => m.method));
    for (const By_Name_ of Object.values(Type_.commands ?? {})) {
        for (const [command_name, Cmd_] of Object.entries(By_Name_)) {
            checked++;
            if (!methods.has(`${type}.${Cmd_.method}`)) {
                problems.push(
                    `${type}: command ${command_name} -> '${type}.${Cmd_.method}' is not a documented method`);
            }
        }
    }
}

for (const p of problems) console.error(`  ✗ ${p}`);
console.log(`\n${checked} mapped field(s)/command(s) checked against catalog.json — ` +
            (problems.length ? `${problems.length} unresolved` : 'all resolve'));
process.exitCode = problems.length ? 1 : 0;
