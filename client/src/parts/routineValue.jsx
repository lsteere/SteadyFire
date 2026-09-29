// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _routineValue.jsx
// ============================================================================
// Answers a parameterized routine's question — the "?" in "Cool To ?".
//
// A routine may leave one value for its caller to supply. The caller is
// whatever LINKS it: a watch's Run list, a Do schedule's time-frame, a mode's
// On Select list, or a person tapping Run. All of them need the same thing —
// the right control for that routine's value — and none of them knows anything
// about clusters or argument types. This asks the server what the control
// should be (ROUTINE_GET_PARAM) and renders it through the shared ArgInput, so
// the value is given with exactly the control the routine editor would show.
//
// Props:
//   send        — server comms function
//   routine_cid — the routine being answered
//   value       — the current answer (undefined = none yet)
//   onChange    — fn(value)
//   label       — optional label override
// ============================================================================

import { useState, useEffect } from 'react';
import { COMMANDS }            from '../../../shared/Shared.js';
import ArgInput                from './argInput.jsx';
import ModalConfirm            from './modalConfirm.jsx';
import { useT }                from '../context/I18nContext.jsx';
import { createRequestCache }  from '../utils/requestCache.js';
import { runProblems, stopOffer } from '../utils/runReport.js';

// In-flight requests, keyed by routine_cid. A thermostat schedule has one row
// per time-frame all running the same two routines, so without this, opening it
// fires the same descriptor request ten times at once.
//
// ⚠ TTL 0 IS THE POINT: dedupe concurrent asks, never cache. An edited routine
// must never be described from a stale answer, so the entry is dropped the
// moment it settles. (The cache half of this helper is what the temperature
// gauge uses — same map, different TTL.)
const _paramRequest = createRequestCache(0);

function fetchParam(send, routine_cid) {
    return _paramRequest(routine_cid, () => send(COMMANDS.ROUTINE_GET_PARAM, { routine_cid }));
}

/**
 * Run a routine by hand, asking for its value first when it has one.
 *
 * Every surface with a Run button needs this and they must behave alike — the
 * home page's favourites and the Routines page differ only in what they do with
 * the result. The server refuses a parameterized run with no value (rather than
 * skipping every action and reporting success), so a caller that did not ask
 * would look broken; asking is not optional decoration.
 *
 * ★ THE RUN AND ITS REPORT BOTH LIVE HERE. This used to take an `onRun`
 * callback, back when the two callers genuinely differed in what they did with
 * the result: the Routines page raised a bar, and the home page's favourites
 * dropped the outcome on the floor with a bare `.catch(() => {})` — so a
 * favourited routine that the server REFUSED still looked like it worked.
 * Reporting through the shared toast is now the same job on both surfaces, and
 * the callback's only remaining purpose was to let them drift apart again.
 *
 * @param {Function} send
 * @param {Array}    routines  - the routine list, for the is_parameterized flag
 * @param {Function} showToast - fn(msg, opts) — how the run reports itself
 * @returns {{ runRoutine: Function, prompt: JSX.Element }}
 *          Spread `prompt` into the page; call runRoutine from the button.
 */
export function useRoutineRun(send, routines, showToast) {
    const { t } = useT();
    const [ask, setAsk] = useState(null);   // { routine_cid, dryRun, name, value }

    // Which routines are mid-run. Kept here rather than in each caller because
    // the run's lifetime is this hook's — a caller that timed it itself would be
    // guessing at when the ack lands. The Home tiles blink while a cid is in
    // this set, the same way a mode blinks while its switch routines run.
    const [running, setRunning] = useState(() => new Set());

    // ROUTINE_RUN is acked on COMPLETION, not on start, and a routine carrying a
    // delay action can hold that ack for minutes — so the in-flight message is
    // sticky and the settled one is not.
    async function doRun(routine_cid, dryRun, value) {
        showToast?.(dryRun ? t('routines.running_dry') : t('routines.running'), { sticky: true });
        setRunning(prev => new Set(prev).add(routine_cid));
        try {
            const result = await send(dryRun ? COMMANDS.ROUTINE_DRY_RUN : COMMANDS.ROUTINE_RUN,
                       value === undefined ? { routine_cid } : { routine_cid, value });
            // ★ What went wrong is said HERE, to the person who pressed Run, and
            // held until they dismiss it — a skipped lock is not a 4.5s message.
            const problems = runProblems(result);
            if (problems) {
                showToast?.(t(dryRun ? 'routines.dry_problems' : 'routines.run_problems', { problems }),
                            { sticky: true, action: stopOffer(result, { send, t, showToast }) });
            } else {
                showToast?.(dryRun ? t('routines.dry_started') : t('routines.started'));
            }
        } catch (err) {
            // ★ OUTLASTING THE WAIT IS NOT A FAILURE. A routine with a Wait in it
            // runs past the app's 60s reply window as a matter of course, and
            // "Request timed out" read as an error about a run that was fine.
            // The server knows the reply went unread and reports any problem by
            // notice instead (RunReport.replyLost).
            showToast?.(err.code === 'CLIENT_TIMEOUT'
                ? t('routines.still_running')
                : t('common.error', { error: err.message }));
        } finally {
            setRunning(prev => { const next = new Set(prev); next.delete(routine_cid); return next; });
        }
    }

    function runRoutine(routine_cid, dryRun = false) {
        const routine = (routines || []).find(r => r.routine_cid === routine_cid);
        if (routine?.is_parameterized) {
            setAsk({ routine_cid, dryRun, name: routine.name, value: undefined });
            return;
        }
        return doRun(routine_cid, dryRun, undefined);
    }

    const prompt = (
        <ModalConfirm
            open={!!ask}
            title={t('routinelist.value_title', { name: ask?.name ?? '' })}
            body={ask && (
                <RoutineValueField
                    send={send}
                    routine_cid={ask.routine_cid}
                    value={ask.value}
                    onChange={v => setAsk(prev => ({ ...prev, value: v }))}
                />
            )}
            confirmLabel={t('cardroutine.run')}
            danger={false}
            // ⚠ RUNNING WITH NO ANSWER IS A NO-OP THAT REPORTS SUCCESS. The
            // server refuses a parameterized run with no value, so an untouched
            // wheel (parking is not choosing: it rests on a number without
            // having stored one) gave a button that looked like it worked. The
            // refusal now reaches a toast either way, but this still guards the
            // question rather than letting it be asked and ignored. undefined is
            // the absence; null stays a legitimate answer for a nullable arg.
            confirmDisabled={ask?.value === undefined}
            onConfirm={async () => {
                const { routine_cid, dryRun, value } = ask;
                setAsk(null);
                await doRun(routine_cid, dryRun, value);
            }}
            onCancel={() => setAsk(null)}
        />
    );

    return { runRoutine, prompt, running };
}

export default function RoutineValueField({ send, routine_cid, value, onChange, label }) {
    const { t } = useT();
    const [param,   setParam]   = useState(null);
    const [loading, setLoading] = useState(false);

    useEffect(() => {
        if (!routine_cid || !send) { setParam(null); return; }
        let alive = true;
        setLoading(true);
        fetchParam(send, routine_cid)
            .then(res => { if (alive) setParam(res?.param ?? null); })
            .catch(() => { if (alive) setParam(null); })
            .finally(() => { if (alive) setLoading(false); });
        return () => { alive = false; };
    }, [send, routine_cid]);

    if (loading) return <p className="status-loading">{t('routineedit.loading_params')}</p>;
    if (!param)  return null;

    return (
        <ArgInput
            arg={param}
            value={value}
            onChange={onChange}
            label={label}
        />
    );
}
