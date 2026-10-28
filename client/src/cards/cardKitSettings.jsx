// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardKitSettings.jsx — what belongs to a kit itself
// ============================================================================
// Its TYPE, chosen once when it is made (its members were fitted to it), its
// MEMBERS role by role — added (＋ per role), opened and slid away right here,
// so a kit has no separate members card (2026-10-20) — each member's state
// verification, and its attributes. What it shows under its picture is a
// placement, like any service's; where it is sits on the page's location row,
// as a device's does (useLocationPicker). The role rows are KitRoleRows
// (parts/kitSections.jsx), which the New Kit sheet draws too.
//
// Saves AS YOU GO (design/Save_Rules_Design.md): a member added or slid away
// is written at once by the page.
// ============================================================================

import { COMMANDS, canRun } from '../../../shared/Shared.js';
import { useT } from '../context/I18nContext.jsx';
import { useUser } from '../context/UserContext.js';
import { canVerifyState } from '../utils/attributes.js';
import { kitMembers, kitMemberLabel } from '../utils/kitTypes.js';
import { hasPictureSlot } from '../controls/index.js';
import CollapseCard from '../parts/collapseCard.jsx';
import { ReadingsRow } from '../parts/readingsSheet.jsx';
import VerificationRows from '../parts/verificationRows.jsx';
import { KitRoleRows } from '../parts/kitSections.jsx';


/**
 * What belongs to the kit itself: its type, its members role by role, and
 * its attributes. `kit` is the live kit from the device list.
 */
export default function KitSettingsCard({ kit, devices, types = [], locations = [],
                                 onAddMember, onRemoveMember, onOpenMember, onOpenReadings, send, showToast }) {
    const { t }    = useT();
    const { user } = useUser();
    const svc      = kit.services?.[0] ?? null;
    const Type_    = types.find(T_ => T_.endpoint_type_id === svc?.endpoint_type_id) ?? null;
    // A member's State verification, which no other page offers it now.
    const verifiable = canRun(user, COMMANDS.DEVICE_UPDATE)
        ? kitMembers(kit, devices).filter(M_ => canVerifyState(M_.svc)) : [];
    async function setVerification(member, on) {
        const M_ = verifiable.find(V_ => V_.svc.endpoint_cid === member.endpoint_cid);
        try {
            await send(COMMANDS.DEVICE_UPDATE, {
                device_cid: M_.dev.device_cid, endpoint_cid: member.endpoint_cid, state_verification: on,
            });
        } catch (e) {
            showToast?.(e?.message || t('common.save_failed'));
        }
    }

    return (
        <CollapseCard title={t('kit.settings_title')} defaultExpanded={true} persistKey="kit-settings">
            <KitRoleRows Type_={Type_} memberCids={(kit.members || []).map(m => m.endpoint_cid)}
                         devices={devices} locations={locations}
                         onAddMember={onAddMember} onRemoveMember={onRemoveMember} onOpenMember={onOpenMember} />
            {verifiable.length > 0 && (
                <>
                <div className="drawer-divider" />
                <VerificationRows services={verifiable.map(M_ => M_.svc)} label={kitMemberLabel}
                                  onChange={setVerification} />
                </>
            )}
            {svc && (
                <>
                <div className="drawer-divider" />
                <ReadingsRow svc={svc} pictureSlot={hasPictureSlot(svc)} onOpen={onOpenReadings} />
                </>
            )}
        </CollapseCard>
    );
}
