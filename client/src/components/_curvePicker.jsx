// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _curvePicker.jsx
// ============================================================================
// Reusable single-select picker for assigning one curve (by curve_cid) from the
// reusable App.Curve library to a service. Self-contained: fetches the curve
// list, renders a sheet-trigger + BottomSheet (with a "None" option to clear),
// and handles the "＋ New curve…" round-trip (push the editor, auto-select the
// curve on return) when the host wires the create callbacks. Mirrors
// _schedulePicker.
//
// Props:
//   value                 selected curve_cid, or null
//   onChange(cid|null)    selection changed
//   send                  command sender
//   active                truthy when this surface is on top (drives reload +
//                         new-curve return detection)
//   label, placeholder    display text (label also titles the picker sheet)
//   asRow                 render as a compact "label … {selection} →" spread row
//                         (matching sibling settings rows) instead of the full
//                         field + preview; tapping opens the same selection sheet
//   onCreateCurve, newCurveId, onConsumeNewCurve
//                         optional "＋ New curve…" flow
// ============================================================================

import { useState, useEffect, useRef } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import BottomSheet, { newItemOption } from './_bottomSheet.jsx';
import { EditIcon, ForwardIcon } from '../utils/Icons.jsx';
import { specLabel } from './_timeSpec.jsx';
import { useUser } from '../context/UserContext.js';
import { useT } from '../context/I18nContext.jsx';

const ADD_CURVE = '__add_curve__';
const NONE      = '__none__';

export default function CurvePicker({
    value = null,
    onChange,
    send,
    active,
    label,
    asRow = false,
    placeholder,
    onCreateCurve, newCurveId, onConsumeNewCurve,
    onEditCurve,
}) {
    const { t } = useT();
    const { settings } = useUser();
    label       = label ?? t('curvepicker.default_label');
    placeholder = placeholder ?? t('curvepicker.none');
    const [curves, setCurves]     = useState([]);
    const [sheetOpen, setSheetOpen] = useState(false);
    const [awaiting,  setAwaiting]  = useState(false);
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
            setSheetOpen(false);
            onCreateCurve?.();
            return;
        }
        onChange(v === NONE ? null : v);
        setSheetOpen(false);
    }

    const nameOf = cid => curves.find(c => c.curve_cid === cid)?.name ?? cid;
    const selectedCurve = value ? curves.find(c => c.curve_cid === value) : null;

    function handleEdit() {
        const curve = curves.find(c => c.curve_cid === value);
        if (curve) onEditCurve?.(curve);
    }

    const options = [
        { value: NONE, label: t('curvepicker.none') },
        ...curves.map(c => ({ value: c.curve_cid, label: c.name })),
        ...newItemOption(ADD_CURVE, t('noun.curve'), !!onCreateCurve),
    ];

    // Compact spread row matching sibling settings rows (offline tier, user
    // override): title on the left, current selection + chevron on the right,
    // tap opens the same selection sheet. Shows an edit pencil for the selected
    // curve when onEditCurve is wired.
    if (asRow) {
        return (
            <>
                <div className="drawer-item drawer-item--spread" style={{ cursor: 'pointer' }} onClick={() => setSheetOpen(true)}>
                    <span style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', minWidth: 0 }}>
                        {/* Title, then the selected curve name, then its values —
                            stacked so the name reads as the card's subtitle. */}
                        <span className="dim">{label}</span>
                        <span className="font-lg dim" style={{ textDecoration: 'underline' }}>{value ? nameOf(value) : placeholder}</span>
                        {selectedCurve?.rows?.length > 0 && (
                            <span className="font-sm">
                                {selectedCurve.rows.map((r, i) => (
                                    <span key={i} style={{ display: 'block' }}>{specLabel(r.from, settings, t)} → {r.value}%</span>
                                ))}
                            </span>
                        )}
                    </span>
                    <span style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-8)' }}>
                        {value && onEditCurve && (
                            <button className="btn btn-icon" title={t('curvepicker.edit')}
                                onClick={e => { e.stopPropagation(); handleEdit(); }}><EditIcon /></button>
                        )}
                        <ForwardIcon />
                    </span>
                </div>
                <BottomSheet open={sheetOpen} title={label} options={options}
                    value={value ?? NONE} onSelect={handlePick} onClose={() => setSheetOpen(false)} />
            </>
        );
    }

    return (
        <div className="field">
            <label className="font-lg dim">{label}</label>
            <div style={{ display: 'flex', gap: 'var(--space-6)', alignItems: 'stretch' }}>
                <button className="sheet-trigger" style={{ flex: 1 }} onClick={() => setSheetOpen(true)}>
                    {value
                        ? <span>{nameOf(value)}</span>
                        : <span className="sheet-trigger-placeholder">{placeholder}</span>}
                    <span className="sheet-trigger-arrow">▾</span>
                </button>
                {value && onEditCurve && (
                    <button className="btn btn-icon" title={t('curvepicker.edit')} onClick={handleEdit}><EditIcon /></button>
                )}
            </div>

            {/* Read-only preview of the selected curve's rows, so the values are
                visible without opening the editor. */}
            {selectedCurve?.rows?.length > 0 && (
                <div className="font-sm dim" style={{ marginTop: 'var(--space-4)' }}>
                    {selectedCurve.rows.map((r, i) => (
                        <div key={i}>{specLabel(r.from, settings, t)} → {r.value}%</div>
                    ))}
                </div>
            )}

            <BottomSheet open={sheetOpen} title={label} options={options}
                value={value ?? NONE} onSelect={handlePick} onClose={() => setSheetOpen(false)} />
        </div>
    );
}
