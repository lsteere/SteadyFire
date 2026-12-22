// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardPower.jsx — System Monitor: restart the server, reboot or shut down
// ============================================================================
// Collapsed like the rest, so a shutdown button is never one stray tap away —
// it takes opening the card first, and then the confirm.
//
// Props:
//   open  — the page is visible (resets the card on open)
//   send  — WebSocket send
//
// Shown only to a user who can run at least one of the three; the Monitor
// itself is open to `read`.
// ============================================================================

import { useState, useEffect } from 'react';
import { COMMANDS, canRun } from '../../../shared/Shared.js';
import { useUser }  from '../context/UserContext.js';
import { useT }     from '../context/I18nContext.jsx';
import CollapseCard from '../parts/cardCollapse.jsx';
import HelpButton, { HelpBody } from '../parts/helpBody.jsx';
import ModalConfirm from '../parts/modalConfirm.jsx';
import Gate         from '../parts/gate.jsx';
import { SectionError, CommandFixBox, sudoersSetupCmd } from '../parts/configComponents.jsx';

// The three power actions, in ascending order of how hard they are to undo:
// restart drops a socket, reboot takes the machine away for a minute, shutdown
// ends it until a person is physically present. `word` is set only on the last
// one — it makes ModalConfirm demand the word be typed, which is friction worth
// spending exactly where a mis-tap costs a walk to the Pi and nowhere else.
//
// One table because the three differ only in these fields; three copies of the
// same button/confirm/status plumbing is how they drift apart.
const POWER_ACTIONS = [
    {
        action:  'restart',
        command: COMMANDS.SYSTEM_RESTART,
        label:   'serverconfig.power_restart',
        desc:    'serverconfig.power_restart_desc',
        title:   'serverconfig.power_restart_title',
        body:    'serverconfig.power_restart_body',
        done:    'serverconfig.power_restarting',
        danger:  false,
    },
    {
        action:  'reboot',
        command: COMMANDS.SYSTEM_REBOOT,
        label:   'serverconfig.power_reboot',
        desc:    'serverconfig.power_reboot_desc',
        title:   'serverconfig.power_reboot_title',
        body:    'serverconfig.power_reboot_body',
        done:    'serverconfig.power_rebooting',
        danger:  true,
    },
    {
        action:  'shutdown',
        command: COMMANDS.SYSTEM_SHUTDOWN,
        label:   'serverconfig.power_shutdown',
        desc:    'serverconfig.power_shutdown_desc',
        title:   'serverconfig.power_shutdown_title',
        body:    'serverconfig.power_shutdown_body',
        done:    'serverconfig.power_off',
        danger:  true,
        word:    'serverconfig.power_shutdown_word',
    },
];

export default function PowerCard({ open, send }) {
    const { user } = useUser();
    const { t }    = useT();

    const [confirm, setConfirm] = useState(null);  // the POWER_ACTIONS row awaiting confirm
    const [status,  setStatus]  = useState(null);  // the row that was accepted
    const [error,   setError]   = useState('');
    const [fixCmd,  setFixCmd]  = useState(null);  // sudoers repair line, on PERMISSION_DENIED

    useEffect(() => {
        if (!open) return;
        setConfirm(null); setStatus(null); setError(''); setFixCmd(null);
    }, [open]);

    // Success here means "accepted and permitted", not "finished" — the server
    // is about to stop answering, so there is no completion to wait for. The
    // buttons stay disabled afterwards rather than resetting: re-arming a
    // shutdown button on a page whose server is already going down would only
    // ever produce a confusing failure.
    //
    // The repair line is fetched only when it is needed. It comes from the
    // server (see sudoersSetupCmd), and SYSTEM_CONFIG_GET is the same capability
    // as the power commands, so whoever got the refusal can read it.
    async function run(spec) {
        setConfirm(null);
        setError(''); setFixCmd(null);
        try {
            await send(spec.command);
            setStatus(spec);
        } catch (e) {
            if (e.message !== 'PERMISSION_DENIED') { setError(e.message || t('serverconfig.power_failed')); return; }
            const r = await send(COMMANDS.SYSTEM_CONFIG_GET).catch(() => ({}));
            setFixCmd(sudoersSetupCmd(r.sudoers_rule, r.os_user));
        }
    }

    if (!POWER_ACTIONS.some(p => canRun(user, p.command))) return null;

    return (
        <>
            <CollapseCard title={t('serverconfig.power')} persistKey="serverconfig.power"
                help={
                    <HelpButton title={t('serverconfig.power')}>
                        <HelpBody lead={t('serverconfig.power_hint')} />
                    </HelpButton>
                }>

                {POWER_ACTIONS.map(spec => (
                    <Gate key={spec.action} run={spec.command}>
                        <div className="drawer-item drawer-item--stack">
                            <button
                                className={`btn ${spec.danger ? 'btn-danger' : 'btn-secondary'} font-md py-xs px-lg`}
                                style={{ alignSelf: 'flex-start' }}
                                onClick={() => setConfirm(spec)}
                                disabled={!!status}
                            >
                                {t(spec.label)}
                            </button>
                            <span className="font-md dim">{t(spec.desc)}</span>
                        </div>
                    </Gate>
                ))}

                <div className="col py-md px-lg">
                    {status && (
                        <span className="text-warning font-md">{t(status.done)}</span>
                    )}
                    <SectionError msg={error} />
                    {fixCmd && (
                        <CommandFixBox
                            msg={t('serverconfig.power_perm_denied')}
                            commands={[fixCmd]}
                        />
                    )}
                </div>
            </CollapseCard>

            {/* Shutdown additionally requires the word to be typed — see
                POWER_ACTIONS. */}
            <ModalConfirm
                open={!!confirm}
                title={confirm ? t(confirm.title) : ''}
                body={confirm ? t(confirm.body) : ''}
                confirmLabel={confirm ? t(confirm.label) : ''}
                danger={confirm?.danger ?? true}
                confirmWord={confirm?.word ? t(confirm.word) : undefined}
                onConfirm={() => run(confirm)}
                onCancel={() => setConfirm(null)}
            />
        </>
    );
}
