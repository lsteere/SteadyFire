// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// sheetHouseDates.jsx — "Show on Organizer"
// ============================================================================
// design/Dates_Design.md D9: each person chooses which house dates they see —
// the house's own special dates (birthdays, anniversaries) and the holidays of
// every set switched on — each with that person's own notice. Choosing one IS
// setting a notice for it (organizer_date_notice); "Don't show" clears it.
//
// The dates themselves are managed where they always were (Server Config's
// special dates, the holiday sets). This sheet only picks, and it opens from
// ONE place: Settings › Preferences › Holidays & special dates (user,
// 2026-11-12). It needs a
// connection: the choice is kept on the server, so it follows the person to
// every phone.
// ============================================================================

import { useState, useEffect } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { NOTICE_DAYS, houseOccurrence } from '../../../shared/DateRules.js';
import { useT } from '../context/I18nContext.jsx';
import { formatWallDate } from '../utils/display.js';
import { noticeText } from '../utils/dates.js';
import Sheet from './sheet.jsx';

const _DONT_SHOW = '__dont_show__';

export default function HouseDatesSheet({ open, send, connected, dateNotices, today, onSet, onClose }) {
    const { t } = useT();
    const [options, setOptions] = useState(null);     // null = loading
    const [failed,  setFailed]  = useState(false);
    const [picking, setPicking] = useState(null);     // the date whose notice is being chosen
    const [error,   setError]   = useState(null);

    useEffect(() => {
        if (!open) return;
        setError(null);
        if (!connected) { setFailed(true); return; }
        setFailed(false); setOptions(null);
        send(COMMANDS.ORGANIZER_GET_DATE_OPTIONS, {})
            .then(r => setOptions(r?.dates ?? []))
            .catch(() => setFailed(true));
    }, [open, connected]); // eslint-disable-line react-hooks/exhaustive-deps

    const mine = new Map((dateNotices?.notices ?? []).map(N_ => [N_.subject_cid, N_.notice_days]));

    // The house's own dates first, then each holiday set in its own group.
    const groups = [];
    for (const D_ of options ?? []) {
        const label = D_.set_code == null ? t('dates.house_own') : (D_.set_label || D_.set_code);
        let G_ = groups.find(g => g.label === label);
        if (!G_) { G_ = { label, rows: [] }; groups.push(G_); }
        G_.rows.push(D_);
    }

    async function choose(value) {
        const cid = picking.special_date_cid;
        setPicking(null);
        try {
            await onSet(cid, value === _DONT_SHOW ? null : value);
        } catch (e) {
            setError(e?.message || t('common.save_failed'));
        }
    }

    return (
        <>
        <Sheet open={open} title={t('dates.show_on_organizer')} onClose={onClose}>
            <div className="col gap-sm pt-sm px-lg pb-md">
                <span className="dim font-sm">{t('dates.house_hint')}</span>
                {failed && <p className="status-error">{t('dates.house_offline')}</p>}
                {!failed && options == null && <p className="dim">{t('common.loading')}</p>}
                {!failed && options?.length === 0 && <p className="dim">{t('dates.house_none')}</p>}
                {error && <p className="status-error">{error}</p>}
                {groups.map(G_ => (
                    <div key={G_.label} className="col gap-sm">
                        <span className="drawer-section-title">{G_.label}</span>
                        {G_.rows.map(D_ => {
                            const occ    = houseOccurrence(D_, today);
                            const notice = mine.get(D_.special_date_cid);
                            return (
                                <div key={D_.special_date_cid} className="list-row" onClick={() => setPicking(D_)}>
                                    <span className="col flex-1 min-w-0">
                                        <span>{D_.name}</span>
                                        {occ && <span className="dim font-sm">{formatWallDate(occ.start, today)}</span>}
                                    </span>
                                    <span className="dim font-sm">
                                        {notice == null ? t('dates.not_shown') : noticeText(notice, t)}
                                    </span>
                                </div>
                            );
                        })}
                    </div>
                ))}
            </div>
        </Sheet>
        <Sheet open={!!picking} title={picking?.name ?? ''}
               options={[
                   { value: _DONT_SHOW, label: t('dates.dont_show') },
                   ...NOTICE_DAYS.map(n => ({ value: n, label: noticeText(n, t) })),
               ]}
               value={picking ? (mine.get(picking.special_date_cid) ?? _DONT_SHOW) : null}
               onSelect={choose}
               onClose={() => setPicking(null)} />
        </>
    );
}
