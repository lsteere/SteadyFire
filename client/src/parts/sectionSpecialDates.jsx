// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// sectionSpecialDates.jsx
// ============================================================================
// The Calendar's named dates, on System Settings' Scheduling & Reminders card:
// the holiday sets that drive the computed dates (App.Calendar), plus the
// server's own Special Dates (birthdays, anniversaries) that appear alongside
// holidays in the schedule editor's "Special date" picker and on everyone's
// Organizer.
//
// ★ It edits a DRAFT and sends nothing. The page's header Save keeps it
// (design/Save_Rules_Design.md): the sets ride in the one system.config.set
// patch, the dates go as one list (calendar.setCustom).
//
// The set catalog comes from the server (Calendar.listSets) — there is
// deliberately no copy of it here, so adding a set stays a one-file change on
// the server.

import { useState } from 'react';
import { SectionHeading } from './configComponents.jsx';
import Sheet from './sheet.jsx';
import SwipeRow    from './rowSwipe.jsx';
import DateFields  from './inputDates.jsx';
import { AddIcon, CancelIcon, CheckIcon } from '../utils/Icons.jsx';
import { useT } from '../context/I18nContext.jsx';

let _newKey = 0;

/** A draft row's identity: its cid once saved, a local key until then. */
export const dateKey = row => row.special_date_cid ?? row._key;

/**
 * @param {object}   props
 * @param {{code:string,label:string}[]} props.sets  - the catalog
 * @param {string[]} props.enabled                    - draft: enabled set codes
 * @param {Function} props.onEnabledChange            - (codes) → void
 * @param {object[]} props.custom                     - draft: the user's dates
 * @param {Function} props.onCustomChange             - (rows) → void
 * @param {object[]} props.holidays                   - computed, as last saved
 * @param {boolean}  props.setsDirty                  - the sets differ from what holidays shows
 */
export default function SpecialDatesSection({ sets, enabled, onEnabledChange, custom, onCustomChange, holidays, setsDirty }) {
    const { t } = useT();
    const [setsSheet,    setSetsSheet]    = useState(false);
    const [holidaysOpen, setHolidaysOpen] = useState(false);

    // The open add/edit drawer form (When-editor pattern). null = nothing open.
    const [form,      setForm]      = useState(null);
    const [formError, setFormError] = useState(null);

    function toggleSet(code) {
        onEnabledChange(enabled.includes(code) ? enabled.filter(c => c !== code) : [...enabled, code]);
    }

    function openAdd()  { setFormError(null); setForm({ mode: 'add', key: null, name: '', month: null, day: null, year: null }); }
    function openEdit(c) {
        setFormError(null);
        setForm({ mode: 'edit', key: dateKey(c), name: c.name, month: c.month, day: c.day, year: c.year ?? null });
    }
    function cancelForm() { setForm(null); setFormError(null); }

    // ✓ puts the date into the draft; the header Save keeps it.
    function confirmForm() {
        // Already numbers or null — DateFields parses, so a blank box arrives as
        // null and fails the range test below rather than as an unparsed string.
        const { month, day } = form;
        if (!form.name.trim() || !(month >= 1 && month <= 12) || !(day >= 1 && day <= 31)) {
            setFormError(t('specialdates.form_error'));
            return;
        }
        const fields = { name: form.name.trim(), month, day, year: form.year ?? null };
        onCustomChange(form.mode === 'edit'
            ? custom.map(c => dateKey(c) === form.key ? { ...c, ...fields } : c)
            : [...custom, { special_date_cid: null, _key: `new-${++_newKey}`, ...fields }]);
        setForm(null);
        setFormError(null);
    }

    function removeCustom(key) {
        onCustomChange(custom.filter(c => dateKey(c) !== key));
        if (form?.key === key) setForm(null);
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
                        value={form.name} onChange={e => setFormField({ name: e.target.value })}
                        onKeyDown={e => { if (e.key === 'Enter') confirmForm(); if (e.key === 'Escape') cancelForm(); }} />
                </div>
                <div className="field">
                    <label className="dim">{t('common.date')}</label>
                    <DateFields
                        month={form.month} day={form.day} year={form.year}
                        yearPlaceholder={t('specialdates.year')}
                        onChange={(field, value) => setFormField({ [field]: value })} />
                    <p className="font-sm dim mt-xs">{t('specialdates.year_hint')}</p>
                </div>
                {formError && <p className="status-error">{formError}</p>}
                <div className="row-actions form-actions">
                    <button className="btn btn-icon" title={t('common.cancel')} onClick={cancelForm}><CancelIcon /></button>
                    <button className="btn btn-icon" title={t('common.done')} onClick={confirmForm}><CheckIcon /></button>
                </div>
            </div>
        );
    }

    return (
        <>
            {/* Holidays: the sets, then the dates they give. Each section is
                opened by a line and a heading (user, 2026-11-23). */}
            <div className="drawer-divider" />
            <SectionHeading>{t('specialdates.holidays_heading')}</SectionHeading>
            <div className="drawer-item drawer-item--stack">
                <span>{t('specialdates.sets')}</span>
                <span className="font-sm dim">{t('specialdates.sets_hint')}</span>
                <button className="sheet-trigger mt-xs" onClick={() => setSetsSheet(true)}>
                    <span>{setsLabel}</span>
                    <span className="sheet-trigger-arrow">▾</span>
                </button>
            </div>

            {/* Computed holidays (read-only reference), folded: several sets on
                run to a few dozen rows. Computed by the server, so a change to
                the sets shows here once it is saved. */}
            {holidays.length > 0 && (<>
                <div className="drawer-item drawer-item--spread pointer" onClick={() => setHolidaysOpen(o => !o)}>
                    <span>{t('specialdates.set_holidays')}</span>
                    <span className="row gap-sm">
                        <span className="count-badge">{holidays.length}</span>
                        <span className="dim">{holidaysOpen ? '▾' : '›'}</span>
                    </span>
                </div>
                {holidaysOpen && (
                    <div className="px-lg pb-sm">
                        {setsDirty && <p className="font-sm dim mt-0 mb-xs">{t('specialdates.updates_on_save')}</p>}
                        {holidays.map(h => (
                            <div key={h.special_date_cid} className="font-sm py-xs px-0">
                                {h.name} <span className="dim">— {new Date(h.date).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span>
                                {/* A weekend holiday's weekday off (migration 5013). */}
                                {h.observed && (
                                    <span className="dim"> · {t('dates.observed', {
                                        when: new Date(h.observed).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }),
                                    })}</span>
                                )}
                                {/* Which set contributed it — only meaningful once
                                    more than one is on. */}
                                {enabled.length > 1 && (
                                    <span className="dim"> · {sets.find(s => s.code === h.set_code)?.label ?? h.set_code}</span>
                                )}
                            </div>
                        ))}
                    </div>
                )}
            </>)}

            {/* The server's own dates — Watch→When editor pattern */}
            <div className="drawer-divider" />
            <SectionHeading>
                {t('specialdates.your_dates')}
                <button className="btn btn-icon btn-icon--small" title={t('specialdates.add_date_title')}
                    onClick={openAdd}><AddIcon /></button>
            </SectionHeading>
            <div className="drawer-item drawer-item--stack">
                <span className="font-md dim">{t('specialdates.your_dates_hint')}</span>

                {custom.length === 0 && !form && <p className="detail-empty">{t('specialdates.none')}</p>}

                {custom.map(c => {
                    const key = dateKey(c);
                    const isEditing = form?.mode === 'edit' && form.key === key;
                    return (
                        <div key={key}>
                            <SwipeRow className="item-row item-row--compact" disabled={!!form}
                                onDelete={() => removeCustom(key)}>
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

            <Sheet
                open={setsSheet}
                title={t('specialdates.sets')}
                multiSelect
                options={sets.map(s => ({ value: s.code, label: s.label }))}
                values={enabled}
                onSelect={toggleSet}
                onClose={() => setSetsSheet(false)}
                showCancel={false}
            />
        </>
    );
}
