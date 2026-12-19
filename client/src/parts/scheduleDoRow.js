// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// THE DO-SCHEDULE ROW — one time-frame, and everything true of it
// ============================================================================
// A Do schedule is not its own record: it is a watch whose sources all fire on
// the clock. Each row is one time-frame — it fires at a clock moment (fixed
// time / sunrise / sunset ± offset, optionally limited to certain days) and
// runs its OWN routine/alert list.
//
// Row shape (client):
//   { _key, spec:{type,time|offset_minutes}, days:bitmask,
//     holidays:'ignore'|'skip'|'only', special_date:{special_date_cid,offset_days,name}|null,
//     run:[linkedAction], enabled:0|1 }
//
// This file owns the row: how one is made (newScheduleDoRow), identified
// (rowKey), ordered (sortScheduleDoRows), checked (scheduleDoRowsError), signed
// for dirty tracking (scheduleDoRowSig), edited as a copy (openScheduleDoForm,
// applyScheduleDoForm) and translated to and from the watch's schedule sources. An editor renders the grid and calls these — it never
// spells a row out itself.
//
// ⚠ `enabled` must survive every trip through this file. It is the user's park
// switch on a single time-frame, it lives on watch_source, and the server treats
// a missing flag as ON — so a row that reads it on the way in but forgets it on
// the way out doesn't fail loudly, it silently un-parks the row on the next save
// of anything else. Read it in fromSources, write it in toSources, sign it in
// rowSig; all three or none.
//
// Which DAYS a row may fire on is gated one of two ways, mirroring "Allow":
// either a weekday set (optionally narrowed by a holiday rule), or an anchor to
// one named special date ± an offset. A special date IS the anchor, so it
// replaces the weekday gate rather than narrowing it.
//
// ── Why this is a .js file and not the top of scheduleDoGrid.jsx ───────────
// None of it touches React, and a .jsx file cannot be imported by
// `node --test`. The ⚠ above is a stated round-trip invariant with three
// participants that nothing could assert on while it lived beside a component.
// ============================================================================

import { specMinutes, specValid, parseSpec } from './timeSpec.js';
import { linkedFromAction, actionsFromLinked, linkedSig } from './routineLink.js';
import { newKey } from '../utils/helpers.js';
import { enabledFlag } from '../../../shared/Utils.js';

// time_spec.days is an array of weekday numbers (0=Sun … 6=Sat, matching
// Date.getDay()); the chips use a bitmask (bit i = 1<<i). 0 / all-7 = every day.
export function maskToDays(mask) {
    const out = [];
    for (let i = 0; i < 7; i++) if (mask & (1 << i)) out.push(i);
    return out;
}
export function daysToMask(arr) {
    return (arr || []).reduce((m, i) => m | (1 << i), 0);
}

// A row's identity. This file makes every Do row — the fresh one below and the
// loaded ones in scheduleDoRowsFromSources — so it mints every Do row key, from
// the one app-wide counter. The editor used to pass its own `keyOf` for the
// loaded rows while this file keyed the added ones, and the two spellings of
// "pr-<n>" eventually collided: patchRow edited two rows, deleteRow deleted two,
// and expanding one opened both. There is nothing for a caller to hand in.
const rowKey = () => newKey('pr');

export function newScheduleDoRow() {
    return {
        _key: rowKey(), spec: { type: 'fixed', time: '' }, days: 0x7F,
        holidays: 'ignore', special_date: null, run: [], enabled: 1,
    };
}

// A Do schedule reads down the clock, so rows are shown — and saved — in time order
// rather than the order they were typed. Rows with no time yet sort last (a
// freshly added row stays at the bottom until it gets one). Sort is stable, so
// rows firing at the same moment keep their relative order.
export function sortScheduleDoRows(rows) {
    return (rows || []).slice().sort((a, b) => specMinutes(a.spec) - specMinutes(b.spec));
}

// What ONE row is missing, as the i18n key of the message to show — the caller
// owns the wording, this owns the rules. null = complete, and its ✓ may keep it.
export function scheduleDoRowError(r) {
    if (!specValid(r.spec))     return 'scheddo.need_time';
    if (!(r.run?.length))       return 'scheddo.need_run';
    // A lit chip is a day it fires, literally — none lit is no day at all.
    if (!r.special_date?.special_date_cid && !r.days) return 'scheddo.need_days';
    return null;
}

// The same for a set of rows. null = ready to save.
export function scheduleDoRowsError(rows) {
    if (!rows?.length) return 'scheddo.need_row';
    for (const r of rows) {
        const problem = scheduleDoRowError(r);
        if (problem) return problem;
    }
    return null;
}

// ── The open time-frame ────────────────────────────────────────────────
// { mode, row, dirty, closing } — the shape in utils/openForm.js, with `row` the
// COPY being edited; `closing` while a cancelled one slides shut.

export const openScheduleDoForm = (row = null) =>
    ({ mode: row ? 'edit' : 'add', row: row ?? newScheduleDoRow(), dirty: false, closing: false });

/** The rows as they will be once the open time-frame is kept. */
export function applyScheduleDoForm(rows, Form_) {
    if (!Form_) return rows;
    return Form_.mode === 'add'
        ? [...rows, Form_.row]
        : rows.map(r => r._key === Form_.row._key ? Form_.row : r);
}

// ── Do rows ⇄ the watch's schedule sources ─────────────────────────────
// The row shape is defined at the top of this file, so its wire translation
// belongs here too: an editor hands over sources and gets rows back, and never
// has to know how a row is spelled on the server.

// The day-gate fields ride on the row, not on the time spec — strip them so a
// round-trip through the editor can't smuggle a stale copy back into the spec.
function _specOnly(spec) {
    if (!spec) return { type: 'fixed', time: '' };
    const { days, holidays, special_date, ...rest } = spec;
    return rest;
}

// Build rows from a watch's schedule sources, each with its own Run (s.run) —
// a source is the only owner of a Run (migration 3009).
export function scheduleDoRowsFromSources(sources) {
    const sched = (sources || []).filter(s => s.fire_mode === 'schedule_do')
        .slice().sort((a, b) => (a.evaluation_order ?? 0) - (b.evaluation_order ?? 0));
    return sched.map(s => {
        // The shared reader, so a legacy bare "HH:MM" reads as its time rather
        // than failing JSON.parse and showing the row with no time set.
        const spec = parseSpec(s.time_spec);
        return {
            _key:         rowKey(),
            spec:         _specOnly(spec),
            days:         spec?.days ? daysToMask(spec.days) : 0x7F,   // absent = every day
            holidays:     spec?.holidays ?? 'ignore',
            // By cid (migration 3069); the name is the server's, as the date is
            // called now — shown, never sent back.
            special_date: spec?.special_date?.special_date_cid
                ? { special_date_cid: spec.special_date.special_date_cid,
                    offset_days:      spec.special_date.offset_days ?? 0,
                    name:             spec.special_date.name ?? null }
                : null,
            run:          (s.run || []).map(a => linkedFromAction(a)),
            enabled:      enabledFlag(s.enabled),
        };
    });
}

// Each row → one schedule source carrying its own run, emitted in the same time
// order the grid shows so evaluation_order matches what the user read.
export function scheduleDoRowsToSources(rows) {
    return sortScheduleDoRows(rows).map((r, i) => {
        // A special date anchors the row outright — the weekday gate and its
        // holiday rule don't apply, so they're left off the spec entirely
        // rather than stored as dead fields.
        const special = r.special_date?.special_date_cid
            ? { special_date_cid: r.special_date.special_date_cid, offset_days: r.special_date.offset_days || 0 }
            : null;
        // All seven is stored as no `days` (the engine's "every day").
        const mask = r.days || 0;
        const days = (!special && mask !== 0x7F) ? maskToDays(mask) : undefined;
        const rule = (!special && r.holidays && r.holidays !== 'ignore') ? r.holidays : undefined;
        return {
            fire_mode:        'schedule_do',
            target_type:      'moment',
            target_cid:       null,
            time_spec: {
                ...r.spec,
                ...(days    ? { days }                  : {}),
                ...(rule    ? { holidays: rule }        : {}),
                ...(special ? { special_date: special } : {}),
            },
            evaluation_order: i + 1,
            enabled:          enabledFlag(r.enabled),
            actions:          actionsFromLinked(r.run),   // this row's own Run
        };
    });
}

// Serialize a row for an editor's dirty signature (time + day gate + run identity
// + park switch). Parking a time-frame is an edit, so it has to reach the
// signature or Save stays greyed out on the one change the user just made. The
// run list serializes ITSELF (linkedSig) — this row knows when it changed, not
// what a changed link looks like.
export function scheduleDoRowSig(r) {
    return [JSON.stringify(r.spec ?? null), r.days || 0,
            r.holidays || 'ignore',
            JSON.stringify(r.special_date ? [r.special_date.special_date_cid, r.special_date.offset_days || 0] : null),
            linkedSig(r.run),
            enabledFlag(r.enabled)];
}
