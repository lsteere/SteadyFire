// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pagePractice.jsx
// ============================================================================
// Practice the gestures: a row to delete, one to disable, a list to reorder and
// a button to hold, each finished by doing it. Reached from its Getting Started
// card on Home and from About's Help card.
//
// ★ THE APP'S OWN ROWS AND BUTTON, never drawings of them: SwipeRow,
// useDragReorder and useHoldToFire, with the server's own hold delays. So it
// feels exactly like the app, and cannot teach a gesture the app no longer has.
//
// ★ NOTHING HERE IS REAL. The samples live in this page's state, nothing is
// sent, and a deleted one comes back when asked for. The one thing kept is that the card on
// Home is finished with (useFinishCard).
//
// ★ IT ANSWERS THE USUAL MISTAKE — setting off before the hold landed, or a tap
// where a hold is needed — since that is all there is to get wrong.
//
// ★ A SAMPLE IS BOXED, AND THE INSTRUCTIONS CALL IT BY NAME. A plain row under
// plain instructions reads as one more line of them, and "the row" named nothing
// anybody could see.
//
// Props:
//   open    — whether the page is visible
//   onClose — called when the page is dismissed

import { useState, useEffect } from 'react';
import { SWIPE_CANCEL_SECONDS_DEFAULT, SWIPE_HOLD_MS_DEFAULT } from '../../../shared/Shared.js';
import Page              from '../parts/page.jsx';
import SectionHeader     from '../parts/sectionHeader.jsx';
import SwipeRow          from '../parts/rowSwipe.jsx';
import { CheckIcon, PowerIcon } from '../utils/Icons.jsx';
import { useT }          from '../context/I18nContext.jsx';
import { useUser }       from '../context/UserContext.js';
import { useDragReorder } from '../hooks/useDragReorder.js';
import { useHoldToFire, holdMsOf } from '../hooks/useHoldToFire.js';
import { useFinishCard } from '../hooks/useGettingStarted.js';

const STEPS = ['delete', 'disable', 'move', 'hold'];
// The box each sample is, without that class's margin above and below: the bands
// fill everything the row takes up, and would stand out past the box. (Not
// `margin`: SwipeRow sets marginLeft on a row resting open.)
const SAMPLE_BOX = { className: 'editor-form', style: { marginBlock: 0 } };
// The same box on a row that slides: its fill is what covers the bands.
const SAMPLE     = { ...SAMPLE_BOX, background: 'var(--bg)' };
// The bands keep to the box's corners (rowSwipe.module.css).
const SAMPLE_CORNERS = { '--swipe-radius': 'var(--radius)' };

/** One gesture: what to do, the sample to do it on, and how it is going. */
function Step({ title, body, note, done, says, children }) {
    const { t } = useT();
    return (
        <div className="card">
            <SectionHeader title={title}>
                {done && <span className="row gap-xs font-md shrink-0"><CheckIcon />{t('practice.done')}</span>}
            </SectionHeader>
            <span className="font-md">{body}</span>
            {note && <span className="font-md dim">{note}</span>}
            <div className="col gap-sm" style={SAMPLE_CORNERS}>{children}</div>
            {/* Below the sample, so an answer never moves what is being held. */}
            <div className="font-md" role="status">{says}</div>
        </div>
    );
}

export default function PracticePage({ open, onClose }) {
    const { t }        = useT();
    const { settings } = useUser();
    const finishCard   = useFinishCard();

    // At 0 the server has no hold: a row slides, or a button fires, on touch.
    const slidesOnTouch = (settings?.swipe_hold_ms ?? SWIPE_HOLD_MS_DEFAULT) === 0;
    const firesOnTouch  = holdMsOf(settings) === 0;
    const waits         = (settings?.swipe_cancel_seconds ?? SWIPE_CANCEL_SECONDS_DEFAULT) > 0;

    const [done, setDone] = useState({});
    const [says, setSays] = useState({});
    const say    = (step, text) => setSays(prev => ({ ...prev, [step]: text }));
    const finish = (step) => { setDone(prev => ({ ...prev, [step]: true })); say(step, null); };
    const unheld = (step) => () => say(step, t('practice.unheld'));

    const allDone = STEPS.every(step => done[step]);
    useEffect(() => { if (allDone) finishCard('practice'); }, [allDone, finishCard]);

    // ── Delete ──
    // Gone until the person brings it back: no timer knows how fast they read.
    const [gone, setGone] = useState(false);
    const onDelete = () => { finish('delete'); setGone(true); };

    // ── Disable ──
    const [enabled, setEnabled] = useState(true);

    // ── Move ──
    const [order, setOrder] = useState([1, 2, 3]);
    const drag = useDragReorder('practice-row', (from, to) => {
        setOrder(prev => {
            const next = [...prev];
            next.splice(to, 0, ...next.splice(from, 1));
            return next;
        });
        finish('move');
    });

    // ── Hold ──
    const [lit, setLit] = useState(false);
    const hold = useHoldToFire(
        () => { setLit(prev => !prev); finish('hold'); },
        { onTap: () => say('hold', t('practice.hold_tapped')) },
    );

    return (
        <Page open={open} title={t('practice.title')} onClose={onClose}>
            <main className="card-grid">
                <div className="card">
                    <span className="font-md">{t('practice.intro')}</span>
                </div>

                <Step title={t('practice.delete_title')} done={done.delete} says={says.delete}
                      body={t(slidesOnTouch ? 'practice.delete_body_touch' : 'practice.delete_body', { row: t('practice.delete_row') })}
                      note={waits && t('practice.delete_cancel')}>
                    {gone
                        ? (
                            <div className="row gap-sm wrap">
                                <span className="font-md grow">{t('practice.delete_gone', { row: t('practice.delete_row') })}</span>
                                <button className="btn btn-secondary font-md py-xs px-md" onClick={() => setGone(false)}>
                                    {t('practice.delete_back')}
                                </button>
                            </div>
                        )
                        : (
                            // Sliding it is the lesson, so Cancel finishes the step too.
                            <SwipeRow {...SAMPLE} onDelete={onDelete} onUnheld={unheld('delete')}
                                      onSlide={s => { if (s.pending) finish('delete'); }}>
                                <span className="font-md">{t('practice.delete_row')}</span>
                            </SwipeRow>
                        )}
                </Step>

                <Step title={t('practice.disable_title')} done={done.disable} says={says.disable}
                      body={t(slidesOnTouch ? 'practice.disable_body_touch' : 'practice.disable_body', { row: t('practice.disable_row') })}
                      note={t('practice.disable_note')}>
                    <SwipeRow {...SAMPLE} open={!enabled} onUnheld={unheld('disable')}
                              onDisable={enabled ? () => { setEnabled(false); say('disable', t('practice.disable_now_back')); } : undefined}
                              onEnable={enabled ? undefined : () => { setEnabled(true); finish('disable'); }}>
                        <span className="font-md">{t('practice.disable_row')}</span>
                    </SwipeRow>
                </Step>

                <Step title={t('practice.move_title')} done={done.move} says={says.move} 
                      body={t('practice.move_body', { row: t('practice.move_row_1') })}>
                    {order.map((n, i) => (
                        <div key={n} data-practice-row={i} style={drag.getRowStyle(i)}>
                            <SwipeRow {...SAMPLE} reorder={drag.reorderFor(i, order.length)} onUnheld={unheld('move')}>
                                <span className="font-md">{t(`practice.move_row_${n}`)}</span>
                            </SwipeRow>
                        </div>
                    ))}
                </Step>

                <Step title={t('practice.hold_title')} done={done.hold} says={says.hold}
                      body={t(firesOnTouch ? 'practice.hold_body_touch' : 'practice.hold_body', { row: t('practice.hold_row') })}>
                    <div {...SAMPLE_BOX}>
                        <div className="row gap-sm">
                            <span className="font-md grow">{t('practice.hold_row')}</span>
                            <span className="font-md">{lit ? t('practice.hold_on') : t('practice.hold_off')}</span>
                            <button className="btn btn-icon hold-btn" title={lit ? t('device.turn_off') : t('device.turn_on')} {...hold}>
                                <PowerIcon tone={lit ? 'accent-amber' : undefined} />
                            </button>
                        </div>
                    </div>
                </Step>

                {allDone && (
                    <div className="card">
                        <SectionHeader title={t('practice.all_done_title')} />
                        <span className="font-md">{t('practice.all_done_body')}</span>
                    </div>
                )}
            </main>
        </Page>
    );
}
