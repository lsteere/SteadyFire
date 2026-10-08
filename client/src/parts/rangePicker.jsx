// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// rangePicker.jsx — choosing the Range a reading wears, where the reading is
// ============================================================================
// A Range is set by tapping the reading itself: its chip on a service or kit
// page, or — for a reading with no chip (a captioned headline, a reading the
// catalog keeps off the chips) — the "Range: None ›" line on its chart.
// There is no separate Ranges card any more; one sheet serves both places.
//
// The sheet lists the Ranges that FIT the reading — same measurement, a unit it
// can be read in (shared/Ranges.js attachProblem, the rule the server refuses
// with) — plus "None" and "＋ New range…", which opens the editor with this
// reading's measurement already chosen and puts the new Range on it when saved.
// Picking attaches at once; there is nothing else to confirm.
//
//   const Ranges_ = useRangePicker({ ranges, send, showToast, onOpenRangeEdit });
//   <ReadingTags readings={…} onTap={Ranges_.pick} />   …   {Ranges_.sheet}
//
// `pick` is null for a user who may not attach, so a chip stays a plain chip.
// ============================================================================

import { useState } from 'react';
import { COMMANDS, canRun } from '../../../shared/Shared.js';
import { attachProblem } from '../../../shared/Ranges.js';
import BottomSheet, { newItemOption } from './bottomSheet.jsx';
import { readingCid, readingLabel, readingDescriptor } from '../utils/attributes.js';
import { useT }    from '../context/I18nContext.jsx';
import { useUser } from '../context/UserContext.js';

const NONE = '__none__';
const NEW  = '__new__';

export function useRangePicker({ ranges = [], send, showToast, onOpenRangeEdit }) {
    const { t }    = useT();
    const { user } = useUser();
    const [picking, setPicking] = useState(null);   // the reading whose Range is being chosen

    const canAttach = canRun(user, COMMANDS.RANGE_ATTACH);
    const canCreate = canRun(user, COMMANDS.RANGE_CREATE);

    const fitting = picking
        ? ranges.filter(R_ => !attachProblem(R_, readingDescriptor(picking)))
        : [];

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
            title={picking ? readingLabel(picking, t) : ''}
            options={[
                ...newItemOption(NEW, t('noun.range'), canCreate),
                { value: NONE, label: t('range.none_chosen') },
                ...fitting.map(R_ => ({ value: R_.range_cid, label: R_.name })),
            ]}
            value={picking?.band?.range_cid ?? NONE}
            onSelect={v => {
                const reading = picking;
                setPicking(null);
                if (v === NEW) {
                    onOpenRangeEdit?.({ preset: readingDescriptor(reading), attachTo: [readingCid(reading)] });
                    return;
                }
                attach(reading, v === NONE ? null : v);
            }}
            onClose={() => setPicking(null)}
        />
    );

    // Only a measurement can wear a Range: a chip that is a rating or a
    // descriptor ("Device rating", "AC") opens nothing.
    const pick = reading => {
        if (reading?.calc_cid || reading?.is_telemetry || reading?.band) setPicking(reading);
    };

    return { pick: canAttach ? pick : null, sheet };
}

/**
 * Chart entries for readings that have NO chip on the page, each given its
 * "Range: … ›" line — the only place such a reading's Range can be chosen.
 *
 * @param {object[]} charts   - TelemetrySection attrs ({ target_cid, … })
 * @param {object[]} readings - the page's live readings (attrs + calculated)
 * @param {Set}      chipped  - cids of the readings that have a chip
 * @param {?Function} pick    - useRangePicker().pick
 */
export function withRangeLines(charts, readings, chipped, pick) {
    if (!pick) return charts;
    return charts.map(c => {
        const reading = chipped.has(c.target_cid) ? null
            : (readings || []).find(r => readingCid(r) === c.target_cid);
        return reading
            ? { ...c, range_name: reading.band?.range_name ?? null, pickRange: () => pick(reading) }
            : c;
    });
}
