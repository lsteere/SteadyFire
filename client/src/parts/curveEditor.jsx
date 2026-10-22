// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _curveEditor.jsx
// ============================================================================
// "Value that follows the clock" editor — a list of  From <time> → <value>  rows
// (a time-curve). Modeled on the Watch → When section: a section-header with a ＋,
// summary rows you tap to expand an inline editor-form (TimeSpecField + value),
// and swipe-to-delete. Rows are kept sorted by time of day for clarity (the
// server still resolves by "latest at or before now", wrapping past midnight, so
// order is cosmetic).
//
// Edits a plain rows array ([{ from:<TimeSpec>, value:<number> }]); onChange fires
// only when a row is committed (Done) or removed, never per gesture.
//
// The value is a BRIGHTNESS PERCENT, and it is the brightness slider off the
// service hero rather than a typed number — the same control, so a curve point
// is dialled and read the way a lamp is. Hard-wired because a curve IS one
// (value_type 'level_percent'); a second value type is what would make the
// control a choice, and there isn't one.
//
// Props:
//   rows        — [{ from, value }]
//   onChange    — (rows) => void
//   title       — section title
// ============================================================================

import { useState } from 'react';
import { newKey } from '../utils/helpers.js';
import { TimeSpecField } from './timeSpec.jsx';
import { specLabel, specValid, specMinutes } from './timeSpec.js';
import SwipeRow from './swipeRow.jsx';
import { AddIcon, CheckIcon, CancelIcon } from '../utils/Icons.jsx';
import { LevelValueSlider } from './levelSlider.jsx';
import { levelText } from '../utils/level.js';
import { useUser } from '../context/UserContext.js';
import { useT } from '../context/I18nContext.jsx';

// What a new row starts at. A slider has no empty state — wherever the track
// sits IS the value — so a row being added has to open at a real brightness
// rather than at nothing, and full is the one a person drags DOWN from.
const _NEW_ROW_VALUE = 100;

// A row's React key, by object identity. Rows carry no id and are replaced
// only by the Add/Edit form, so the object IS the row. Position will not do: a
// swipe-delete fires after a cancel window, and a row keyed by index hands its
// pending delete to whichever row slides into the slot.
const _ROW_KEYS = new WeakMap();
function rowKey(r) {
    if (!_ROW_KEYS.has(r)) _ROW_KEYS.set(r, newKey('curve-row'));
    return _ROW_KEYS.get(r);
}

export default function CurveEditor({ rows = [], onChange, title }) {
    const { t } = useT();
    const { settings } = useUser();
    const [form, setForm] = useState(null); // { mode:'add'|'edit', index?, from, value }

    // Always present rows in time order; commits store them sorted too, so the
    // displayed index always matches the stored row.
    const byTime = (a, b) => specMinutes(a.from) - specMinutes(b.from);
    const sortedRows = [...rows].sort(byTime);
    const commit = next => onChange([...next].sort(byTime));

    const valid = form && specValid(form.from) && form.value != null && !isNaN(form.value);

    function openAdd()   { setForm({ mode: 'add', from: { type: 'fixed', time: '' }, value: _NEW_ROW_VALUE }); }
    function openEdit(i) { setForm({ mode: 'edit', index: i, from: sortedRows[i].from, value: sortedRows[i].value }); }
    function cancel()    { setForm(null); }
    function save() {
        if (!valid) return;
        const entry = { from: form.from, value: form.value };
        commit(form.mode === 'edit'
            ? sortedRows.map((r, i) => (i === form.index ? entry : r))
            : [...sortedRows, entry]);
        setForm(null);
    }
    function remove(r) {
        commit(sortedRows.filter(x => x !== r));
    }

    function rowSummary(r) {
        const time = specValid(r.from) ? specLabel(r.from, settings, t) : t('curve.pick_time');
        return `${time} → ${levelText(r.value)}`;
    }

    function renderForm() {
        return (
            <div className="editor-form">
                <div className="field">
                    <label className="font-sm dim">{t('curve.from')}</label>
                    <TimeSpecField value={form.from} onChange={spec => setForm(f => ({ ...f, from: spec }))} settings={settings} />
                </div>
                {/* No label above it: the slider says "Brightness 45%" under
                    its own track, and a caption over one that repeats the word
                    and the unit is the same sentence twice. */}
                <div className="field">
                    <LevelValueSlider
                        value={form.value}
                        onChange={v => setForm(f => ({ ...f, value: v }))}
                    />
                </div>
                <div className="row-actions form-actions">
                    <button className="btn btn-icon" onClick={cancel} title={t('common.cancel')}><CancelIcon /></button>
                    <button className="btn btn-icon" onClick={save} disabled={!valid} title={t('common.done')}><CheckIcon /></button>
                </div>
            </div>
        );
    }

    return (
        <div className="separator-line">
            <div className="section-header">
                <div className="name font-lg dim">
                    {title}
                    {!form && (
                        <button className="btn btn-icon btn-icon--small ml-sm" onClick={openAdd} title={t('curve.add_time')}>
                            <AddIcon />
                        </button>
                    )}
                </div>
            </div>

            {sortedRows.length === 0 && !form && <p className="detail-empty">{t('curve.none')}</p>}

            {sortedRows.map((r, i) => {
                const editing = form?.mode === 'edit' && form.index === i;
                return (
                    <div key={rowKey(r)}>
                        <SwipeRow className="item-row item-row--compact" disabled={!!form} onDelete={() => remove(r)}>
                            <div className="item-header">
                                <span className="font-md flex-1 pointer"
                                    onClick={() => (editing ? cancel() : (!form && openEdit(i)))}>
                                    {rowSummary(r)}
                                </span>
                            </div>
                        </SwipeRow>
                        <div className={`drawer--inline${editing ? ' open' : ''}`}>
                            <div className="drawer-body">{editing && renderForm()}</div>
                        </div>
                    </div>
                );
            })}

            {form?.mode === 'add' && (
                <div className="drawer--inline open"><div className="drawer-body">{renderForm()}</div></div>
            )}

            {sortedRows.length > 1 && <p className="font-sm dim mt-sm">{t('curve.wrap_hint')}</p>}
        </div>
    );
}
