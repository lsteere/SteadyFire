// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageSpecialDates.jsx
// ============================================================================
// Admin for the Calendar's named dates: the region that drives the computed
// holiday set (App.Calendar), plus the user's own custom dates (birthdays,
// anniversaries) that appear alongside holidays in the schedule editor's
// "Special date" picker. Region writes via SYSTEM_CONFIG_SET (hot-reloaded
// server-side); custom dates via the CALENDAR_* commands.

import { useState, useEffect } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import Page          from './_page.jsx';
import BottomSheet   from './_bottomSheet.jsx';
import SwipeRow from './_swipeRow.jsx';
import { AddIcon, CancelIcon, SaveIcon } from '../utils/Icons.jsx';
import { useT } from '../context/I18nContext.jsx';

// Regions with a built-in computed holiday set (must match Calendar.js REGIONS).
const REGIONS = [
    { value: 'US', label: 'United States' },
];

export default function SpecialDatesPage({ open, onClose, send }) {
    const { t } = useT();
    const [region,    setRegion]    = useState(null);
    const [custom,    setCustom]    = useState([]);
    const [holidays,  setHolidays]  = useState([]);
    const [regionSheet, setRegionSheet] = useState(false);
    const [error,     setError]     = useState(null);

    // The open add/edit drawer form (When-editor pattern). null = nothing open.
    const [form,      setForm]      = useState(null);
    const [formError, setFormError] = useState(null);

    useEffect(() => { if (open) load(); }, [open]); // eslint-disable-line

    async function load() {
        setError(null);
        try {
            const res = await send(COMMANDS.CALENDAR_GET_ALL, {});
            setRegion(res.region ?? null);
            setCustom(res.custom || []);
            setHolidays((res.dates || []).filter(d => d.source === 'region'));
        } catch (e) { setError(e.message); }
    }

    async function chooseRegion(value) {
        setRegionSheet(false);
        try {
            await send(COMMANDS.SYSTEM_CONFIG_SET, { region: value });
            await load();
        } catch (e) { setError(e.message); }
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

    const regionLabel = REGIONS.find(r => r.value === region)?.label ?? (region || t('specialdates.none_region'));
    const dateLabel   = c => `${c.month}/${c.day}${c.year ? `/${c.year}` : ''}`;

    function setFormField(patch) { setForm(f => ({ ...f, ...patch })); }

    function renderForm() {
        return (
            <div className="editor-form">
                <h4 style={{ marginBottom: 'var(--space-6)' }}>{form.mode === 'add' ? t('specialdates.add_date') : t('specialdates.edit_date')}</h4>
                <div className="field">
                    <label className="dim">{t('common.name')}</label>
                    <input className="name-edit" placeholder={t('specialdates.name_placeholder')}
                        value={form.name} onChange={e => setFormField({ name: e.target.value })} />
                </div>
                <div className="field">
                    <label className="dim">{t('schededit.date')}</label>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-8)', flexWrap: 'wrap' }}>
                        <input className="name-edit" type="number" min="1" max="12" style={{ width: 70 }} placeholder="MM"
                            value={form.month} onChange={e => setFormField({ month: e.target.value })} />
                        <input className="name-edit" type="number" min="1" max="31" style={{ width: 70 }} placeholder="DD"
                            value={form.day} onChange={e => setFormField({ day: e.target.value })} />
                        <input className="name-edit" type="number" style={{ width: 90 }} placeholder={t('specialdates.year')}
                            value={form.year} onChange={e => setFormField({ year: e.target.value })} />
                    </div>
                    <p className="font-sm dim" style={{ marginTop: 'var(--space-4)' }}>{t('specialdates.year_hint')}</p>
                </div>
                {formError && <p className="status-error">{formError}</p>}
                <div className="form-actions">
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

                    {/* Region → computed holiday set */}
                    <div className="separator-line">
                        <div className="field">
                            <label className="font-lg dim">{t('specialdates.region')}</label>
                            <p className="font-sm dim" style={{ margin: 'var(--space-2) 0 var(--space-6)' }}>
                                {t('specialdates.region_hint')}
                            </p>
                            <button className="sheet-trigger" onClick={() => setRegionSheet(true)}>
                                <span>{regionLabel}</span>
                                <span className="sheet-trigger-arrow">▾</span>
                            </button>
                        </div>
                    </div>

                    {/* Custom named dates — Watch→When editor pattern */}
                    <div className="separator-line">
                        <div className="section-header">
                            <div className="name font-lg dim">
                                {t('specialdates.your_dates')}
                                <button className="btn btn-icon btn-icon--small" title={t('specialdates.add_date_title')}
                                    style={{ marginLeft: 'var(--space-6)' }} onClick={openAdd}><AddIcon /></button>
                            </div>
                        </div>

                        {custom.length === 0 && !form && <p className="detail-empty">{t('specialdates.none')}</p>}

                        {custom.map(c => {
                            const isEditing = form?.mode === 'edit' && form.holiday_id === c.holiday_id;
                            return (
                                <div key={c.holiday_id}>
                                    <SwipeRow className="item-row" disabled={!!form}
                                        onDelete={() => removeCustom(c.holiday_id)}>
                                        <div className="item-header">
                                            <span className="font-md" style={{ flex: 1, cursor: 'pointer' }}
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
                            <label className="font-lg dim">{t('specialdates.region_holidays', { region: regionLabel })}</label>
                            <div style={{ marginTop: 'var(--space-6)' }}>
                                {holidays.map(h => (
                                    <div key={h.name} className="font-sm" style={{ padding: 'var(--space-2) 0' }}>
                                        {h.name} <span className="dim">— {new Date(h.date).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {error && <p className="status-error">{error}</p>}
                </div>
            </main>

            <BottomSheet open={regionSheet} title={t('specialdates.region')} options={REGIONS}
                value={region ?? ''} onSelect={chooseRegion} onClose={() => setRegionSheet(false)} />
        </Page>
    );
}
