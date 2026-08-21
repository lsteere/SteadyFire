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
 * @param {Function} send
 * @param {Array}    routines  - the routine list, for the is_parameterized flag
 * @param {Function} onRun     - fn(routine_cid, dryRun, value) — does the run
 * @returns {{ runRoutine: Function, prompt: JSX.Element }}
 *          Spread `prompt` into the page; call runRoutine from the button.
 */
export function useRoutineRun(send, routines, onRun) {
    const { t } = useT();
    const [ask, setAsk] = useState(null);   // { routine_cid, dryRun, name, value }

    function runRoutine(routine_cid, dryRun = false) {
        const routine = (routines || []).find(r => r.routine_cid === routine_cid);
        if (routine?.is_parameterized) {
            setAsk({ routine_cid, dryRun, name: routine.name, value: undefined });
            return;
        }
        return onRun(routine_cid, dryRun, undefined);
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
            // server refuses a parameterized run with no value, and the home
            // page's Run swallows that refusal — so an untouched wheel (parking
            // is not choosing: it rests on a number without having stored one)
            // gave a button that looked like it worked. undefined is the
            // absence; null stays a legitimate answer for a nullable argument.
            confirmDisabled={ask?.value === undefined}
            onConfirm={async () => {
                const { routine_cid, dryRun, value } = ask;
                setAsk(null);
                await onRun(routine_cid, dryRun, value);
            }}
            onCancel={() => setAsk(null)}
        />
    );

    return { runRoutine, prompt };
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
