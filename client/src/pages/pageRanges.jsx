// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageRanges.jsx
// ============================================================================
// The Range library: every Range in the house, each a card that opens its
// editor. A Range is a named set of bands over a reading — "Crawl space dew
// gap": Dry / Damp / Pipes sweating / Condensing — and it is put on a reading
// from that reading's device page.
//
// Reached from the hamburger menu only (navDestinations `bar: false`): Ranges
// are set up once and revisited rarely, and the bottom bar is for the places
// visited every day. Not a tab on Schedules either — a Range has nothing to do
// with time.
//
// The list itself is the App's (`ranges`, refreshed on RANGES_CHANGED), so this
// page and every reading's Range picker read one copy.
// ============================================================================

import { COMMANDS } from '../../../shared/Shared.js';
import Page        from '../parts/page.jsx';
import CardRange   from '../cards/cardRange.jsx';
import HelpButton, { HelpBody } from '../parts/helpBody.jsx';
import { useDeleteConfirm, ImpactList } from '../parts/editorFooter.jsx';
import { rangeSubject } from '../utils/attributes.js';
import { useT } from '../context/I18nContext.jsx';
import { useRangesOffer } from '../hooks/useFeature.js';

export default function RangesPage({ open, onClose, send, showToast, devices = [], ranges = [], onRangesChange, onOpenRangeEdit }) {
    const { t } = useT();
    // Off, no "+" — every Range here stays open, editable and copyable.
    const Ranges_ = useRangesOffer(ranges);

    const { requestDelete, confirmModal } = useDeleteConfirm({
        send,
        resolve:  range => ({ command: COMMANDS.RANGE_DELETE, idParams: { range_cid: range.range_cid } }),
        title:    t('range.delete_title'),
        onError:  showToast,
        onDeleted: range => onRangesChange?.(prev => prev.filter(r => r.range_cid !== range.range_cid)),
        renderImpacts: impacts => (
            <>
                <ImpactList heading={t('range.delete_worn_by')}
                            items={impacts.readings} keyOf={r => r.value_cid} />
                <ImpactList heading={t('range.delete_watches')}
                            items={impacts.watches} keyOf={w => w.watch_cid} />
            </>
        ),
    });

    return (
        <Page
            open={open}
            title={t('nav.ranges')}
            onClose={onClose}
            onAdd={Ranges_.create ? () => onOpenRangeEdit?.() : undefined}
            actions={
                <HelpButton title={t('nav.ranges')}>
                    <HelpBody lead={t('help.ranges.lead')} />
                </HelpButton>
            }
        >
            <main className="card-grid">
                {ranges.length === 0 && <p className="status-loading">{t('range.none')}</p>}
                {ranges.map(range => (
                    <div key={range.range_cid} className="card">
                        <CardRange
                            range={range}
                            measuresLabel={rangeSubject(range, devices, t)}
                            send={send}
                            onOpenEdit={r => onOpenRangeEdit?.({ range: r })}
                            onDelete={r => requestDelete(r)}
                            onDuplicate={copy => onRangesChange?.(prev => [...prev, copy])}
                        />
                    </div>
                ))}
            </main>
            {confirmModal}
        </Page>
    );
}
