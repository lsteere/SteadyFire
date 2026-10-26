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
// `shown` is false while the Ranges switch is off and nothing uses a Range
// (useRangesOffer): the caller leaves the Range row out altogether. Off, there
// is no "＋ New range…" either.
//
// A state is graded through its DURATION ("Open for"), a reading like any
// other (design/Time_In_State_Design.md), so every pick is one reading, one Range.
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
import { COMMANDS, canRun } from '../../../shared/Shared.js';
import { attachProblem } from '../../../shared/Ranges.js';
import BottomSheet, { newItemOption } from './bottomSheet.jsx';
import { readingCid, readingLabel, readingDescriptor, canWearRange } from '../utils/attributes.js';
import { useT }    from '../context/I18nContext.jsx';
import { useUser } from '../context/UserContext.js';
import { useLabel } from '../context/LabelContext.jsx';
import { useRangesOffer } from '../hooks/useFeature.js';

const NONE = '__none__';
const NEW  = '__new__';
const GROUP = '__group__';

export function useRangePicker({ ranges = [], send, showToast, onOpenRangeEdit, onOpenGroup = null, onDone = null }) {
    const { t }    = useT();
    const { fromCid } = useLabel();
    const { user } = useUser();
    // { reading } — the reading whose Range is being chosen.
    const [picking, setPicking] = useState(null);

    const Offer_    = useRangesOffer(ranges);
    const canAttach = canRun(user, COMMANDS.RANGE_ATTACH);
    const canCreate = canRun(user, COMMANDS.RANGE_CREATE) && Offer_.create;

    const fitting = picking
        ? ranges.filter(R_ => !attachProblem(R_, readingDescriptor(picking.reading)))
        : [];
    const held      = picking?.reading.band ?? null;
    const current   = held?.range_cid ?? null;
    const fromGroup = current ? held.group_cid ?? null : null;

    async function attach(reading, range_cid) {
        try {
            await send(COMMANDS.RANGE_ATTACH, { value_cids: [readingCid(reading)], range_cid });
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
            title={picking ? readingLabel(picking.reading, t) : ''}
            options={[
                ...newItemOption(NEW, t('noun.range'), canCreate),
                fromGroup
                    ? { value: GROUP, label: t('range.set_by_group', { name: fromCid(fromGroup).label }), action: true }
                    : { value: NONE, label: t('range.none_chosen') },
                ...fitting.map(R_ => ({ value: R_.range_cid, label: R_.name })),
            ]}
            value={current ?? NONE}
            onSelect={v => {
                const { reading } = picking;
                setPicking(null);
                if (v === NEW) {
                    onDone?.('new');
                    onOpenRangeEdit?.({ preset: readingDescriptor(reading),
                                        attachTo: [readingCid(reading)] });
                    return;
                }
                if (v === GROUP) {
                    onDone?.('group');
                    onOpenGroup?.({ cluster_group_cid: fromGroup });
                    return;
                }
                attach(reading, v === NONE ? null : v);
            }}
            onClose={() => { setPicking(null); onDone?.(null); }}
        />
    );

    // Only a measurement or a duration can wear a Range: a state, a rating or
    // a descriptor ("Open", "Device rating", "AC") opens nothing.
    const pick = (reading) => {
        if (canWearRange(reading)) setPicking({ reading });
    };

    return { pick: canAttach ? pick : null, sheet, shown: Offer_.shown };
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
