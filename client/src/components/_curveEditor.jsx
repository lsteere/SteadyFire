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
// only when a row is committed (Done) or removed, never per keystroke.
//
// Props:
//   rows        — [{ from, value }]
//   onChange    — (rows) => void
//   title       — section title
//   valueLabel  — label for the value field (e.g. "Level (0–254)")
//   min/max/step — value bounds (default 0–254 for raw Matter level)
//   toInput     — stored value → number shown in the input (default identity)
//   fromInput   — input string → stored value (default integer parse)
//   formatValue — stored value → row-summary text (default String)
// ============================================================================

import { useState } from 'react';
import { TimeSpecField, specLabel, specValid, specMinutes } from './_timeSpec.jsx';
import SwipeRow from './_swipeRow.jsx';
import { AddIcon, SaveIcon, CancelIcon } from '../utils/Icons.jsx';
import { useUser } from '../context/UserContext.js';
import { useT } from '../context/I18nContext.jsx';

const _defaultFromInput = s => (s === '' ? undefined : parseInt(s, 10));

export default function CurveEditor({
    rows = [], onChange, title, valueLabel, min = 0, max = 254, step = 1,
    toInput = v => v, fromInput = _defaultFromInput, formatValue = v => v ?? '—',
}) {
    const { t } = useT();
    const { settings } = useUser();
    const [form, setForm] = useState(null); // { mode:'add'|'edit', index?, from, value }

    // Always present rows in time order; commits store them sorted too, so the
    // displayed index always matches the stored row.
    const byTime = (a, b) => specMinutes(a.from) - specMinutes(b.from);
    const sortedRows = [...rows].sort(byTime);
    const commit = next => onChange([...next].sort(byTime));

    const valid = form && specValid(form.from) && form.value != null && !isNaN(form.value);

    function openAdd()   { setForm({ mode: 'add', from: { type: 'fixed', time: '' }, value: undefined }); }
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
    function remove(i) {
        commit(sortedRows.filter((_, idx) => idx !== i));
        if (form?.mode === 'edit' && form.index === i) setForm(null);
    }

    function rowSummary(r) {
        const time = specValid(r.from) ? specLabel(r.from, settings, t) : t('curve.pick_time');
        return `${time} → ${formatValue(r.value)}`;
    }

    function renderForm() {
        return (
            <div className="editor-form">
                <div className="field">
                    <label className="font-sm dim">{t('curve.from')}</label>
                    <TimeSpecField value={form.from} onChange={spec => setForm(f => ({ ...f, from: spec }))} settings={settings} />
                </div>
                <div className="field">
                    <label className="font-sm dim">{valueLabel ?? t('curve.value')}</label>
                    <input type="number" min={min} max={max} step={step}
                        value={form.value == null ? '' : toInput(form.value)}
                        onChange={e => setForm(f => ({ ...f, value: fromInput(e.target.value) }))} />
                </div>
                <div className="form-actions">
                    <button className="btn btn-icon" onClick={cancel} title={t('common.cancel')}><CancelIcon /></button>
                    <button className="btn btn-icon" onClick={save} disabled={!valid} title={t('common.done')}><SaveIcon /></button>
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
                        <button className="btn btn-icon btn-icon--small" onClick={openAdd} title={t('curve.add_time')} style={{ marginLeft: 'var(--space-6)' }}>
                            <AddIcon />
                        </button>
                    )}
                </div>
            </div>

            {sortedRows.length === 0 && !form && <p className="detail-empty">{t('curve.none')}</p>}

            {sortedRows.map((r, i) => {
                const editing = form?.mode === 'edit' && form.index === i;
                return (
                    <div key={i}>
                        <SwipeRow className="item-row" disabled={!!form} onDelete={() => remove(i)}>
                            <div className="item-header">
                                <span className="font-md" style={{ flex: 1, cursor: 'pointer' }}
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

            {sortedRows.length > 1 && <p className="font-sm dim" style={{ marginTop: 'var(--space-6)' }}>{t('curve.wrap_hint')}</p>}
        </div>
    );
}
