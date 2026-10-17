// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// rangePicker.jsx — choosing the Range a reading wears
// ============================================================================
// A Range is set from the reading's row in the Readings sheet ("Range: None ›"),
// which opens from Service Settings / Kit Settings (readingsSheet.jsx).
//
// The sheet lists the Ranges that FIT the reading — same measurement, a unit it
// can be read in (shared/Ranges.js attachProblem, the rule the server refuses
// with) — plus "None" and "＋ New range…", which opens the editor with this
// reading's measurement already chosen and puts the new Range on it when saved.
// Picking attaches at once; there is nothing else to confirm.
//
//   const Ranges_ = useRangePicker({ ranges, send, showToast, onOpenRangeEdit });
//   <button onClick={() => Ranges_.pick(reading)}>…</button>   …   {Ranges_.sheet}
//
// `pick` is null for a user who may not attach, so the row stays a plain line.
//
// ★ A STATE IS PICKED ONE STATE AT A TIME. A door wears one time Range per
// state, so its sheet has a line per state and `pick(reading, 'Open')` chooses
// the Range timing Open alone — the list holds only Ranges that time Open,
// "None" takes off only that one, and "＋ New range…" starts the editor on it.
//
// ★ A RANGE A GROUP PUTS ON IT HAS NO "None" HERE. A member can wear its own
// Range over the group's, but not none: there is nothing of its own to take
// off, so "None" would send, change nothing and come back unchanged. The row
// says where the Range is set instead, and opens the group (`onOpenGroup`).
//
// `onDone(reason)` hears the sheet close: 'new' when "＋ New range…" opened the
// editor and 'group' when the group was opened (anything that opened this
// picker should get out of its way), null otherwise. The Readings sheet steps aside while this one is open and comes
// back on it (readingsSheet.jsx).
// ============================================================================

import { useState } from 'react';
import { COMMANDS, canRun, formatPascalCase } from '../../../shared/Shared.js';
import { attachProblem } from '../../../shared/Ranges.js';
import BottomSheet, { newItemOption } from './bottomSheet.jsx';
import { readingCid, readingLabel, readingDescriptor, canWearRange, rangeTiming } from '../utils/attributes.js';
import { useT }    from '../context/I18nContext.jsx';
import { useUser } from '../context/UserContext.js';
import { useLabel } from '../context/LabelContext.jsx';

const NONE = '__none__';
const NEW  = '__new__';
const GROUP = '__group__';

export function useRangePicker({ ranges = [], send, showToast, onOpenRangeEdit, onOpenGroup = null, onDone = null }) {
    const { t }    = useT();
    const { fromCid } = useLabel();
    const { user } = useUser();
    // { reading, timed_value } — the reading whose Range is being chosen, and
    // for a state, which state's.
    const [picking, setPicking] = useState(null);

    const canAttach = canRun(user, COMMANDS.RANGE_ATTACH);
    const canCreate = canRun(user, COMMANDS.RANGE_CREATE);

    const timed   = picking?.timed_value ?? null;
    const fitting = picking
        ? ranges.filter(R_ => !attachProblem(R_, readingDescriptor(picking.reading))
            && (timed == null || R_.timed_value === timed))
        : [];
    const held = !picking ? null
        : timed != null ? rangeTiming(picking.reading, timed)
        : picking.reading.band;
    const current   = held?.range_cid ?? null;
    const fromGroup = current ? held.group_cid ?? null : null;

    async function attach(reading, range_cid, timed_value) {
        try {
            await send(COMMANDS.RANGE_ATTACH, { value_cids: [readingCid(reading)], range_cid,
                ...(range_cid == null && timed_value != null ? { timed_value } : {}) });
        } catch (e) {
            const msg = e?.message ?? '';
            showToast?.(msg.startsWith('range.') ? t(msg) : msg);
        }
    }

    // (The "＋ New" row is an action row and does not close the sheet itself,
    // hence setPicking first.)
    const sheet = (
        <BottomSheet
            open={!!picking}
            title={!picking ? '' : timed != null
                ? `${readingLabel(picking.reading, t)} · ${formatPascalCase(timed)}`
                : readingLabel(picking.reading, t)}
            options={[
                ...newItemOption(NEW, t('noun.range'), canCreate),
                fromGroup
                    ? { value: GROUP, label: t('range.set_by_group', { name: fromCid(fromGroup).label }), action: true }
                    : { value: NONE, label: t('range.none_chosen') },
                ...fitting.map(R_ => ({ value: R_.range_cid, label: R_.name })),
            ]}
            value={current ?? NONE}
            onSelect={v => {
                const { reading, timed_value } = picking;
                setPicking(null);
                if (v === NEW) {
                    onDone?.('new');
                    onOpenRangeEdit?.({ preset: { ...readingDescriptor(reading), timed_value },
                                        attachTo: [readingCid(reading)] });
                    return;
                }
                if (v === GROUP) {
                    onDone?.('group');
                    onOpenGroup?.({ cluster_group_cid: fromGroup });
                    return;
                }
                attach(reading, v === NONE ? null : v, timed_value);
            }}
            onClose={() => { setPicking(null); onDone?.(null); }}
        />
    );

    // Only a measurement or a timeable state can wear a Range: a rating or a
    // descriptor ("Device rating", "AC") opens nothing.
    const pick = (reading, timed_value = null) => {
        if (canWearRange(reading)) setPicking({ reading, timed_value });
    };

    return { pick: canAttach ? pick : null, sheet };
}

/**
 * A page's Sensor History entries, with the Range each reading wears: `range`
 * + `reading`, so its chart draws the band edges (TelemetryChart), and
 * `range_name` for the "Range: …" label over it. A label, not a link — the
 * Range is chosen in the Readings sheet.
 *
 * @param {object[]} charts   - TelemetrySection attrs ({ target_cid, … })
 * @param {object[]} readings - the page's live readings (attrs + calculated)
 * @param {object[]} ranges   - the Range list (App state)
 */
export function withRanges(charts, readings, ranges = []) {
    return charts.map(c => {
        const reading = (readings || []).find(r => readingCid(r) === c.target_cid);
        const range = reading?.band?.range_cid
            ? ranges.find(R_ => R_.range_cid === reading.band.range_cid) ?? null
            : null;
        return range ? { ...c, range, reading: readingDescriptor(reading), range_name: range.name } : c;
    });
}
