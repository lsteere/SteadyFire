// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// SCHEMA VERSION — EPOCHS
// ============================================================================
// The migration stream is consolidated at intervals: the accumulated files are
// replaced by a fresh baseline + seed regenerated from the stream itself, so the
// file count resets instead of growing forever. Each consolidation opens a new
// EPOCH.
//
// The epoch is encoded IN the version integer rather than stored beside it:
//
//     version = epoch * 1000 + seq        →  2001 displays as "v2.1"
//
// ⚠ Why encoded and not a second column: schema_migrations.version is an integer
// PRIMARY KEY, and every guard in Migrator.js is an integer comparison over it —
// ordering, the downgrade check, the checksum map. Encoding keeps all of that
// working untouched and, critically, keeps a new epoch's file numbers from
// COLLIDING with already-applied rows. Resetting files to 0001 each epoch (the
// obvious alternative) means version 1 is applied with one checksum and shipped
// with another, which the immutability guard correctly rejects as tampering.
// Django can reset to 0001 only because its ledger is keyed by name, not number.
//
// ⚠ Epoch 1 is the historical bare range 1–999: the original stream was numbered
// before this scheme existed and its ledger rows were never renumbered. So
// v33 IS v1.33. The 1000–1999 band is consequently never minted — a one-time
// artifact of adopting the scheme mid-stream, and cheaper than rewriting a live
// ledger to make the arithmetic uniform.
// ============================================================================

// Versions per epoch. Also the first epoch that uses encoded numbering.
export const EPOCH_SPAN = 1000;

// The stepping stones: the last release of each closed epoch whose migrations
// are NO LONGER carried (server/data/migrations/closed/). A database from before
// the oldest carried epoch must be updated to one first. A refused update names
// it (Migrator.planMigrations), and update.sh goes through it by itself
// (deploy/SchemaCheck.js). The release tag, as on GitHub.
//
// ★ Every epoch from 5 on is carried, so none of them has an entry. Dropping one
// makes a required stop, which Update now cannot take: add its last release here
// in the same change. Epoch 1 predates the update path, and has none.
export const EPOCH_FINAL_RELEASE = {
    2: 'v0.2.3-alpha',
    3: 'v0.6.0-alpha',
    // ★★ Also the only release that can move a server off matterjs-server: its
    // own update.sh does the move. Never delete it from GitHub.
    4: 'v0.7.0-alpha',
};

// Which consolidation generation a stored version belongs to.
export function epochOf(version) {
    const v = Number(version) || 0;
    if (v <= 0)          return 0;
    if (v < EPOCH_SPAN)  return 1;          // historical bare range
    return Math.floor(v / EPOCH_SPAN);
}

// Position within the epoch — 1 for a consolidation baseline.
export function seqOf(version) {
    const v = Number(version) || 0;
    if (v <= 0)          return 0;
    if (v < EPOCH_SPAN)  return v;          // historical bare range
    return v % EPOCH_SPAN;
}

// The stored integer for a given epoch/seq pair. Inverse of epochOf/seqOf.
export function encodeVersion(epoch, seq) {
    if (epoch <= 1) return seq;             // historical bare range
    return epoch * EPOCH_SPAN + seq;
}

// Display form: 2001 → "2.1", 33 → "1.33", 0 → "0" (an unmigrated database).
export function formatSchemaVersion(version) {
    const v = Number(version) || 0;
    if (v <= 0) return '0';
    return `${epochOf(v)}.${seqOf(v)}`;
}
