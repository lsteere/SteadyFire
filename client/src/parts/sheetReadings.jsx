// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// sheetReadings.jsx — every reading a service or kit could show, in one place
// ============================================================================
// Opened from the "Readings ›" row (ReadingsRow) in Service Settings on a
// service page, or Kit Settings on a kit page. This sheet lists EVERY reading
// the service could show (design/Ranges_Design.md §5.6):
//
//   · per reading — its value as its chip shows it, shown or hidden, and
//     "Range: X ›" for one that can wear a Range,
//   · the headline — the one thing the picture depicts — first, wearing a
//     star: its switch puts it under the image or nowhere, never a chip
//     (2026-10-23; it was a switch of its own on the settings card), and a
//     second, "On cards", leaves it off the cards while the page keeps it,
//   · every other row in the order its chips show in, dragged by its handle
//     (the headline stays first — it is what the service is about, and the
//     catalog's, never a person's),
//   · per calculated reading — the service makes every one it can, by itself
//     (shared/Calc.js calcsFrom); tap its name to rename it, ⓘ,
//   · "combine into a kit" when only that can
//     make one.
//
// ★ APPLIED AT ONCE, like choosing a Range — there is nothing to Save. A
// choice equal to the default is stored as no choice at all, so a catalog
// change still reaches it.
//
// ★ ONE SHEET AT A TIME. The Range picker and the rename sheet are
// sheets of their own; this one steps aside while one is open and comes back
// when it closes (sheet.jsx chains badly when two are stacked —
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
//   <ReadingsRow svc={…} onOpen={() => setReadingsOpen(true)} />
//   <ReadingsSheet open={readingsOpen} onClose={() => setReadingsOpen(false)} svc={…} … />
// ============================================================================

import { useState, useEffect } from 'react';
import { COMMANDS, canRun } from '../../../shared/Shared.js';
import { PLACEMENT } from '../../../shared/Placements.js';
import Sheet from './sheet.jsx';
import HelpButton, { HelpBody, HelpItem } from './helpBody.jsx';
import { useRangePicker } from './pickerRange.jsx';
import { useCalcWalk }    from './calcWalk.jsx';
import { ForwardIcon, CalcIcon, StarFilledIcon, DragIcon, ICON_SIZE_SM } from '../utils/Icons.jsx';
import { useDragReorder } from '../hooks/useDragReorder.js';
import { placements } from '../utils/placements.js';
import { readingLabel, canWearRange } from '../utils/attributes.js';
import { readingValueText } from '../utils/display.js';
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
 * The row a settings card opens the sheet from, saying what is there now on a
 * line of its own under the name, so it wraps on a phone: "9 available ·
 * 3 shown · 2 calculated · 4 with ranges". Calculated and ranged are left out
 * at zero — on a door sensor they would only be noise. The worst level is not
 * an attribute and is not counted (its switch is the headline's). Nothing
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
 * @param {?object}  [props.calc]      - useCalcWalk's options, or null where there
 *                                       is nothing to combine (a kit); renaming
 *                                       works either way
 */
export default function ReadingsSheet({ open, onClose, svc, pictureSlot = true, ranges, send, showToast, onOpenRangeEdit, onOpenGroup, calc = null }) {
    const { t }              = useT();
    const { user, settings } = useUser();
    const [sub,    setSub]   = useState(null);   // 'range' — a sheet of its own is open
    const isOpen  = !!open;

    // Every open starts at the list, not inside a sheet left open last time.
    useEffect(() => { setSub(null); }, [open]);

    const canPlace = canRun(user, COMMANDS.READING_SET_PLACEMENT);
    const canOrder = canRun(user, COMMANDS.READING_SET_ORDER);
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

    const placeAt  = usePlaceAt(svc, send, showToast);
    // The headline's switch puts it under the image; every other one, a chip.
    const setShown = (it, shown) => placeAt(it, !shown ? PLACEMENT.HIDDEN
        : it.key === P_.subject ? PLACEMENT.PICTURE : PLACEMENT.CHIP);
    const shownWord = (it, shown) => !shown ? t('readings.hidden')
        : it.key === P_.subject ? t('readings.under_image') : t('readings.shown');
    // The headline's second switch: the cards too, or the page only.
    const setOnCards = (it, on) => placeAt(it, on ? PLACEMENT.PICTURE : PLACEMENT.PICTURE_PAGE);

    // The headline first: it is what the service is about. The rest in the
    // order their chips show in — held here from the drop until the server's
    // PLACEMENTS_CHANGED brings the same order back, so a row does not jump
    // home for a moment after it is let go.
    const headline = P_.items.find(it => it.key === P_.subject) ?? null;
    const served   = P_.items.filter(it => it !== headline);
    const [held, setHeld] = useState(null);
    const servedOrder = (svc?.placement_order ?? []).join('\n');
    useEffect(() => { setHeld(null); }, [servedOrder, svc?.endpoint_cid]);
    const others = held
        ? [...served].sort((a, b) => held.indexOf(a.key) - held.indexOf(b.key))
        : served;

    const drag = useDragReorder('reading-row', async (from, to) => {
        const keys = others.map(it => it.key);
        keys.splice(to, 0, ...keys.splice(from, 1));
        setHeld(keys);
        try {
            await send(COMMANDS.READING_SET_ORDER, { host_cid: svc.endpoint_cid, item_keys: keys });
        } catch (e) {
            setHeld(null);
            showToast?.(e?.message || t('common.save_failed'));
        }
    });
    const draggable = canOrder && others.length > 1;

    const nameOf = it => it.kind === 'level' ? t('readings.level')
        : (it.reading.member_name ?? readingLabel(it.reading, t));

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

    // `index` is the row's place among the draggable ones; the headline has none.
    const row = (it, index = null) => {
        const r      = it.reading;
        const isCalc = !!r?.calc_cid;
        const shown  = it.placement !== PLACEMENT.HIDDEN;
        const isHeadline = it === headline;
        const rangeable = it.kind === 'reading' && canWearRange(r) && Ranges_.shown;
        const onCards   = it.placement === PLACEMENT.PICTURE;
        return (
            <div key={it.key} className="drawer-item drawer-item--stack"
                 {...(index != null ? { 'data-reading-row': index, style: drag.getRowStyle(index) } : {})}>
                <div className="row w-full">
                    {/* A calculated attribute wears the calculator, so it
                        reads as worked out, not reported. */}
                    <span className={`row gap-xs font-md grow${isCalc && Calc_.canRename ? ' pointer' : ''}`}
                          onClick={isCalc && Calc_.canRename ? () => Calc_.startRename(r) : undefined}>
                        {it.key === P_.subject && <StarFilledIcon size={ICON_SIZE_SM} tone="accent-amber" />}
                        {isCalc && <CalcIcon size={ICON_SIZE_SM} />}
                        {nameOf(it)}
                    </span>
                    {valueChip(it)}
                    {canPlace
                        ? (
                            <label className="toggle-switch" title={shownWord(it, shown)}>
                                <input type="checkbox" checked={shown}
                                       onChange={e => setShown(it, e.target.checked)} />
                                <span className="toggle-slider" />
                            </label>
                        )
                        : <span className="font-sm dim shrink-0">{shownWord(it, shown)}</span>}
                    {index != null && draggable && (
                        <span className="btn btn-icon drag-handle" title={t('common.drag_reorder')}
                              onPointerDown={e => drag.onPointerDown(e, index)}
                              onPointerMove={drag.onPointerMove}
                              onPointerUp={drag.onPointerUp}
                              onPointerCancel={drag.onPointerCancel}><DragIcon /></span>
                    )}
                </div>
                {/* Only while it is under the image is there a card to leave
                    it off; otherwise the switch stays, greyed, to say so. */}
                {isHeadline && (
                    <div className="row w-full">
                        <span className="font-sm dim grow">{t('readings.on_cards')}</span>
                        {canPlace
                            ? (
                                <label className="toggle-switch" title={t('readings.on_cards')}>
                                    <input type="checkbox" checked={shown && onCards} disabled={!shown}
                                           onChange={e => setOnCards(it, e.target.checked)} />
                                    <span className="toggle-slider" />
                                </label>
                            )
                            : <span className="font-sm dim shrink-0">
                                  {shown && onCards ? t('readings.shown') : t('readings.hidden')}
                              </span>}
                    </div>
                )}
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
            </div>
        );
    };

    return (
        <>
            <Sheet open={isOpen && !sub && !Calc_.active} title={t('readings.title')}
                         help={(
                             // Terms quote the sheet's own labels, so the help
                             // cannot name a control the sheet no longer has.
                             <HelpButton title={t('readings.title')}>
                                 <HelpBody lead={t('help.readings.lead')}>
                                     <HelpItem term={t('help.readings.value_term')} desc={t('help.readings.value')} />
                                     <HelpItem term={`${t('readings.shown')} / ${t('readings.hidden')}`} desc={t('help.readings.shown')} />
                                     <HelpItem term={<span className="row gap-xs"><StarFilledIcon size={ICON_SIZE_SM} tone="accent-amber" />{t('readings.headline')}</span>}
                                               desc={t('help.readings.under_image')} />
                                     <HelpItem term={t('readings.on_cards')} desc={t('help.readings.on_cards')} />
                                     {canOrder && <HelpItem term={<span className="row gap-xs"><DragIcon size={ICON_SIZE_SM} />{t('common.drag_reorder')}</span>}
                                                            desc={t('help.readings.order')} />}
                                     {Ranges_.shown && <HelpItem term={`${t('range.label')} …`} desc={t('help.readings.range')} />}
                                     <HelpItem term={<span className="row gap-xs"><CalcIcon size={ICON_SIZE_SM} />{t('help.readings.calc_term')}</span>}
                                               desc={t('help.readings.calc')} />
                                 </HelpBody>
                             </HelpButton>
                         )}
                         onClose={onClose}>
                <div className="col">
                    {P_.items.length === 0 && <p className="detail-empty px-md">{t('readings.none')}</p>}
                    {headline && row(headline)}
                    {/* The headline is the catalog's and stays put; the line
                        marks where the rows a person can order begin. */}
                    {headline && others.length > 0 && <div className="drawer-divider" />}
                    {others.map((it, i) => row(it, i))}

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
            </Sheet>

            {Ranges_.sheet}
            {Calc_.sheets}
        </>
    );
}
