// ============================================================================
// pageCurves.jsx
// ============================================================================
// The reusable Curve library: named "value that follows the clock" definitions
// (brightness by time of day, etc.) that any level-controllable service can be
// assigned. Each card opens its own full-screen editor; "+ New" creates one.
// Mirrors pageSchedules (the time-predicate library) for the value space.

import { useState, useEffect } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import Page         from './_page.jsx';
import CardCurve    from './cardCurve.jsx';
import ModalConfirm from './_modalConfirm.jsx';
import { useT }     from '../context/I18nContext.jsx';

export default function CurvesPage({ open, active = true, send, onClose, onOpenCurveEdit }) {
    const { t } = useT();
    const [curves,      setCurves]      = useState([]);
    const [listLoading, setListLoading] = useState(false);
    const [listError,   setListError]   = useState(null);

    const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
    const [deleteImpacts,     setDeleteImpacts]     = useState({});
    const [deleteTarget,      setDeleteTarget]      = useState(null);
    const [deleteProbing,     setDeleteProbing]     = useState(false);

    // Reload whenever this page becomes the active top pane (initial open +
    // return from editor). The page stays mounted while covered so the nav
    // slide transition has both panes to animate.
    useEffect(() => { if (active) loadCurves(); }, [active]); // eslint-disable-line

    async function loadCurves() {
        setListLoading(true);
        setListError(null);
        try {
            const result = await send(COMMANDS.CURVE_GET_ALL);
            setCurves(result.curves || []);
        } catch (e) {
            setListError(e.message);
        } finally {
            setListLoading(false);
        }
    }

    async function probeDelete(curve) {
        if (deleteProbing) return;
        setDeleteTarget(curve);
        setDeleteProbing(true);
        try {
            const result = await send(COMMANDS.CURVE_DELETE, { curve_cid: curve.curve_cid, force: false });
            setDeleteImpacts(result);
        } catch {
            setDeleteImpacts({});
        } finally {
            setDeleteProbing(false);
            setDeleteConfirmOpen(true);
        }
    }

    async function handleDeleteConfirm() {
        setDeleteConfirmOpen(false);
        try {
            await send(COMMANDS.CURVE_DELETE, { curve_cid: deleteTarget.curve_cid, force: true });
            setCurves(prev => prev.filter(c => c.curve_cid !== deleteTarget.curve_cid));
        } catch {}
        setDeleteTarget(null);
    }

    function renderCurves() {
        if (listLoading && curves.length === 0) return <p className="status-loading">{t('common.loading')}</p>;
        if (listError)              return <p className="status-error">{listError}</p>;
        if (curves.length === 0)    return <p className="status-loading">{t('curves.none')}</p>;

        return curves.map(curve => {
            const key = curve._local_key ?? curve.curve_cid;
            return (
                <CardCurve
                    key={key}
                    curve={curve}
                    send={send}
                    onOpenEdit={c => onOpenCurveEdit({ curve: c })}
                    onDelete={() => probeDelete(curve)}
                    onDuplicate={dup => setCurves(prev => [...prev, dup])}
                />
            );
        });
    }

    return (
        <Page open={open} title={t('nav.curves')} onClose={onClose} onAdd={() => onOpenCurveEdit(null)}>
            <main className="card-grid">
                <div className="grid-section-header font-lg">
                    <span className="font-sm dim" style={{ display: 'block', fontWeight: 'normal' }}>{t('curves.hint')}</span>
                </div>
                {renderCurves()}
            </main>

            <ModalConfirm
                open={deleteConfirmOpen}
                title={t('curves.delete_title')}
                body={(
                    <>
                        <p>{t('common.delete_q1')}<strong>{deleteTarget?.name}</strong>{t('common.delete_q2')}</p>
                        {deleteImpacts.services?.length > 0 && (
                            <div style={{ marginTop: '0.75rem', fontSize: '0.875rem', color: 'var(--text-muted)' }}>
                                <p><strong>{t('curves.used_by')}</strong></p>
                                <p>{t('curves.used_by_count', { count: deleteImpacts.services.length })}</p>
                            </div>
                        )}
                    </>
                )}
                confirmLabel={t('common.delete')}
                danger={true}
                onConfirm={handleDeleteConfirm}
                onCancel={() => { setDeleteConfirmOpen(false); setDeleteTarget(null); }}
            />
        </Page>
    );
}
