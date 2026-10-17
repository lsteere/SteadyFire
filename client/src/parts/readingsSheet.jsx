// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// readingsSheet.jsx — every reading a service or kit could show, in one place
// ============================================================================
// Opened from the "Readings ›" row (ReadingsRow) in Service Settings on a
// service page, or Kit Settings on a kit page. This sheet lists EVERY reading
// the service could show (design/Ranges_Design.md §5.6):
//
//   · Under the picture — what sits there: Automatic, any reading, the worst
//     level, or nothing (absent on a layout that owns its picture),
//   · per reading — its value as its chip shows it, shown or hidden, and
//     "Range: X ›" for one that can wear a Range,
//   · per calculated reading — rename (tap its name), ⓘ, slide left to delete,
//   · "＋ Calculated reading…", and "combine into a kit" when only that can
//     make one.
//
// ★ APPLIED AT ONCE, like choosing a Range — there is nothing to Save. A
// choice equal to the default is stored as no choice at all, so a catalog
// change still reaches it.
//
// ★ ONE SHEET AT A TIME. The Range picker, the "Under the picture" list and the
// calculated-reading walk are sheets of their own; this one steps aside while
// one is open and comes back when it closes (bottomSheet.jsx chains badly when
// two are stacked — reference_bottomsheet_chaining).
//
// ★ SETTINGS LIVE IN SETTINGS (user decision, 2026-10-16). The picture, the
// chips and the charts' Range lines used to open this sheet, and nothing on the
// page said they could be tapped. One way in now: the row. The row shows to
// everyone; without device.manage the list is read-only — values and Ranges,
// no switches.
//
// A component, opened by page state: the page's hooks run before it knows its
// live service, so the sheet takes the service as a prop instead.
//
//   <ReadingsRow svc={…} onOpen={() => setReadingsOpen(true)} />
//   <ReadingsSheet open={readingsOpen} onClose={() => setReadingsOpen(false)} svc={…} … />
// ============================================================================

import { useState, useEffect } from 'react';
import { COMMANDS, canRun, formatPascalCase } from '../../../shared/Shared.js';
import { PLACEMENT } from '../../../shared/Placements.js';
import BottomSheet from './bottomSheet.jsx';
import SwipeRow    from './swipeRow.jsx';
import HelpButton, { HelpBody } from './helpBody.jsx';
import { useRangePicker } from './rangePicker.jsx';
import { useCalcWalk }    from './calcWalk.jsx';
import { AddIcon, ForwardIcon } from '../utils/Icons.jsx';
import { placements } from '../utils/placements.js';
import { readingLabel, canWearRange, rangeTiming } from '../utils/attributes.js';
import { useMinuteTick } from '../hooks/useMinuteTick.js';
import { readingValueText } from '../utils/display.js';
import { useT }    from '../context/I18nContext.jsx';
import { useUser } from '../context/UserContext.js';
import { useLabel } from '../context/LabelContext.jsx';

const AUTO = '__auto';
const NONE = '__none';

/**
 * The row a settings card opens the sheet from, saying what is there now:
 * "Readings  3 shown · 2 with ranges ›". Nothing when the service has no
 * reading to show.
 *
 * @param {object}   props
 * @param {?object}  props.svc          - the LIVE service (a kit's one service)
 * @param {boolean}  [props.pictureSlot]
 * @param {Function} props.onOpen
 */
export function ReadingsRow({ svc, pictureSlot = true, onOpen }) {
    const { t } = useT();
    const items = svc ? placements(svc, { pictureSlot }).items : [];
    if (items.length === 0) return null;
    const shown  = items.filter(it => it.placement !== PLACEMENT.HIDDEN).length;
    const ranged = items.filter(it => it.reading?.band).length;
    return (
        <div className="drawer-item drawer-item--spread pointer" onClick={onOpen}>
            <span className="dim">{t('readings.title')}</span>
            <span className="row">
                <span className="font-md text-right">
                    {t('readings.summary_shown', { count: shown })}
                    {ranged > 0 && ` · ${t('readings.summary_ranges', { count: ranged })}`}
                </span>
                <ForwardIcon />
            </span>
        </div>
    );
}

/**
 * A reading's Range lines: one for a measurement ("Range: Indoor CO₂ ›"), one
 * per state for a state ("Open · Range: Left open ›", "Closed · Range: None ›"),
 * every state whatever it is in now. A Range a GROUP puts on it says so —
 * "(from All Door Sensors)" — and choosing one here gives it its own, which
 * wins. Shared by the Readings sheet and a group's sheet.
 *
 * @param {object}    props
 * @param {object}    props.reading
 * @param {?Function} props.pick    - useRangePicker().pick; null: read-only lines
 * @param {Function}  [props.onPick] - before the picker opens (the sheet steps aside)
 */
export function RangeLines({ reading, pick, onPick }) {
    const { t }       = useT();
    const { fromCid } = useLabel();
    return (reading.states ?? [null]).map(state => {
        const held = state != null ? rangeTiming(reading, state) : reading.band;
        const name = held?.range_name
            ? held.group_cid
                ? `${held.range_name} (${t('range.from_group', { name: fromCid(held.group_cid).label })})`
                : held.range_name
            : t('range.none_chosen');
        const text = t(state != null ? 'range.state_line' : 'range.chart_line',
            { state: formatPascalCase(state ?? ''), name });
        return pick
            ? <button key={state ?? '-'} className="btn btn-secondary font-sm"
                      onClick={() => { onPick?.(); pick(reading, state); }}>
                  {text} ›
              </button>
            : <span key={state ?? '-'} className="font-sm dim">{text}</span>;
    });
}

/**
 * A group's settings row and sheet: the Ranges the GROUP wears, which every
 * member wears with it — including members added later — unless a member has
 * its own for the same slot. Only the Range lines: a group has no picture and
 * no calculated readings of its own. `group.group_reading` is what all its
 * members share (Device.js _groupReading).
 */
export function GroupRangesRow({ group, onOpen }) {
    const { t } = useT();
    const r = group?.group_reading;
    if (!canWearRange(r)) return null;
    const names = [...new Set([r.band?.range_name, ...(r.band?.time_ranges ?? []).map(x => x.range_name)]
        .filter(Boolean))];
    return (
        <div className="drawer-item drawer-item--spread pointer" onClick={onOpen}>
            <span className="dim">{t('readings.title')}</span>
            <span className="row">
                <span className="font-md text-right">{names.length ? names.join(', ') : t('range.none_chosen')}</span>
                <ForwardIcon />
            </span>
        </div>
    );
}

export function GroupRangesSheet({ open, onClose, group, ranges, send, showToast, onOpenRangeEdit }) {
    const { t } = useT();
    const [picking, setPicking] = useState(false);
    const Ranges_ = useRangePicker({
        ranges, send, showToast, onOpenRangeEdit,
        onDone: reason => { if (reason === 'new') onClose(); setPicking(false); },
    });
    useEffect(() => { setPicking(false); }, [open]);
    const r = group?.group_reading;
    return (
        <>
            <BottomSheet open={!!open && !picking} title={t('readings.title')} onClose={onClose}>
                <div className="col">
                    <p className="font-sm dim px-md">{t('readings.group_hint')}</p>
                    {canWearRange(r)
                        ? (
                            <div className="drawer-item drawer-item--stack">
                                <span className="font-md">{readingLabel(r, t)}</span>
                                <div className="row wrap gap-sm">
                                    <RangeLines reading={r} pick={Ranges_.pick} onPick={() => setPicking(true)} />
                                </div>
                            </div>
                        )
                        : <p className="detail-empty px-md">{t('readings.group_none')}</p>}
                </div>
            </BottomSheet>
            {Ranges_.sheet}
        </>
    );
}

/**
 * @param {object}   props
 * @param {boolean}  props.open
 * @param {Function} props.onClose
 * @param {?object}  props.svc         - the LIVE service (a kit's one service)
 * @param {boolean}  [props.pictureSlot] - false for a layout that owns its picture
 * @param {object[]} props.ranges
 * @param {Function} props.send
 * @param {Function} props.showToast
 * @param {Function} props.onOpenRangeEdit
 * @param {Function} [props.onOpenGroup] - opens the group a reading's Range comes from
 * @param {?object}  [props.calc]      - useCalcWalk's options, or null where the
 *                                       host can have no calculated readings
 */
export default function ReadingsSheet({ open, onClose, svc, pictureSlot = true, ranges, send, showToast, onOpenRangeEdit, onOpenGroup, calc = null }) {
    const { t }              = useT();
    const { user, settings } = useUser();
    const [sub,    setSub]   = useState(null);   // 'picture' | 'range' — a sheet of its own is open
    const isOpen  = !!open;

    // Every open starts at the list, not inside a sheet left open last time.
    useEffect(() => { setSub(null); }, [open]);

    const canPlace = canRun(user, COMMANDS.READING_SET_PLACEMENT);
    const Ranges_  = useRangePicker({
        ranges, send, showToast, onOpenRangeEdit, onOpenGroup,
        onDone: reason => { if (reason) onClose(); setSub(null); },
    });
    const Calc_ = useCalcWalk({
        ...(calc ?? {}), send,
        // Combining builds a kit, which is where the reading will live — this
        // service's sheet has nothing more to say.
        onCombine: calc?.onCombine ? async services => { onClose(); await calc.onCombine(services); } : null,
    });

    const P_ = svc ? placements(svc, { pictureSlot }) : { items: [], picture: null, defaultPicture: null };
    const host_cid = svc?.endpoint_cid ?? null;
    useMinuteTick(isOpen && P_.items.some(it => it.reading?.band?.since));

    async function place(item_key, placement) {
        try {
            await send(COMMANDS.READING_SET_PLACEMENT, { host_cid, item_key, placement });
        } catch (e) {
            showToast?.(e?.message || t('common.save_failed'));
        }
    }
    // Shown or hidden; a choice equal to the default is stored as none.
    const setShown = (it, shown) => {
        const want = shown ? PLACEMENT.CHIP : PLACEMENT.HIDDEN;
        place(it.key, want === it.default ? null : want);
    };

    const nameOf = it => it.kind === 'level'
        ? t('readings.level')
        : (it.reading.member_name ?? readingLabel(it.reading, t));
    const byKey  = key => P_.items.find(i => i.key === key) ?? null;

    // ---- Under the picture ------------------------------------------------
    const pictureItem = P_.picture;
    const choicePicture = P_.items.find(i => i.chosen && i.placement === PLACEMENT.PICTURE) ?? null;
    const isAuto = !!pictureItem && pictureItem.key === P_.defaultPicture && !pictureItem.chosen;
    const pictureValue = !pictureItem ? NONE : isAuto ? AUTO : pictureItem.key;
    const autoName = P_.defaultPicture ? nameOf(byKey(P_.defaultPicture)) : t('readings.picture_none');
    const pictureText = !pictureItem ? t('readings.picture_none')
        : isAuto ? t('readings.picture_auto', { name: autoName })
        : nameOf(pictureItem);
    const pictureOptions = [
        { value: AUTO, label: t('readings.picture_auto', { name: autoName }) },
        ...P_.items.map(it => ({ value: it.key, label: nameOf(it) })),
        { value: NONE, label: t('readings.picture_none') },
    ];

    async function choosePicture(v) {
        const D_ = P_.defaultPicture ? byKey(P_.defaultPicture) : null;
        if (v === AUTO || v === P_.defaultPicture) {
            // Back to the catalog's answer: no choice under the picture, and
            // none moving the default out from it.
            if (choicePicture && choicePicture.key !== D_?.key) await place(choicePicture.key, null);
            if (D_?.chosen) await place(D_.key, null);
        } else if (v === NONE) {
            // Nothing there: what was there stays shown, as a chip.
            if (choicePicture && choicePicture.key !== D_?.key) await place(choicePicture.key, null);
            if (D_) await place(D_.key, PLACEMENT.CHIP);
        } else {
            await place(v, PLACEMENT.PICTURE);
        }
    }

    // ---- The list ---------------------------------------------------------
    const valueChip = it => {
        if (it.kind === 'level') {
            return it.level == null
                ? <span className="reading-tag font-sm">{t('calc.no_reading')}</span>
                : <span className="reading-tag font-sm" data-level={it.level}>{it.band_name}</span>;
        }
        const r = it.reading;
        return (
            <span className="reading-tag font-sm" data-level={r.band?.band_id != null ? r.band.level : undefined}
                  title={r.band?.name ?? undefined}>
                {readingValueText(r, settings) || t('calc.no_reading')}
            </span>
        );
    };

    const row = it => {
        const r      = it.reading;
        const isCalc = !!r?.calc_cid;
        const shown  = it.placement !== PLACEMENT.HIDDEN;
        const rangeable = canWearRange(r);
        return (
            <SwipeRow key={it.key} disabled={!isCalc || !Calc_.canDelete}
                      onDelete={isCalc ? () => Calc_.remove(r.calc_cid) : undefined}
                      className="drawer-item drawer-item--stack">
                <div className="row w-full">
                    <span className={`font-md grow${isCalc && Calc_.canRename ? ' pointer' : ''}`}
                          onClick={isCalc && Calc_.canRename ? () => Calc_.startRename(r) : undefined}>
                        {nameOf(it)}
                    </span>
                    {valueChip(it)}
                    {it.placement === PLACEMENT.PICTURE
                        ? <span className="font-sm dim shrink-0">{t('readings.under_picture')}</span>
                        : canPlace
                            ? (
                                <label className="toggle-switch" title={shown ? t('readings.shown') : t('readings.hidden')}>
                                    <input type="checkbox" checked={shown}
                                           onChange={e => setShown(it, e.target.checked)} />
                                    <span className="toggle-slider" />
                                </label>
                            )
                            : <span className="font-sm dim shrink-0">{shown ? t('readings.shown') : t('readings.hidden')}</span>}
                </div>
                {(rangeable || isCalc) && (
                    <div className="row wrap gap-sm">
                        {rangeable && (
                            <RangeLines reading={r} pick={Ranges_.pick} onPick={() => setSub('range')} />
                        )}
                        {/* The kind, only when the name does not already say it
                            — the default name IS the kind's words — and what
                            that kind means: the number alone does not say
                            whether small is good or bad. */}
                        {isCalc && r.name !== Calc_.kindLabel(r.kind) && (
                            <span className="font-sm dim">{Calc_.kindLabel(r.kind)}</span>
                        )}
                        {isCalc && (
                            <HelpButton title={Calc_.kindLabel(r.kind)}>
                                <HelpBody lead={t(`calc.info_${r.kind}`)} />
                            </HelpButton>
                        )}
                    </div>
                )}
            </SwipeRow>
        );
    };

    return (
        <>
            <BottomSheet open={isOpen && !sub && !Calc_.active} title={t('readings.title')}
                         onClose={onClose}>
                <div className="col">
                    {pictureSlot && P_.items.length > 0 && (
                        <div className={`drawer-item drawer-item--spread${canPlace ? ' pointer' : ''}`}
                             onClick={canPlace ? () => setSub('picture') : undefined}>
                            <span className="dim">{t('readings.under_picture')}</span>
                            <span className="row gap-xs">
                                <span className="font-md text-right">{pictureText}</span>
                                {canPlace && <ForwardIcon />}
                            </span>
                        </div>
                    )}
                    {pictureSlot && P_.items.length > 0 && <div className="drawer-divider" />}

                    {P_.items.length === 0 && <p className="detail-empty px-md">{t('readings.none')}</p>}
                    {P_.items.map(row)}

                    {Calc_.offerAdd && (
                        <div className="drawer-item pointer" onClick={Calc_.startAdd}>
                            <AddIcon />{t('readings.add_calc')}
                        </div>
                    )}
                    {Calc_.offerCombine && (
                        <div className="col gap-sm px-md py-sm">
                            <p className="font-md">
                                {t('calc.combine_lead', { kinds: Calc_.combineKinds.map(Calc_.kindLabel).join(', ') })}
                            </p>
                            <button className="btn btn-secondary" disabled={Calc_.busy} onClick={Calc_.combine}>
                                {Calc_.busy ? t('common.loading') : t('calc.combine_button')}
                            </button>
                        </div>
                    )}
                    {Calc_.error && <p className="detail-empty px-md">{Calc_.error}</p>}
                </div>
            </BottomSheet>

            <BottomSheet open={isOpen && sub === 'picture'} title={t('readings.under_picture')}
                         options={pictureOptions} value={pictureValue}
                         onSelect={choosePicture} onClose={() => setSub(null)} />

            {Ranges_.sheet}
            {Calc_.sheets}
        </>
    );
}
