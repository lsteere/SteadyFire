// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// readingRangesSection.jsx — the device page's "Ranges" card
// ============================================================================
// Every reading on the page, each with the Range it wears ("None ▸"). A tap
// opens a sheet of the Ranges that FIT the reading — same measurement, a unit
// it can be read in (shared/Ranges.js attachProblem, the rule the server
// refuses with) — plus "None" and "＋ New range…", which opens the editor with
// this reading's measurement already chosen and puts the new Range on it when
// saved.
//
// The tag beside each reading is the same tag the card shows, so the shade the
// Range gives it is visible where the Range is chosen.
// ============================================================================

import { useState } from 'react';
import { COMMANDS, canRun } from '../../../shared/Shared.js';
import { attachProblem } from '../../../shared/Ranges.js';
import BottomSheet, { newItemOption } from './bottomSheet.jsx';
import CollapseCard from './collapseCard.jsx';
import HelpButton, { HelpBody } from './helpBody.jsx';
import { ReadingTags } from './deviceComponents.jsx';
import { ForwardIcon } from '../utils/Icons.jsx';
import { readingCid, readingLabel, readingDescriptor } from '../utils/attributes.js';
import { useT }    from '../context/I18nContext.jsx';
import { useUser } from '../context/UserContext.js';

const NONE = '__none__';
const NEW  = '__new__';

export default function ReadingRangesSection({ readings, ranges = [], send, showToast, onOpenRangeEdit }) {
    const { t }    = useT();
    const { user } = useUser();
    const [picking, setPicking] = useState(null);   // the reading whose Range is being chosen

    const canAttach = canRun(user, COMMANDS.RANGE_ATTACH);
    const canCreate = canRun(user, COMMANDS.RANGE_CREATE);
    if (!readings?.length) return null;
    if (!canAttach && !readings.some(r => r.band)) return null;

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

    return (
        <>
        <CollapseCard
            title={t('range.card_title')}
            defaultExpanded={false}
            persistKey="reading-ranges"
            help={
                <HelpButton title={t('range.card_title')}>
                    <HelpBody lead={t('help.ranges.lead')} />
                </HelpButton>
            }
        >
            <div className="px-md">
                {readings.map(r => (
                    <div key={readingCid(r)}
                         className={`drawer-item drawer-item--spread${canAttach ? ' pointer' : ''}`}
                         onClick={canAttach ? () => setPicking(r) : undefined}>
                        <ReadingTags readings={[r]} />
                        <span className="row">
                            <span className="font-md">{r.band?.range_name ?? t('range.none_chosen')}</span>
                            {canAttach && <ForwardIcon />}
                        </span>
                    </div>
                ))}
            </div>
        </CollapseCard>

        {/* One sheet, one decision. Picking a Range attaches it at once —
            there is nothing else to confirm. (The "＋ New" row is an action
            row and does not close the sheet itself, hence setPicking first.) */}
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
        </>
    );
}
