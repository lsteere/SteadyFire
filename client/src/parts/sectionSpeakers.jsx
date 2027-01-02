// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// sectionSpeakers.jsx
// ============================================================================
// System Settings' Speakers card: the speakers connected to the server, which
// one is the default, and how loud a sound plays when nothing says.
//
// ★ It edits a DRAFT. The page's header Save keeps it
// (design/Save_Rules_Design.md); what it sends itself only looks (the scan) or
// makes a sound (Test).
//
// ★ A row is plain content with one button, so it can be slid away. It once
// held the name field and every setting, and a slide cannot start on a control
// (useSwipeRow), so there was nowhere to start one. What is set per speaker is
// in the sheet a tap opens.
//
// ★ Every change goes through an UPDATER (prev => …). Two rows sliding away
// together commit in one pass, and a copy of the list taken at render would
// put the first one back.

import { useState, useEffect } from 'react';
import { COMMANDS } from '../../../shared/Shared.js';
import { DEFAULT_START_SILENCE_MS, MAX_START_SILENCE_MS, defaultOutput, outputId, outputName } from '../../../shared/Audio.js';
import { FieldInfo, SectionError } from './configComponents.jsx';
import Sheet       from './sheet.jsx';
import SwipeRow    from './rowSwipe.jsx';
import { CancelIcon, CheckIcon } from '../utils/Icons.jsx';
import { cardActivate } from '../utils/helpers.js';
import { useT } from '../context/I18nContext.jsx';

/** A typed warm-up as config.json holds it: a whole number, 0 for no pad. */
export const warmUpMs = typed => Math.max(0, Math.round(Number(typed)) || 0);

/**
 * @param {object}   props
 * @param {Function} props.send
 * @param {object[]} props.speakers          draft: config.audio_devices
 * @param {Function} props.setSpeakers       its state setter
 * @param {?string}  props.defaultId         draft: the one chosen, null = the first
 * @param {Function} props.setDefaultId      its state setter
 * @param {number}   props.volume            draft: config.default_volume
 * @param {Function} props.setVolume
 */
export default function SpeakersSection({ send, speakers, setSpeakers, defaultId, setDefaultId, volume, setVolume }) {
    const { t } = useT();

    const [form, setForm] = useState(null);   // the open speaker: { id, user_name, start_silence_ms }

    const [testingId, setTestingId] = useState(null);
    const [testError, setTestError] = useState(null);   // { id, message }

    const [scanning,  setScanning]  = useState(false);
    const [scanError, setScanError] = useState('');
    const [found,     setFound]     = useState([]);     // what the server can hear a speaker on
    const [scanOpen,  setScanOpen]  = useState(false);
    const [defaultOpen, setDefaultOpen] = useState(false);

    // id -> is it still plugged in. From the SERVER, which holds the one
    // membership test (LocalAdapter.isEndpointAvailable). Never merged into the
    // draft: that array is written to config.json as it stands.
    const [present, setPresent] = useState({});

    const default_id = outputId(defaultOutput(speakers, defaultId));
    const several    = speakers.length > 1;
    const open       = form && speakers.find(d => outputId(d) === form.id);

    // Answers both "what could I add" and "is what I have still there".
    async function readOutputs() {
        const result = await send(COMMANDS.SYSTEM_APLAY_ENUMERATE);
        setFound(result.devices || []);
        setPresent(Object.fromEntries((result.configured || []).map(c => [c.id, c.present !== false])));
    }

    // A missing speaker is worth knowing about without pressing anything.
    // Silent on error: a failed read must not mark every speaker missing.
    useEffect(() => { readOutputs().catch(() => {}); }, []); // eslint-disable-line react-hooks/exhaustive-deps

    async function scan() {
        setScanning(true);
        setScanError('');
        try {
            await readOutputs();
            setScanOpen(true);
        } catch (e) { setScanError(e.message || t('serverconfig.scan_failed')); }
        finally { setScanning(false); }
    }

    function add(alsa_device) {
        const Found_ = found.find(d => d.alsa_device === alsa_device);
        setScanOpen(false);
        if (!Found_) return;
        setSpeakers(prev => [...prev, {
            id:               alsa_device,
            name:             Found_.name,
            user_name:        Found_.name,
            alsa_device,
            start_silence_ms: DEFAULT_START_SILENCE_MS,
        }]);
    }

    // Removing the chosen default chooses nothing, which is the first speaker
    // left — not a speaker that is gone, which would be the default again the
    // day it was added back.
    function remove(id) {
        setSpeakers(prev => prev.filter(d => outputId(d) !== id));
        setDefaultId(prev => (prev === id ? null : prev));
        setForm(null);
    }

    // No sound named: this tests a SPEAKER, and the server plays its default
    // sound. Volume and warm-up are the draft's, so they can be judged by ear
    // before they are saved.
    async function test(Device_) {
        const id = outputId(Device_);
        setTestingId(id);
        setTestError(null);
        try {
            await send(COMMANDS.NOTIFICATION_TEST, {
                channel_type:     'audio',
                alsa_device:      Device_.alsa_device,
                start_silence_ms: warmUpMs(Device_.start_silence_ms),
                volume,
            });
        } catch (e) {
            setTestError({ id, message: e.message });
        } finally {
            setTestingId(null);
        }
    }

    // ✓ puts the sheet into the draft; the header Save keeps it. A blank name
    // is the hardware's (outputName).
    function confirmForm() {
        const { id, user_name, start_silence_ms } = form;
        setSpeakers(prev => prev.map(d => outputId(d) === id
            ? { ...d, user_name: user_name.trim(), start_silence_ms: warmUpMs(start_silence_ms) } : d));
        setForm(null);
    }

    const addable = found.filter(d => !speakers.some(s => s.alsa_device === d.alsa_device));

    return (
        <>
            <div className="drawer-item drawer-item--stack">
                {speakers.length === 0 && <p className="detail-empty">{t('serverconfig.no_speakers')}</p>}

                {speakers.map(d => {
                    const id = outputId(d);
                    return (
                        <div key={id} className="w-full">
                            <SwipeRow className="item-row item-row--compact pointer"
                                undoLabel="common.removing"
                                onDelete={() => remove(id)}
                                onClick={cardActivate(() => setForm({
                                    id, user_name: d.user_name ?? d.name ?? '', start_silence_ms: d.start_silence_ms ?? 0,
                                }))}>
                                <div className="item-header">
                                    <span className="col gap-xs grow">
                                        <span className="font-md">{outputName(d)}</span>
                                        {several && id === default_id && (
                                            <span className="font-sm dim">{t('serverconfig.is_default')}</span>
                                        )}
                                        {present[id] === false && (
                                            <span className="font-sm text-attention">⚠ {t('serverconfig.output_missing')}</span>
                                        )}
                                    </span>
                                    <button className="btn btn-secondary font-md py-xs px-md shrink-0"
                                        onClick={() => test(d)} disabled={testingId !== null}>
                                        {testingId === id ? '…' : t('serverconfig.test')}
                                    </button>
                                </div>
                                {testError?.id === id && <SectionError msg={testError.message} />}
                            </SwipeRow>
                        </div>
                    );
                })}
            </div>

            <div className="drawer-item wrap">
                <button className="btn btn-secondary" onClick={scan} disabled={scanning}>
                    {scanning ? t('serverconfig.scanning') : t('serverconfig.add_speaker')}
                </button>
                <SectionError msg={scanError} />
            </div>

            <div className="drawer-divider" />

            {several && (
                <div className="drawer-item drawer-item--stack">
                    <span className="dim font-sm">{t('serverconfig.default_speaker')}</span>
                    <button className="sheet-trigger" onClick={() => setDefaultOpen(true)}>
                        <span>{outputName(speakers.find(d => outputId(d) === default_id))}</span>
                        <span className="sheet-trigger-arrow">▾</span>
                    </button>
                </div>
            )}

            <div className="drawer-item drawer-item--stack">
                <span className="dim font-sm">{t('serverconfig.default_volume')}</span>
                <span className="row gap-md w-full">
                    <input type="range" min={0} max={100} step={1} className="flex-1"
                        aria-label={t('serverconfig.default_volume')}
                        value={volume} onChange={e => setVolume(Number(e.target.value))} />
                    <span className="font-md">{volume}</span>
                </span>
            </div>

            <Sheet open={!!open} title={open ? outputName(open) : ''} showCancel={false}
                onClose={() => setForm(null)}
                headerActions={<>
                    <button className="btn btn-icon" title={t('common.cancel')} onClick={() => setForm(null)}><CancelIcon /></button>
                    <button className="btn btn-icon" title={t('common.done')} onClick={confirmForm}><CheckIcon /></button>
                </>}>
                {open && (
                    <div className="col gap-md pt-sm px-lg pb-md">
                        <label className="field">
                            <span className="dim font-sm">{t('common.name')}</span>
                            <input type="text" value={form.user_name} placeholder={open.name ?? ''}
                                onChange={e => { const user_name = e.target.value; setForm(f => ({ ...f, user_name })); }}
                                onKeyDown={e => { if (e.key === 'Enter') confirmForm(); }} />
                        </label>
                        <div className="row wrap">
                            <FieldInfo labelKey="serverconfig.start_silence" descKey="serverconfig.help_start_silence" />
                            <input type="number" min={0} max={MAX_START_SILENCE_MS} step={50}
                                aria-label={t('serverconfig.start_silence')}
                                value={form.start_silence_ms}
                                onChange={e => { const start_silence_ms = e.target.value; setForm(f => ({ ...f, start_silence_ms })); }}
                                style={{ width: '5rem', textAlign: 'right' }} />
                        </div>
                        <div className="field">
                            <span className="dim font-sm">{t('serverconfig.hardware_address')}</span>
                            <span>{open.alsa_device}</span>
                        </div>
                        <button type="button" className="btn btn-danger" onClick={() => remove(form.id)}>
                            {t('serverconfig.remove_device')}
                        </button>
                    </div>
                )}
            </Sheet>

            <Sheet open={scanOpen} title={t('serverconfig.add_speaker')}
                options={addable.length > 0
                    ? addable.map(d => ({ value: d.alsa_device, label: d.name, detail: d.alsa_device }))
                    : [{ note: true, label: t('serverconfig.no_more_speakers') }]}
                value={null}
                onSelect={add}
                onClose={() => setScanOpen(false)} />

            <Sheet open={defaultOpen} title={t('serverconfig.default_speaker')}
                options={speakers.map(d => ({ value: outputId(d), label: outputName(d) }))}
                value={default_id}
                onSelect={id => { setDefaultId(id); setDefaultOpen(false); }}
                onClose={() => setDefaultOpen(false)} />
        </>
    );
}
