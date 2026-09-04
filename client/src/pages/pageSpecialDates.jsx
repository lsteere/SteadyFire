// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageSpecialDates.jsx
// ============================================================================
// Admin for the Calendar's named dates: the holiday sets that drive the
// computed dates (App.Calendar), plus the user's own custom dates (birthdays,
// anniversaries) that appear alongside holidays in the schedule editor's
// "Special date" picker. Sets write via SYSTEM_CONFIG_SET (hot-reloaded
// server-side); custom dates via the CALENDAR_* commands.
//
// Sets are opt-in and freely combinable, and the catalog comes from the server
// (Calendar.listSets) — there is deliberately no copy of it here, so adding a
// set stays a one-file change on the server.

import { useState, useEffect } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import Page          from '../parts/page.jsx';
import BottomSheet   from '../parts/bottomSheet.jsx';
import SwipeRow from '../parts/swipeRow.jsx';
import { AddIcon, CancelIcon, SaveIcon } from '../utils/Icons.jsx';
import { useT } from '../context/I18nContext.jsx';

export default function SpecialDatesPage({ open, onClose, send }) {
    const { t } = useT();
    const [sets,      setSets]      = useState([]);   // catalog: [{ code, label }]
    const [enabled,   setEnabled]   = useState([]);   // enabled codes
    const [custom,    setCustom]    = useState([]);
    const [holidays,  setHolidays]  = useState([]);
    const [setsSheet, setSetsSheet] = useState(false);
    const [error,     setError]     = useState(null);

    // The open add/edit drawer form (When-editor pattern). null = nothing open.
    const [form,      setForm]      = useState(null);
    const [formError, setFormError] = useState(null);

    useEffect(() => { if (open) load(); }, [open]); // eslint-disable-line

    async function load() {
        setError(null);
        try {
            const res = await send(COMMANDS.CALENDAR_GET_ALL, {});
            setSets(res.sets || []);
            setEnabled(res.holiday_sets || []);
            setCustom(res.custom || []);
            setHolidays((res.dates || []).filter(d => d.source === 'set'));
        } catch (e) { setError(e.message); }
    }

    // Sheet stays open across taps (multi-select) — each tap flips one set and
    // saves, so the holiday list below reflects the change immediately.
    async function toggleSet(code) {
        const next = enabled.includes(code)
            ? enabled.filter(c => c !== code)
            : [...enabled, code];
        setEnabled(next);                                  // optimistic
        try {
            await send(COMMANDS.SYSTEM_CONFIG_SET, { patch: { holiday_sets: next } });
            await load();
        } catch (e) { setError(e.message); await load(); }
    }

    function openAdd()  { setFormError(null); setForm({ mode: 'add', holiday_id: null, name: '', month: '', day: '', year: '' }); }
    function openEdit(c) {
        setFormError(null);
        setForm({ mode: 'edit', holiday_id: c.holiday_id, name: c.name, month: String(c.month), day: String(c.day), year: c.year ? String(c.year) : '' });
    }
    function cancelForm() { setForm(null); setFormError(null); }

    async function saveForm() {
        const month = parseInt(form.month, 10);
        const day   = parseInt(form.day, 10);
        if (!form.name.trim() || !(month >= 1 && month <= 12) || !(day >= 1 && day <= 31)) {
            setFormError(t('specialdates.form_error'));
            return;
        }
        const params = {
            name:  form.name.trim(),
            month, day,
            year:  form.year ? parseInt(form.year, 10) : null,
        };
        try {
            const res = form.mode === 'edit'
                ? await send(COMMANDS.CALENDAR_UPDATE_CUSTOM, { holiday_id: form.holiday_id, ...params })
                : await send(COMMANDS.CALENDAR_ADD_CUSTOM, params);
            setCustom(res.custom || []);
            setForm(null);
            setFormError(null);
        } catch (e) { setFormError(e.message); }
    }

    async function removeCustom(holiday_id) {
        try {
            const res = await send(COMMANDS.CALENDAR_DELETE_CUSTOM, { holiday_id });
            setCustom(res.custom || []);
            if (form?.holiday_id === holiday_id) setForm(null);
        } catch (e) { setError(e.message); }
    }

    // One set reads better by name than as a count; past that a count is the
    // only thing that fits the trigger.
    const setsLabel = enabled.length === 0
        ? t('specialdates.no_sets')
        : enabled.length === 1
            ? (sets.find(s => s.code === enabled[0])?.label ?? enabled[0])
            : t('specialdates.sets_selected', { count: enabled.length });

    const dateLabel = c => `${c.month}/${c.day}${c.year ? `/${c.year}` : ''}`;

    function setFormField(patch) { setForm(f => ({ ...f, ...patch })); }

    function renderForm() {
        return (
            <div className="editor-form">
                <h4 className="mb-sm">{form.mode === 'add' ? t('specialdates.add_date') : t('specialdates.edit_date')}</h4>
                <div className="field">
                    <label className="dim">{t('common.name')}</label>
                    <input className="name-edit" placeholder={t('specialdates.name_placeholder')}
                        value={form.name} onChange={e => setFormField({ name: e.target.value })} />
                </div>
                <div className="field">
                    <label className="dim">{t('common.date')}</label>
                    <div className="row wrap">
                        <input className="name-edit" type="number" min="1" max="12" style={{ width: 70 }} placeholder="MM"
                            value={form.month} onChange={e => setFormField({ month: e.target.value })} />
                        <input className="name-edit" type="number" min="1" max="31" style={{ width: 70 }} placeholder="DD"
                            value={form.day} onChange={e => setFormField({ day: e.target.value })} />
                        <input className="name-edit" type="number" style={{ width: 90 }} placeholder={t('specialdates.year')}
                            value={form.year} onChange={e => setFormField({ year: e.target.value })} />
                    </div>
                    <p className="font-sm dim mt-xs">{t('specialdates.year_hint')}</p>
                </div>
                {formError && <p className="status-error">{formError}</p>}
                <div className="row-actions form-actions">
                    <button className="btn btn-icon" title={t('common.cancel')} onClick={cancelForm}><CancelIcon /></button>
                    <button className="btn btn-icon" title={t('common.save')} onClick={saveForm}><SaveIcon /></button>
                </div>
            </div>
        );
    }

    return (
        <Page open={open} title={t('specialdates.title')} onClose={onClose}>
            <main className="card-grid">
                <div className="editor-content">

                    {/* Holiday sets → computed dates */}
                    <div className="separator-line">
                        <div className="field">
                            <label className="font-lg dim">{t('specialdates.sets')}</label>
                            <p className="font-sm dim mt-xs mx-0 mb-sm">
                                {t('specialdates.sets_hint')}
                            </p>
                            <button className="sheet-trigger" onClick={() => setSetsSheet(true)}>
                                <span>{setsLabel}</span>
                                <span className="sheet-trigger-arrow">▾</span>
                            </button>
                        </div>
                    </div>

                    {/* Custom named dates — Watch→When editor pattern */}
                    <div className="separator-line">
                        <div className="section-header">
                            <div className="name font-lg dim">
                                {t('specialdates.your_dates')}
                                <button className="btn btn-icon btn-icon--small ml-sm" title={t('specialdates.add_date_title')}
 onClick={openAdd}><AddIcon /></button>
                            </div>
                        </div>

                        {custom.length === 0 && !form && <p className="detail-empty">{t('specialdates.none')}</p>}

                        {custom.map(c => {
                            const isEditing = form?.mode === 'edit' && form.holiday_id === c.holiday_id;
                            return (
                                <div key={c.holiday_id}>
                                    <SwipeRow className="item-row item-row--compact" disabled={!!form}
                                        onDelete={() => removeCustom(c.holiday_id)}>
                                        <div className="item-header">
                                            <span className="font-md flex-1 pointer"
                                                onClick={() => isEditing ? cancelForm() : openEdit(c)}>
                                                {c.name} <span className="dim">— {dateLabel(c)}</span>
                                            </span>
                                        </div>
                                    </SwipeRow>
                                    <div className={`drawer--inline${isEditing ? ' open' : ''}`}>
                                        <div className="drawer-body">{isEditing && renderForm()}</div>
                                    </div>
                                </div>
                            );
                        })}

                        {form?.mode === 'add' && (
                            <div className="drawer--inline open">
                                <div className="drawer-body">{renderForm()}</div>
                            </div>
                        )}
                    </div>

                    {/* Computed holidays (read-only reference) */}
                    {holidays.length > 0 && (
                        <div className="separator-line">
                            <label className="font-lg dim">{t('specialdates.set_holidays')}</label>
                            <div className="mt-sm">
                                {holidays.map(h => (
                                    <div key={h.name} className="font-sm py-xs px-0">
                                        {h.name} <span className="dim">— {new Date(h.date).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span>
                                        {/* Which set contributed it — only meaningful once
                                            more than one is on. */}
                                        {enabled.length > 1 && (
                                            <span className="dim"> · {sets.find(s => s.code === h.set_code)?.label ?? h.set_code}</span>
                                        )}
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {error && <p className="status-error">{error}</p>}
                </div>
            </main>

            <BottomSheet
                open={setsSheet}
                title={t('specialdates.sets')}
                multiSelect
                options={sets.map(s => ({ value: s.code, label: s.label }))}
                values={enabled}
                onSelect={toggleSet}
                onClose={() => setSetsSheet(false)}
                showCancel={false}
            />
        </Page>
    );
}
