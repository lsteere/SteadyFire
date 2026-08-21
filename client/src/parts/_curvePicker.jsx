// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _curvePicker.jsx
// ============================================================================
// Reusable single-select picker for assigning one curve (by curve_cid) from the
// reusable App.Curve library to a service. Self-contained: fetches the curve
// list, owns the selection sheet (with a "None" option to clear) and the
// "＋ New curve…" round-trip (push the editor, auto-select the curve on
// return). Mirrors _scheduleAllowPicker.
//
// It owns the DATA, not the presentation. The assigned curve is drawn by the
// host through `renderRow`, so a curve reads as whatever a row reads like on
// that surface — on the behaviors lens it is the same name-and-glyph link row
// as a watch or a mode, rather than a picker-shaped row of its own. Nothing is
// drawn at all while unassigned, and the sheet is opened by the host, because
// what INVITES you to assign a curve is host business too (on the behaviors
// lens it is the card's ＋ picklist, alongside the other things that control
// the service).
//
// Props:
//   value                 selected curve_cid, or null
//   onChange(cid|null)    selection changed
//   send                  command sender
//   active                truthy when this surface is on top (drives reload +
//                         new-curve return detection)
//   open / onClose        selection sheet visibility — host-controlled
//   renderRow(curve)      draws the assigned curve; nothing is drawn while
//                         unassigned (or before the list resolves it)
//   onCreateCurve, newCurveId, onConsumeNewCurve
//                         optional "＋ New curve…" flow
// ============================================================================

import { useState, useEffect, useRef } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import BottomSheet, { newItemOption } from './_bottomSheet.jsx';
import { useT } from '../context/I18nContext.jsx';

const ADD_CURVE = '__add_curve__';
const NONE      = '__none__';

export default function CurvePicker({
    value = null,
    onChange,
    send,
    active,
    open = false,
    onClose,
    renderRow,
    onCreateCurve, newCurveId, onConsumeNewCurve,
}) {
    const { t } = useT();
    const [curves, setCurves]   = useState([]);
    const [awaiting, setAwaiting] = useState(false);
    const baselineRef = useRef(null);

    async function load() {
        try {
            const res = await send(COMMANDS.CURVE_GET_ALL);
            setCurves(res.curves || []);
        } catch { /* leave list empty */ }
    }

    // Load on mount and whenever this surface returns to the top (e.g. back from
    // the curve editor), so a freshly created curve shows up.
    useEffect(() => { if (active !== false) load(); }, [active]); // eslint-disable-line

    // Auto-select a curve created via "＋ New curve…" on return.
    useEffect(() => {
        if (!awaiting || active === false) return;
        if (newCurveId != null && newCurveId !== baselineRef.current) {
            onChange(newCurveId);
            onConsumeNewCurve?.();
        }
        setAwaiting(false);
    }, [awaiting, active, newCurveId]); // eslint-disable-line

    function handlePick(v) {
        if (v === ADD_CURVE) {
            baselineRef.current = newCurveId ?? null;
            setAwaiting(true);
            onClose?.();
            onCreateCurve?.();
            return;
        }
        onChange(v === NONE ? null : v);
        onClose?.();
    }

    const selectedCurve = value ? curves.find(c => c.curve_cid === value) : null;

    const options = [
        { value: NONE, label: t('curvepicker.none') },
        ...curves.map(c => ({ value: c.curve_cid, label: c.name })),
        ...newItemOption(ADD_CURVE, t('noun.curve'), !!onCreateCurve),
    ];

    return (
        <>
            {selectedCurve && renderRow?.(selectedCurve)}
            <BottomSheet open={open} title={t('curvepicker.title')} options={options}
                value={value ?? NONE} onSelect={handlePick} onClose={onClose} />
        </>
    );
}
