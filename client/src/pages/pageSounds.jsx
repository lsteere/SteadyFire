// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageSounds.jsx — every sound the speakers can play, and the server's own
// ============================================================================
// Reached from a speaker's page, under Behaviors, on any service that plays
// the library (`plays_sound_library`). One card per heading, in the order the
// Sound lists use. Every sound can be heard: ▶ plays it on the speaker the page
// was opened from, or the default speaker when it names none. The server's own sounds open to be renamed,
// filed under another heading, or deleted; the ones that ship cannot change.
// "+" records or uploads a new one (sheetSound.jsx).
//
// A delete nothing plays is confirmed; one something plays is refused, naming
// what does (App.Sound.remove) — the probe says so before any dialog opens.
// ============================================================================

import { useState, useEffect } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { TARGET } from '../../../shared/cid.js';
import Page from '../parts/page.jsx';
import CollapseCard from '../parts/cardCollapse.jsx';
import SheetSound from '../parts/sheetSound.jsx';
import { OptionMarks } from '../parts/inputArg.jsx';
import { useDeleteConfirm } from '../parts/editorFooter.jsx';
import { RunIcon } from '../utils/Icons.jsx';
import { useT } from '../context/I18nContext.jsx';

export default function SoundsPage({ open, onClose, send, showToast, speaker_cid = null }) {
    const { t } = useT();
    const [sounds,     setSounds]     = useState(null);
    const [maxSeconds, setMaxSeconds] = useState(30);
    const [editing,    setEditing]    = useState(undefined);   // undefined closed · null new · a sound

    function load() {
        send(COMMANDS.NOTIFICATION_SOUND_LIST)
            .then(r => { setSounds(r.sounds || []); if (r.max_seconds) setMaxSeconds(r.max_seconds); })
            .catch(() => setSounds([]));
    }
    useEffect(() => { if (open) load(); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

    const { requestDelete, confirmModal } = useDeleteConfirm({
        send,
        resolve:   sound => ({ command: COMMANDS.SOUND_DELETE, idParams: { sound_cid: sound.sound_cid } }),
        title:     t('sounds.delete_title'),
        onError:   showToast,
        onDeleted: () => { setEditing(undefined); load(); },
    });

    function sample(sound) {
        send(COMMANDS.NOTIFICATION_SOUND_SAMPLE, { target_cid: speaker_cid ?? TARGET.SPEAKER, args: { Sound: sound.sound_cid } })
            .catch(e => showToast?.(t('common.error', { error: e?.message ?? '' })));
    }

    // The list is already in heading order; group it without reordering.
    const Groups_ = [];
    for (const sound of sounds ?? []) {
        const last = Groups_[Groups_.length - 1];
        if (last?.heading === sound.heading) last.sounds.push(sound);
        else Groups_.push({ heading: sound.heading, label: sound.heading_label, sounds: [sound] });
    }
    const headingName = (G_) => {
        const key = `option_group.${G_.heading}`;
        return t(key) !== key ? t(key) : G_.label;
    };

    return (
        <Page open={open} title={t('sounds.title')} onClose={onClose} onAdd={() => setEditing(null)}>
            <main className="card-grid">
                {sounds === null && <p className="status-loading">{t('common.loading')}</p>}
                {Groups_.map(G_ => (
                    <CollapseCard key={G_.heading} title={headingName(G_)} defaultExpanded persistKey={`sounds.${G_.heading}`}
                                  summary={t('sounds.count', { count: G_.sounds.length })}>
                        {G_.sounds.map(sound => {
                            const mine = sound.source === 'house';
                            return (
                                <div key={sound.sound_cid} className="list-row" data-static={!mine || undefined}
                                     onClick={mine ? () => setEditing(sound) : undefined}>
                                    <span className="grow row-inline gap-xs">
                                        {sound.name}
                                        <OptionMarks o={{ loops: !!sound.is_loopable, missing: !!sound.is_missing }} t={t} />
                                    </span>
                                    {!sound.is_missing && (
                                        <button type="button" className="btn btn-icon btn-icon--small"
                                                title={t('routineedit.play_sample')} aria-label={t('routineedit.play_sample')}
                                                onClick={e => { e.stopPropagation(); sample(sound); }}><RunIcon /></button>
                                    )}
                                </div>
                            );
                        })}
                    </CollapseCard>
                ))}
            </main>
            <SheetSound open={editing !== undefined} sound={editing ?? null} maxSeconds={maxSeconds}
                        send={send} showToast={showToast}
                        onSaved={load} onDelete={sound => requestDelete(sound)}
                        onClose={() => setEditing(undefined)} />
            {confirmModal}
        </Page>
    );
}
