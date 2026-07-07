// ============================================================================
// pageCurveEdit.jsx
// ============================================================================
// Full-screen editor for one Curve (a reusable "value that follows the clock").
// A curve is a name + ordered rows of { from:<TimeSpec>, value:0-100 percent }.
// The row editing reuses _curveEditor; this page just wraps it with a name field
// and the save round-trip. Values are percent (device-neutral); 0% = off is a
// consumer policy, so it's an allowed value here.
// ============================================================================

import { useState } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { SaveIcon } from '../utils/Icons.jsx';
import Page        from './_page.jsx';
import NameInput   from './_nameInput.jsx';
import CurveEditor from './_curveEditor.jsx';
import { specValid } from './_timeSpec.jsx';
import { useT }    from '../context/I18nContext.jsx';

export default function CurveEditPage({ open, initialCurve = null, send, onSaved, onClose }) {
    const { t }     = useT();
    const isNew     = !initialCurve?.curve_cid;
    const curve_cid = initialCurve?.curve_cid ?? null;

    const [nameValue, setNameValue] = useState(initialCurve?.name ?? '');
    const [rows,      setRows]      = useState(initialCurve?.rows ?? []);
    const [saving,    setSaving]    = useState(false);
    const [saveError, setSaveError] = useState(null);

    async function handleSave() {
        if (!nameValue.trim()) { setSaveError(t('curveedit.need_name')); return; }
        if (!rows.length)      { setSaveError(t('curveedit.need_row'));  return; }
        for (const r of rows) {
            if (!specValid(r.from)) { setSaveError(t('curveedit.finish_rows')); return; }
            if (typeof r.value !== 'number' || r.value < 0 || r.value > 100) {
                setSaveError(t('curveedit.bad_value')); return;
            }
        }

        setSaving(true);
        setSaveError(null);
        const params = { name: nameValue.trim(), rows, value_type: 'level_percent' };
        try {
            const res = isNew
                ? await send(COMMANDS.CURVE_CREATE, params)
                : await send(COMMANDS.CURVE_UPDATE, { curve_cid, ...params });
            onSaved?.(res.curve);
            onClose();
        } catch (e) {
            setSaveError(e.message || t('common.save_failed'));
        } finally {
            setSaving(false);
        }
    }

    return (
        <Page open={open} title={isNew ? t('curveedit.title_new') : t('curveedit.title_edit')} onClose={onClose}>
            <main className="card-grid">
                <div className="editor-content">

                    <div className="separator-line">
                        <div className="field">
                            <label className="font-sm dim">{t('curveedit.name_label')}</label>
                            <NameInput value={nameValue} onChange={setNameValue} placeholder={t('curveedit.name_placeholder')} />
                        </div>
                    </div>

                    <div className="separator-line">
                        <div className="drawer-item" style={{ color: 'var(--text-muted)', fontSize: '0.85rem', whiteSpace: 'normal' }}>
                            {t('curveedit.hint')}
                        </div>
                        <CurveEditor
                            rows={rows}
                            onChange={setRows}
                            title={t('curve.times')}
                            valueLabel={t('curveedit.value_label')}
                            min={0} max={100} step={1}
                            formatValue={v => `${v}%`}
                        />
                    </div>

                    {saveError && <p className="status-error">{saveError}</p>}

                    <div className="separator-line">
                        <button className="btn btn-primary font-md" title={t('common.save')} onClick={handleSave} disabled={saving}>
                            {saving ? '…' : <SaveIcon />} {t('common.save')}
                        </button>
                    </div>
                </div>
            </main>
        </Page>
    );
}
