// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// sheetRange.jsx
// ============================================================================
// Tap a chip on a service or kit page and see the Range behind its shade: the
// bands in order, each with its level's shade, its span and how long a value
// must stay in it, and which one the value is in NOW. A view, never an editor
// — a Range is changed in Settings › Attributes or the Range library, and an
// Edit button here would be a second way in to that (the reason the chips'
// old tap-to-open was removed, 2026-10-16). Shown to anyone who can see the
// page: reading a Range needs only `read`.
//
// ★ EVERY chip opens it (user decision, 2026-11-11). A chip with no Range
// wears Good's white like a graded one, so only-some-chips-answer would be
// invisible; one with none says so.
//
// ★ ONLY WHERE A PAGE ASKS FOR IT. A page wraps itself in RangeViewProvider;
// a chip finds the opener with useRangeView() and is inert without one. A
// CARD's chip stays inert even inside a provider (a group page's member
// cards): tapping a card opens its page.
//
// The band in force is the SERVER's (reading.band), never worked out here —
// the client only draws. While Settle keeps the value in a band whose span it
// has left, the band says where it changes back (settleHolds) — else "Now" sits
// on a span the value above it is plainly not in. Span edges are shown in the unit the value is shown
// in, so a °C Range under a °F reading does not read as two different scales.
// ============================================================================

import { createContext, useContext, useState, useCallback } from 'react';
import { COMMANDS, canRun, formatDurationHMS } from '../../../shared/Shared.js';
import { sortedBands, convertRangeUnit, toRangeUnit, settleHolds } from '../../../shared/Ranges.js';
import Sheet from './sheet.jsx';
import { readingValueText, isTemperatureType, tempUnitLabel } from '../utils/display.js';
import { readingCid, readingLabel, readingDescriptor } from '../utils/attributes.js';
import { useT } from '../context/I18nContext.jsx';
import { useUser } from '../context/UserContext.js';
import { useLabel } from '../context/LabelContext.jsx';
import { useRangesOffer } from '../hooks/useFeature.js';

const RangeViewContext = createContext(null);

/**
 * Makes the chips inside it open their Range. `services` are the page's live
 * services, so an open sheet follows the value as it changes rather than
 * showing the one it was opened on.
 *
 * @param {object}   props
 * @param {object[]} props.ranges   - the App's Range list (bands included)
 * @param {object[]} props.services - the services whose chips are on the page
 */
export function RangeViewProvider({ ranges = [], services = [], children }) {
    const [opened, setOpened] = useState(null);   // the reading as tapped
    const [open,   setOpen]   = useState(false);
    const show = useCallback(reading => { setOpened(reading); setOpen(true); }, []);
    const cid  = opened ? readingCid(opened) : null;
    const live = cid && services
        .flatMap(svc => [...(svc?.primary_attrs || []), ...(svc?.calc_readings || [])])
        .find(r => readingCid(r) === cid);
    return (
        <RangeViewContext.Provider value={show}>
            {children}
            <RangeSheet open={open} reading={live || opened} ranges={ranges} onClose={() => setOpen(false)} />
        </RangeViewContext.Provider>
    );
}

/** The opener — `open(reading)` — or null where no page asked for one. */
export function useRangeView() {
    return useContext(RangeViewContext);
}

function RangeSheet({ open, reading: r, ranges, onClose }) {
    const { t }              = useT();
    const { user, settings } = useUser();
    const { fromCid }        = useLabel();
    const Offer_             = useRangesOffer(ranges);
    if (!r) return null;

    const held   = r.band;
    const Range_ = held ? ranges.find(R_ => R_.range_cid === held.range_cid) ?? null : null;
    const value  = readingValueText(r, settings) || t('calc.no_reading');
    const name   = readingLabel(r, t);

    // Edges in the unit the value is shown in: a temperature follows the
    // person's °F/°C, anything else is in the Range's own unit.
    const desc  = readingDescriptor(r);
    const temp  = isTemperatureType(desc.type) && !!Range_?.unit;
    const unit  = temp ? tempUnitLabel(settings) : (Range_?.unit ?? '');
    const edge  = v => {
        const n = temp ? convertRangeUnit(Number(v), desc, Range_.unit, unit) : Number(v);
        return Number.isFinite(n) ? n.toLocaleString(undefined, { maximumFractionDigits: 1 }) : '…';
    };
    const bands = Range_ ? sortedBands(Range_) : [];
    const holds = Range_ && r.value != null && r.value !== ''
        ? settleHolds(Range_, toRangeUnit(Number(r.value), desc, Range_.unit), held.band_id)
        : null;
    const span  = i => i === 0
        ? t('range.span_below',   { to: edge(bands[1]?.lower_bound), unit })
        : i === bands.length - 1
        ? t('range.span_above',   { from: edge(bands[i].lower_bound), unit })
        : t('range.span_between', { from: edge(bands[i].lower_bound), to: edge(bands[i + 1].lower_bound), unit });

    return (
        <Sheet open={open} title={held?.range_name ?? name} onClose={onClose}>
            <div className="col">
                {/* What is graded, by whom: "CO₂ · 1,240 ppm", and a Range a
                    group puts on it says so. */}
                <div className="drawer-item drawer-item--stack">
                    <span className="font-md">{name} · {value}</span>
                    {held?.group_cid && (
                        <span className="font-sm dim">{t('range.from_group', { name: fromCid(held.group_cid).label })}</span>
                    )}
                    {Range_?.description && <span className="font-sm dim">{Range_.description}</span>}
                </div>

                {!held && (
                    <div className="drawer-item drawer-item--stack">
                        <span className="font-md">{t('range.view_none')}</span>
                        {Offer_.shown && canRun(user, COMMANDS.RANGE_ATTACH) && (
                            <span className="font-sm dim">{t('range.view_none_hint')}</span>
                        )}
                    </div>
                )}

                {held && held.band_id == null && (
                    <div className="drawer-item"><span className="font-md">{t('range.view_no_band')}</span></div>
                )}

                {/* The band in force is marked in WORDS ("Now"), never by its
                    shade alone. */}
                {bands.map((b, i) => {
                    const now = b.band_id === held?.band_id;
                    return (
                        <div key={b.band_id} className="drawer-item drawer-item--stack">
                            <div className="row w-full gap-sm">
                                <span className="reading-tag font-sm shrink-0" data-level={b.level}>{b.name}</span>
                                <span className="font-md grow">{span(i)}</span>
                                {now && <span className="font-md shrink-0">{t('range.view_now')}</span>}
                            </div>
                            {now && holds && (
                                <span className="font-sm dim">
                                    {t(holds.rising ? 'range.view_back_at' : 'range.view_back_below',
                                       { name: holds.band.name, at: edge(holds.at), unit })}
                                </span>
                            )}
                            {b.dwell_seconds > 0 && (
                                <span className="font-sm dim">{t('range.dwell_label')} {formatDurationHMS(b.dwell_seconds)}</span>
                            )}
                        </div>
                    );
                })}
            </div>
        </Sheet>
    );
}
