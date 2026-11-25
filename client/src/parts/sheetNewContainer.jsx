// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// sheetNewContainer.jsx — New Group and New Kit
// ============================================================================
// A group or kit page saves as you go (design/Save_Rules_Design.md §4.1), so
// there is no unsaved new one to hold open: the thing is made here, then its
// page opens on it.
//
//   NewGroupSheet — a name. Create makes the group; members are added on its
//                   page.
//   NewKitSheet   — type, name and the type's members. ★ Create stays off
//                   until they make a WHOLE kit, and KIT_CREATE makes the kit
//                   and its members in one call: a kit is never born
//                   incomplete. A blank name is the type's.
// ============================================================================

import { useState } from 'react';
import { COMMANDS, formatPascalCase } from '../../../shared/Shared.js';
import { kitProblem } from '../../../shared/KitTypes.js';
import { useT } from '../context/I18nContext.jsx';
import { useKitTypes } from '../hooks/useKitTypes.js';
import { kitClusters, containerRefusal } from '../utils/kitTypes.js';
import Sheet from './sheet.jsx';
import { CancelIcon, SaveIcon } from '../utils/Icons.jsx';
import { KitRoleRows, KitMemberSheet } from './sectionKit.jsx';

export function NewGroupSheet({ open, send, onClose, onCreated }) {
    const { t } = useT();
    const [name,  setName]  = useState('');
    const [busy,  setBusy]  = useState(false);
    const [error, setError] = useState(null);

    function close() { setName(''); setError(null); onClose(); }

    async function create() {
        setBusy(true); setError(null);
        try {
            const { group } = await send(COMMANDS.GROUP_CREATE, { name: name.trim() });
            setName('');
            onCreated(group.cluster_group_cid);
        } catch (e) { setError(e?.message || t('common.save_failed')); }
        finally { setBusy(false); }
    }

    return (
        <Sheet open={open} title={t('group.new_title')} onClose={close} showCancel={false}
               headerActions={<>
                   <button className="btn btn-icon" title={t('common.cancel')} onClick={close}><CancelIcon /></button>
                   <button className="btn btn-icon" title={t('common.create')} disabled={busy || !name.trim()} onClick={create}>
                       {busy ? '…' : <SaveIcon />}
                   </button>
               </>}>
            <div className="col gap-md pt-sm px-lg pb-md">
                <input type="text" value={name} placeholder={t('groups.name_placeholder')} autoFocus
                       onChange={e => setName(e.target.value)}
                       onKeyDown={e => { if (e.key === 'Enter' && name.trim() && !busy) create(); }} />
                {error && <p className="status-error">{error}</p>}
            </div>
        </Sheet>
    );
}

export function NewKitSheet({ open, send, devices, locations = [], onClose, onCreated }) {
    const { t } = useT();
    const types = useKitTypes(send);
    const [typeId,   setTypeId]   = useState(null);
    const [name,     setName]     = useState('');
    const [members,  setMembers]  = useState([]);     // endpoint_cids, in order
    const [pickRole, setPickRole] = useState(null);   // the role being filled
    const [busy,     setBusy]     = useState(false);
    const [error,    setError]    = useState(null);

    const Type_    = types.find(T_ => T_.endpoint_type_id === typeId) ?? null;
    const typeName = Type_ ? formatPascalCase(Type_.name) : '';
    const whole    = !!Type_ && !kitProblem(Type_, kitClusters(devices, members));

    function close() {
        setTypeId(null); setName(''); setMembers([]); setError(null);
        onClose();
    }

    async function create() {
        setBusy(true); setError(null);
        try {
            const { kit } = await send(COMMANDS.KIT_CREATE, {
                name: name.trim() || typeName, endpoint_type_id: typeId, members,
            });
            setTypeId(null); setName(''); setMembers([]);
            onCreated(kit.kit_cid);
        } catch (e) { setError(containerRefusal(e, t)); }
        finally { setBusy(false); }
    }

    return (
        <>
        <Sheet open={open} title={t('kit.new_title')} onClose={close} showCancel={false}
               headerActions={<>
                   <button className="btn btn-icon" title={t('common.cancel')} onClick={close}><CancelIcon /></button>
                   <button className="btn btn-icon" title={t('common.create')} disabled={busy || !whole} onClick={create}>
                       {busy ? '…' : <SaveIcon />}
                   </button>
               </>}>
            <div className="col gap-md pt-sm px-lg pb-md">
                <input type="text" value={name} placeholder={typeName || t('kit.name_placeholder')}
                       onChange={e => setName(e.target.value)} />
                <div>
                    <KitRoleRows Type_={Type_} types={types} memberCids={members} devices={devices} locations={locations}
                        // Members are picked for a type; a new type starts them over.
                        onPickType={id => { if (id !== typeId) { setTypeId(id); setMembers([]); } }}
                        onAddMember={role => setPickRole(role)}
                        onRemoveMember={cid => setMembers(prev => prev.filter(c => c !== cid))} />
                </div>
                {error && <p className="status-error">{error}</p>}
            </div>
        </Sheet>
        <KitMemberSheet open={pickRole != null} Type_={Type_} memberCids={members} role={pickRole}
            devices={devices} locations={locations}
            onDone={(ids, why) => { setPickRole(null); setMembers(prev => [...prev, ...ids]); setError(why); }}
            onCancel={() => setPickRole(null)} />
        </>
    );
}
