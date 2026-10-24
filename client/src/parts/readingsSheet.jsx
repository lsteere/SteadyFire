// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// readingsSheet.jsx — every reading a service or kit could show, in one place
// ============================================================================
// Opened from the "Readings ›" row (ReadingsRow) in Service Settings on a
// service page, or Kit Settings on a kit page. This sheet lists EVERY reading
// the service could show (design/Ranges_Design.md §5.6):
//
//   · per reading — its value as its chip shows it, shown or hidden, and
//     "Range: X ›" for one that can wear a Range. The one thing the picture
//     depicts says where it is and has no switch here: it is under the
//     picture or nowhere, switched by UnderPictureRow on the settings card
//     beside the Image row (2026-10-21) — one control for one choice,
//   · per calculated reading — rename (tap its name), ⓘ, slide left to delete,
//   · "＋ Calculated reading…", and "combine into a kit" when only that can
//     make one.
//
// ★ APPLIED AT ONCE, like choosing a Range — there is nothing to Save. A
// choice equal to the default is stored as no choice at all, so a catalog
// change still reaches it.
//
// ★ ONE SHEET AT A TIME. The Range picker and the calculated-reading walk are
// sheets of their own; this one steps aside while one is open and comes back
// when it closes (bottomSheet.jsx chains badly when two are stacked —
// reference_bottomsheet_chaining).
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
//   <UnderPictureRow svc={…} send={send} showToast={showToast} />
//   <ReadingsRow svc={…} onOpen={() => setReadingsOpen(true)} />
//   <ReadingsSheet open={readingsOpen} onClose={() => setReadingsOpen(false)} svc={…} … />
// ============================================================================

import { useState, useEffect } from 'react';
import { COMMANDS, canRun } from '../../../shared/Shared.js';
import { PLACEMENT } from '../../../shared/Placements.js';
import BottomSheet from './bottomSheet.jsx';
import SwipeRow    from './swipeRow.jsx';
import HelpButton, { HelpBody, HelpItem } from './helpBody.jsx';
import { useRangePicker } from './rangePicker.jsx';
import { useCalcWalk }    from './calcWalk.jsx';
import { AddIcon, ForwardIcon, CalcIcon, ICON_SIZE_SM } from '../utils/Icons.jsx';
import { placements, pictureSubjectItem } from '../utils/placements.js';
import { readingLabel, canWearRange } from '../utils/attributes.js';
import { useMinuteTick } from '../hooks/useMinuteTick.js';
import { readingValueText, timeInStateText } from '../utils/display.js';
import { useT }    from '../context/I18nContext.jsx';
import { useUser } from '../context/UserContext.js';
import { useLabel } from '../context/LabelContext.jsx';

/**
 * Store where an item goes, at once — there is nothing to Save. A choice equal
 * to the default is stored as none, so a catalog change still reaches it.
 */
function usePlaceAt(svc, send, showToast) {
    const { t } = useT();
    return async (it, want) => {
        try {
            await send(COMMANDS.READING_SET_PLACEMENT, {
                host_cid: svc.endpoint_cid, item_key: it.key,
                placement: want === it.default ? null : want,
            });
        } catch (e) {
            showToast?.(e?.message || t('common.save_failed'));
        }
    };
}

/**
 * "Show headline attribute under image": the one switch for what the image
 * depicts (utils/placements.js `subject`), on its settings card beside the
 * Image row. On puts it under the image; off shows it nowhere. One label for
 * every subject (user decision, 2026-10-21) — even the worst level an
 * air-quality image follows once a Range is attached. Nothing when
 * the picture can show nothing — a custom layout, or a level picture with
 * neither a Range nor a rating of the device's own — or for someone who may
 * not choose.
 *
 * @param {object}   props
 * @param {?object}  props.svc          - the LIVE service (a kit's one service)
 * @param {boolean}  [props.pictureSlot]
 * @param {Function} props.send
 * @param {Function} [props.showToast]
 */
export function UnderPictureRow({ svc, pictureSlot = true, send, showToast }) {
    const { t }    = useT();
    const { user } = useUser();
    const placeAt  = usePlaceAt(svc, send, showToast);
    const it       = svc ? pictureSubjectItem(svc, { pictureSlot }) : null;
    if (!it || !canRun(user, COMMANDS.READING_SET_PLACEMENT)) return null;
    return (
        <label className="drawer-item drawer-item--spread">
            <span className="dim">{t('readings.show_under_image')}</span>
            <span className="toggle-switch">
                <input type="checkbox" checked={it.placement === PLACEMENT.PICTURE}
                       onChange={e => placeAt(it, e.target.checked ? PLACEMENT.PICTURE : PLACEMENT.HIDDEN)} />
                <span className="toggle-slider" />
            </span>
        </label>
    );
}

/**
 * The row a settings card opens the sheet from, saying what is there now on a
 * line of its own under the name, so it wraps on a phone: "9 available ·
 * 3 shown · 2 calculated · 4 with ranges". Calculated and ranged are left out
 * at zero — on a door sensor they would only be noise. The worst level is not
 * an attribute and is not counted (its switch is UnderPictureRow). Nothing
 * when the service has no reading to show.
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
    const attrs  = items.filter(it => it.kind !== 'level');
    const shown  = attrs.filter(it => it.placement !== PLACEMENT.HIDDEN).length;
    const calc   = attrs.filter(it => it.kind === 'reading' && it.reading.calc_cid).length;
    const ranged = attrs.filter(it => it.kind === 'reading' && it.reading.band).length;
    const parts  = [
        t('readings.summary_available', { count: attrs.length }),
        t('readings.summary_shown',     { count: shown }),
        ...(calc   > 0 ? [t('readings.summary_calc',   { count: calc })]   : []),
        ...(ranged > 0 ? [t('readings.summary_ranges', { count: ranged })] : []),
    ];
    return (
        <div className="drawer-item drawer-item--spread pointer" onClick={onOpen}>
            <span className="col">
                <span className="dim">{t('readings.title')}</span>
                <span className="font-sm dim">{parts.join(' · ')}</span>
            </span>
            <ForwardIcon />
        </div>
    );
}

/**
 * A reading's Range line: "Range: Indoor CO₂ ›", "Range: Left open ›". A Range
 * a GROUP puts on it says so — "(from All Door Sensors)" — and choosing one
 * here gives it its own, which wins. Shared by the Readings sheet and a
 * group's settings card.
 *
 * @param {object}    props
 * @param {object}    props.reading
 * @param {?Function} props.pick    - useRangePicker().pick; null: a read-only line
 * @param {Function}  [props.onPick] - before the picker opens (the sheet steps aside)
 */
export function RangeLines({ reading, pick, onPick }) {
    const { t }       = useT();
    const { fromCid } = useLabel();
    const held = reading.band;
    const name = held?.range_name
        ? held.group_cid
            ? `${held.range_name} (${t('range.from_group', { name: fromCid(held.group_cid).label })})`
            : held.range_name
        : t('range.none_chosen');
    // "Range:" dim, the Range's name in full — the name is what tells two
    // buttons apart.
    return pick
        ? <button className="btn btn-secondary font-sm" onClick={() => { onPick?.(); pick(reading); }}>
              <span className="dim">{t('range.label')}</span> {name} ›
          </button>
        : <span className="font-sm dim">{t('range.label')} {name}</span>;
}

/**
 * A group's Range lines, drawn straight on its settings card: the Ranges the
 * GROUP wears, which every member wears with it — including members added
 * later — unless a member has its own. No sheet of its own: a group has no
 * picture and no calculated readings, so all there is to show is the line for
 * the measurement every member shares, and it opens the Range picker.
 * `group.group_reading` is what all its members share (Device.js _groupReading).
 */
export function GroupRanges({ group, ranges, send, showToast, onOpenRangeEdit }) {
    const { t } = useT();
    const Ranges_ = useRangePicker({ ranges, send, showToast, onOpenRangeEdit });
    const r = group?.group_reading;
    const readings = r && canWearRange(r) ? [r] : [];
    if (readings.length === 0) return <p className="detail-empty px-md">{t('readings.group_none')}</p>;
    return (
        <>
            {readings.map(x => (
                <div key={x.value_cid} className="drawer-item drawer-item--stack">
                    <span className="font-md">{readingLabel(x, t)}</span>
                    <div className="row wrap gap-sm">
                        <RangeLines reading={x} pick={Ranges_.pick} />
                    </div>
                </div>
            ))}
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
    const [sub,    setSub]   = useState(null);   // 'range' — a sheet of its own is open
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

    const P_ = svc ? placements(svc, { pictureSlot }) : { items: [], picture: null, subject: null, defaultPicture: null };
    useMinuteTick(isOpen && P_.items.some(it => it.kind === 'time'));

    const placeAt  = usePlaceAt(svc, send, showToast);
    const setShown = (it, shown) => placeAt(it, shown ? PLACEMENT.CHIP : PLACEMENT.HIDDEN);

    const nameOf = it => it.kind === 'level' ? t('readings.level')
        : it.kind === 'time' ? t('readings.time_in_state')
        : (it.reading.member_name ?? readingLabel(it.reading, t));

    // ---- The list ---------------------------------------------------------
    const valueChip = it => {
        if (it.kind === 'level') {
            return it.level == null
                ? <span className="reading-tag font-sm">{t('calc.no_reading')}</span>
                : <span className="reading-tag font-sm" data-level={it.level}>{it.band_name}</span>;
        }
        const r = it.reading;
        if (it.kind === 'time') {
            return <span className="reading-tag font-sm">{timeInStateText(r, settings) || t('calc.no_reading')}</span>;
        }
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
        const rangeable = it.kind === 'reading' && canWearRange(r);
        return (
            <SwipeRow key={it.key} disabled={!isCalc || !Calc_.canDelete}
                      onDelete={isCalc ? () => Calc_.remove(r.calc_cid) : undefined}
                      className="drawer-item drawer-item--stack">
                <div className="row w-full">
                    {/* A calculated attribute wears the calculator, so it
                        reads as worked out, not reported. */}
                    <span className={`row gap-xs font-md grow${isCalc && Calc_.canRename ? ' pointer' : ''}`}
                          onClick={isCalc && Calc_.canRename ? () => Calc_.startRename(r) : undefined}>
                        {isCalc && <CalcIcon size={ICON_SIZE_SM} />}
                        {nameOf(it)}
                    </span>
                    {valueChip(it)}
                    {/* The picture's subject is switched on the settings card
                        (UnderPictureRow); here it only says where it is. */}
                    {it.key === P_.subject
                        ? <span className="font-sm dim shrink-0">
                              {it.placement === PLACEMENT.PICTURE ? t('readings.under_image') : t('readings.hidden')}
                          </span>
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
                         help={(
                             // Terms quote the sheet's own labels, so the help
                             // cannot name a control the sheet no longer has.
                             <HelpButton title={t('readings.title')}>
                                 <HelpBody lead={t('help.readings.lead')}>
                                     <HelpItem term={t('help.readings.value_term')} desc={t('help.readings.value')} />
                                     <HelpItem term={`${t('readings.shown')} / ${t('readings.hidden')}`} desc={t('help.readings.shown')} />
                                     <HelpItem term={t('readings.under_image')} desc={t('help.readings.under_image')} />
                                     <HelpItem term={`${t('range.label')} …`} desc={t('help.readings.range')} />
                                     <HelpItem term={<span className="row gap-xs"><CalcIcon size={ICON_SIZE_SM} />{t('help.readings.calc_term')}</span>}
                                               desc={t('help.readings.calc')} />
                                     <HelpItem term={t('readings.add_calc')} desc={t('help.readings.add_calc')} />
                                 </HelpBody>
                             </HelpButton>
                         )}
                         onClose={onClose}>
                <div className="col">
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

            {Ranges_.sheet}
            {Calc_.sheets}
        </>
    );
}
