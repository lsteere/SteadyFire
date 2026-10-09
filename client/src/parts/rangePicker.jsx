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
//   <ReadingTags items={placements(svc).chips} onTap={Ranges_.pick} />   …   {Ranges_.sheet}
//
// `pick` is null for a user who may not attach, so a chip stays a plain chip.
//
// `onDone(reason)` hears the sheet close: 'new' when "＋ New range…" opened the
// editor (anything that opened this picker should get out of its way), null
// otherwise. The Readings sheet steps aside while this one is open and comes
// back on it (readingsSheet.jsx).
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

export function useRangePicker({ ranges = [], send, showToast, onOpenRangeEdit, onDone = null }) {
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
                    onDone?.('new');
                    onOpenRangeEdit?.({ preset: readingDescriptor(reading), attachTo: [readingCid(reading)] });
                    return;
                }
                attach(reading, v === NONE ? null : v);
            }}
            onClose={() => { setPicking(null); onDone?.(null); }}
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
 * A page's Sensor History entries, given what Ranges add to them:
 *   · `range` + `reading` — the Range the reading wears, so its chart draws
 *     the band edges (TelemetryChart), every chart that has one;
 *   · `pickRange` + `range_name` — the "Range: … ›" line, only on a reading
 *     with NO chip, since a chip is where the others are chosen.
 *
 * @param {object[]} charts   - TelemetrySection attrs ({ target_cid, … })
 * @param {object[]} readings - the page's live readings (attrs + calculated)
 * @param {object}   opts
 * @param {object[]} opts.ranges  - the Range list (App state)
 * @param {Set}      opts.chipped - cids of the readings that have a chip
 * @param {?Function} opts.pick   - useRangePicker().pick (null: no lines)
 */
export function withRanges(charts, readings, { ranges = [], chipped, pick }) {
    return charts.map(c => {
        const reading = (readings || []).find(r => readingCid(r) === c.target_cid);
        if (!reading) return c;
        const range = reading.band?.range_cid
            ? ranges.find(R_ => R_.range_cid === reading.band.range_cid) ?? null
            : null;
        const out = range ? { ...c, range, reading: readingDescriptor(reading) } : c;
        return pick && !chipped?.has(c.target_cid)
            ? { ...out, range_name: reading.band?.range_name ?? null, pickRange: () => pick(reading) }
            : out;
    });
}
