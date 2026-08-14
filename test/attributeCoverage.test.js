// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// attributeCoverage.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// ★ AN ATTRIBUTE AN ADAPTER EMITS MUST BE ONE THE CATALOG DECLARES. Nothing
// enforced that, and the failure is quiet: ValueResolver logs MISSING_DATA and
// falls back to storing the raw value, so the attribute still WORKS and only the
// log says otherwise.
//
// The bug: migration 2013 taught YoLink to synthesize a FeatureMap (65532) so
// cluster 6 could tell a switch's commands from an annunciator's, and never
// declared it. Six MISSING_DATA lines per boot for a month of syncs — and the
// gating worked the whole time, on the raw-value fallback, which is why nobody
// looked. The cost is the noise: MISSING_DATA is the ONE signal that says a
// mapping is absent, and six false ones per boot is how a true one gets missed.
//
// This audits the same way Disableable.test.js audits switches: against the
// schema the migration stream actually builds, so a new definition that emits an
// undeclared attribute fails here rather than in a log nobody reads.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync }              from 'node:sqlite';
import { resolveMigrationFiles } from '../server/classes/storage/Migrator.js';
import { dirname, join }             from 'node:path';
import { fileURLToPath }             from 'node:url';

const ROOT       = join(dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATIONS = join(ROOT, 'server/data/migrations');
const YOLINK     = join(ROOT, 'server/data/yolink/types');

// Emitted by the adapter for every cluster-6 endpoint, declared in no
// definition file — see YoLink.FEATURE_MAP_ATTRIBUTE_ID / _featureMaps.
const FEATURE_MAP     = 65532;
const ONOFF_CLUSTER   = 6;

// The live schema, built the only way it is ever built — literally the runner's
// own file selection, not a second copy of it. ⚠ This used to exec every *.sql
// in the directory; the first migration to ship a `.postgres.sql` variant then
// handed PostgreSQL's syntax to SQLite and took the suite down with it.
function schema() {
    const db = new DatabaseSync(':memory:');
    for (const { file } of resolveMigrationFiles(MIGRATIONS, 'sqlite')) {
        db.exec(readFileSync(join(MIGRATIONS, file), 'utf8'));
    }
    return db;
}

/**
 * Every (cluster_id, attribute_id) the catalog declares for a protocol, with the
 * universal cluster_id=0 sentinel fanned out — the same merge Dictionaries does
 * at load time. Reproduced rather than imported because loadDictionary needs a
 * live App; the RULE it has to agree with is that a sentinel row counts for
 * every cluster the protocol has.
 */
function declared(db, protocol) {
    const rows     = db.prepare(
        `SELECT cluster_id, attribute_id FROM attribute_dict WHERE protocol = ?`).all(protocol);
    const clusters = db.prepare(
        `SELECT cluster_id FROM cluster_dict WHERE protocol = ?`).all(protocol).map(r => r.cluster_id);

    const Set_ = new Set();
    for (const r of rows) {
        if (r.cluster_id === 0) for (const c of clusters) Set_.add(`${c}.${r.attribute_id}`);
        else                    Set_.add(`${r.cluster_id}.${r.attribute_id}`);
    }
    return Set_;
}

/** Every attribute the YoLink definition files cause the adapter to emit. */
function emittedByYoLink() {
    const Set_ = new Set();
    for (const file of readdirSync(YOLINK).filter(f => f.endsWith('.json'))) {
        const Def_ = JSON.parse(readFileSync(join(YOLINK, file), 'utf8'));
        for (const Ep_ of Def_.endpoints ?? []) {
            for (const a of Ep_.attributes ?? []) Set_.add(`${a.cluster_id}.${a.attribute_id}`);

            // _featureMaps: every cluster named in `features`, plus cluster 6
            // always (ONOFF_FEATURES_DEFAULT gives it 'SW' whether or not the
            // definition says so).
            const clusters = new Set([
                ...Object.keys(Ep_.features ?? {}).map(Number),
                ...(Ep_.attributes ?? []).some(a => a.cluster_id === ONOFF_CLUSTER) ? [ONOFF_CLUSTER] : [],
            ]);
            for (const c of clusters) Set_.add(`${c}.${FEATURE_MAP}`);
        }
    }
    return Set_;
}

test('every attribute a YoLink definition emits is declared in the catalog', () => {
    const db      = schema();
    const Known_  = declared(db, 'YoLink');
    const missing = [...emittedByYoLink()].filter(k => !Known_.has(k)).sort();

    assert.deepEqual(missing, [],
        `emitted but never declared — each logs MISSING_DATA on every sync: ${missing.join(', ')}`);
});

test('the universal sentinel reaches a cluster that declares nothing else', () => {
    // ★ POLARITY, and the reason the fix is ONE row rather than one per cluster.
    // cluster_id=0 is a storage convention fanned out at load; an audit that read
    // the rows literally would have called the fix incomplete and sent someone
    // off to write eight duplicate rows.
    const db = schema();
    assert.equal(declared(db, 'YoLink').has(`${ONOFF_CLUSTER}.${FEATURE_MAP}`), true);
});

test('a protocol that declares no global attributes is not made to have them', () => {
    // Local's one cluster has no FeatureMap and needs none. The fan-out became
    // per-protocol to fix YoLink; it must not invent rows for a protocol whose
    // catalog is deliberately bare.
    const db = schema();
    const rows = db.prepare(
        `SELECT count(*) n FROM attribute_dict WHERE protocol = 'Local' AND cluster_id = 0`).get();
    assert.equal(rows.n, 0);
    assert.equal(declared(db, 'Local').has(`${ONOFF_CLUSTER}.${FEATURE_MAP}`), false);
});

// ── one verb per noisemaker ──────────────────────────────────────────────────

test('a Local annunciator offers exactly ONE command that makes a noise', () => {
    // ⚠ `On` AND `Play` ARE THE SAME ACT on an annunciator — Local.sendClusterCommand
    // handles them in one branch, where On is "Play with everything defaulted".
    // Offering both put two spellings of one command in the routine editor, and
    // the tell was that letting Start choose a sound would have made it identical
    // to Play. Migration 2021 suppressed On; this stops the next command added to
    // cluster 6 from quietly reintroducing the pair.
    //
    // It asks what a PERSON IS OFFERED, not what the adapter accepts: the On row
    // deliberately still exists, because DeviceService._isServiceOn resolves it
    // by name to learn what "on" means for a cluster without hardcoding an
    // attribute id.
    const db = schema();
    const offered = db.prepare(
        `SELECT name FROM cluster_command_dict
          WHERE protocol = 'Local' AND cluster_id = ?
            AND (suppress_routine IS NULL OR suppress_routine = 0)
          ORDER BY name`).all(ONOFF_CLUSTER).map(r => r.name);

    assert.deepEqual(offered, ['Off', 'Play', 'Toggle'],
        `a Pi annunciator should offer Play / Off / Toggle and nothing else, got: ${offered.join(', ')}`);
});

test('the On command still RESOLVES even though nobody is offered it', () => {
    // The other half of the rule above. Suppressing is not deleting: _isServiceOn
    // reads On's result_value against the live attribute, so a deleted row would
    // make a Local annunciator read as permanently not-sounding — silently, since
    // the lookup just returns nothing.
    const db = schema();
    const On_ = db.prepare(
        `SELECT result_attribute_id, result_type, result_value FROM cluster_command_dict
          WHERE protocol = 'Local' AND cluster_id = ? AND name = 'On'`).get(ONOFF_CLUSTER);

    assert.ok(On_, 'the On row must survive — generic code resolves it by name');
    assert.equal(On_.result_type,  'static');
    assert.equal(On_.result_value, 'True');
});
