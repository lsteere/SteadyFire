// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// sheetSound.jsx — record, upload, name and file one of the server's sounds
// ============================================================================
// One sheet for both jobs: `sound` null is a NEW sound (record it or choose a
// file, hear it, name it, pick its heading); a sound is an EDIT of a house
// sound (its name and heading, and Delete). Opened from the Sounds page and
// from a Sound list's "＋ New sound…" row, so a sound made while writing a
// routine is chosen the moment it is saved.
//
// ★ THE MICROPHONE NEEDS HTTPS, and the app on the LAN is plain HTTP (an
// accepted risk — README). Over the relay or Tailscale the sheet records
// itself. Otherwise Android's file picker can still record — `capture` opens
// the phone's own recorder, and the clip comes back like an upload — and
// anything else says why it cannot, beside the file button that always works.
//
// Saving keeps something, so it is the floppy (Save rules): the press writes
// the sound to the server.
// ============================================================================

import { useState, useRef, useEffect } from 'react';
import Sheet from './sheet.jsx';
import { COMMANDS } from '../../../shared/Shared.js';
import { SOUND_HEADINGS } from '../../../shared/Audio.js';
import { isAndroid } from '../utils/helperApp.js';
import { prepareSound, SoundPrepError } from '../utils/soundPrep.js';
import { CancelIcon, SaveIcon, RunIcon, DeleteIcon } from '../utils/Icons.jsx';
import { useT } from '../context/I18nContext.jsx';

// How the person can record here — in the page, through the phone's own
// recorder, or not at all (with why).
function recordMode() {
    const can = typeof window !== 'undefined' && window.isSecureContext
        && !!navigator.mediaDevices?.getUserMedia && typeof window.MediaRecorder === 'function';
    if (can) return 'page';
    if (isAndroid()) return 'phone';
    return window.isSecureContext ? 'none' : 'needs_https';
}

/** "Dinner_is_ready.m4a" → "Dinner is ready": a first guess at the name. */
function nameFromFile(file_name) {
    const stem  = String(file_name ?? '').replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
    return stem ? stem.charAt(0).toUpperCase() + stem.slice(1) : '';
}

const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export default function SheetSound({ open, sound = null, maxSeconds = 30, send, showToast, onSaved, onDelete, onClose }) {
    const { t } = useT();
    const isNew = !sound;
    const [name,     setName]     = useState('');
    const [heading,  setHeading]  = useState('mine');
    const [headingOpen, setHeadingOpen] = useState(false);
    const [phase,    setPhase]    = useState('idle');     // idle | recording | preparing | ready
    const [elapsed,  setElapsed]  = useState(0);
    const [prepared, setPrepared] = useState(null);       // { base64, seconds, url }
    const [problem,  setProblem]  = useState(null);
    const [saving,   setSaving]   = useState(false);
    const recRef    = useRef(null);
    const fileRef   = useRef(null);
    const phoneRef  = useRef(null);
    const audioRef  = useRef(null);
    const mode = recordMode();

    // A fresh sheet every time it opens — never last time's recording.
    useEffect(() => {
        if (!open) return;
        setName(sound?.name ?? '');
        setHeading(sound?.heading ?? 'mine');
        setPhase('idle'); setElapsed(0); setPrepared(null); setProblem(null); setSaving(false);
    }, [open, sound?.sound_cid]); // eslint-disable-line react-hooks/exhaustive-deps

    // Nothing outlives the sheet: a microphone left open is a light on the
    // phone saying it is listening.
    useEffect(() => () => stopRecording(true), []); // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => { if (!open) stopRecording(true); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => () => { if (prepared?.url) URL.revokeObjectURL(prepared.url); }, [prepared?.url]);

    async function prepare(blob, file_name = null) {
        setPhase('preparing'); setProblem(null);
        try {
            const P_ = await prepareSound(blob, maxSeconds);
            setPrepared(P_);
            setPhase('ready');
            if (file_name && !name.trim()) setName(nameFromFile(file_name));
        } catch (err) {
            setPrepared(null);
            setPhase('idle');
            setProblem(err instanceof SoundPrepError
                ? t(`sounds.${err.code}`, err.vars)
                : t('common.error', { error: err?.message ?? '' }));
        }
    }

    async function startRecording() {
        setProblem(null);
        let stream;
        try {
            stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        } catch {
            setProblem(t('sounds.mic_denied'));
            return;
        }
        const chunks = [];
        const rec = new MediaRecorder(stream);
        rec.ondataavailable = e => { if (e.data?.size) chunks.push(e.data); };
        rec.onstop = () => {
            stream.getTracks().forEach(track => track.stop());
            if (!rec._discard) prepare(new Blob(chunks, { type: rec.mimeType || 'audio/webm' }));
        };
        const started = Date.now();
        // Stops itself at the limit, so a recording is never too long to keep.
        rec._timer = setInterval(() => {
            const s = (Date.now() - started) / 1000;
            setElapsed(s);
            if (s >= maxSeconds) stopRecording();
        }, 200);
        recRef.current = rec;
        rec.start();
        setElapsed(0);
        setPhase('recording');
    }

    function stopRecording(discard = false) {
        const rec = recRef.current;
        if (!rec) return;
        clearInterval(rec._timer);
        rec._discard = discard;
        recRef.current = null;
        if (rec.state !== 'inactive') rec.stop();
    }

    function chosen(e) {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (file) prepare(file, file.name);
    }

    function listen() {
        const url = prepared?.url;
        if (!url) return;
        audioRef.current?.pause();
        audioRef.current = new Audio(url);
        // A refusal is shown, not swallowed: a ▶ that does nothing says nothing.
        setProblem(null);
        audioRef.current.play()
            .catch(err => setProblem(t('common.error', { error: err?.message ?? '' })));
    }

    const canSave = !saving && name.trim() !== '' && (isNew ? phase === 'ready' : (name.trim() !== sound.name || heading !== sound.heading));

    async function save() {
        if (!canSave) return;
        setSaving(true);
        try {
            const r = isNew
                ? await send(COMMANDS.SOUND_ADD, { name: name.trim(), heading, wav_base64: prepared.base64 })
                : await send(COMMANDS.SOUND_UPDATE, { sound_cid: sound.sound_cid, name: name.trim(), heading });
            onSaved?.(r.sound);
            onClose?.();
        } catch (err) {
            showToast?.(t('common.error', { error: err?.message ?? '' }));
            setSaving(false);
        }
    }

    return (
        <>
        <Sheet open={open} title={isNew ? t('sounds.new_title') : t('sounds.edit_title')} onClose={onClose}
               showCancel={false}
               headerActions={<>
                   <button className="btn btn-icon" title={t('common.cancel')} onClick={onClose}><CancelIcon /></button>
                   <button className="btn btn-icon" title={t('common.save')} onClick={save} disabled={!canSave}><SaveIcon /></button>
               </>}>
            <div className="col gap-md pt-sm px-lg pb-md">
                {isNew && (
                    <div className="col gap-sm">
                        <div className="row wrap gap-sm">
                            {mode === 'page' && phase !== 'recording' && (
                                <button className="btn btn-primary" onClick={startRecording} disabled={phase === 'preparing'}>
                                    {t('sounds.record')}
                                </button>
                            )}
                            {phase === 'recording' && (
                                <button className="btn btn-primary" onClick={() => stopRecording()}>{t('sounds.stop')}</button>
                            )}
                            {mode === 'phone' && (
                                <button className="btn btn-primary" onClick={() => phoneRef.current?.click()} disabled={phase === 'preparing'}>
                                    {t('sounds.record')}
                                </button>
                            )}
                            <button className="btn btn-secondary" onClick={() => fileRef.current?.click()}
                                    disabled={phase === 'recording' || phase === 'preparing'}>
                                {t('sounds.upload')}
                            </button>
                            {phase === 'ready' && (
                                <button className="btn btn-icon" title={t('sounds.listen')} aria-label={t('sounds.listen')} onClick={listen}><RunIcon /></button>
                            )}
                        </div>
                        {phase === 'recording' && (
                            <p className="font-sm">{t('sounds.recording', { elapsed: clock(elapsed), max: clock(maxSeconds) })}</p>
                        )}
                        {phase === 'preparing' && <p className="font-sm dim">{t('sounds.preparing')}</p>}
                        {phase === 'ready' && <p className="font-sm dim">{t('sounds.ready', { seconds: prepared.seconds.toFixed(1) })}</p>}
                        {phase === 'idle' && !problem && (
                            <p className="font-sm dim">
                                {mode === 'needs_https' ? t('sounds.no_mic_http')
                                    : mode === 'none' ? t('sounds.no_mic')
                                    : t('sounds.how', { max: maxSeconds })}
                            </p>
                        )}
                        {problem && <p className="font-sm text-attention">{problem}</p>}
                        <input ref={fileRef} type="file" accept="audio/*" hidden onChange={chosen} />
                        <input ref={phoneRef} type="file" accept="audio/*" capture hidden onChange={chosen} />
                    </div>
                )}

                <div className="field">
                    <span className="dim font-sm">{t('sounds.name')}</span>
                    <input type="text" value={name} maxLength={60} placeholder={t('sounds.name_placeholder')}
                           onChange={e => setName(e.target.value)} />
                </div>

                <div className="field">
                    <span className="dim font-sm">{t('sounds.heading')}</span>
                    <button className="sheet-trigger" onClick={() => setHeadingOpen(true)}>
                        <span>{t(`option_group.${heading}`)}</span>
                        <span className="sheet-trigger-arrow">▾</span>
                    </button>
                </div>

                {!isNew && onDelete && (
                    <div className="row">
                        <button className="btn btn-secondary row-inline gap-sm" onClick={() => onDelete(sound)}>
                            <DeleteIcon />{t('common.delete')}
                        </button>
                    </div>
                )}
            </div>
        </Sheet>
        <Sheet open={headingOpen} title={t('sounds.heading')}
               options={SOUND_HEADINGS.map(key => ({ value: key, label: t(`option_group.${key}`) }))}
               value={heading}
               onSelect={v => { setHeading(v); setHeadingOpen(false); }}
               onClose={() => setHeadingOpen(false)} />
        </>
    );
}
