// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _kitMembershipPicker.jsx — add/remove a service to/from kits
// ============================================================================
// The KIT half of _membershipPicker, one card below the group one on the device
// page and deliberately the same card in every way that shows: a service was
// already able to see the groups it belongs to and not the kits, which is the
// same omission from the other direction.
//
// ★ A KIT IS NOT A BEHAVIOR, WHICH IS WHY THIS IS HERE AND NOT ON THE BEHAVIORS
// PAGE. A kit presents its members as ONE service — it decides nothing about
// them, so it belongs to what the service IS, beside its groups, rather than to
// the two lenses that explain what acts on it.
//
// ★ ONE KIT PER SERVICE. A service in a kit is absorbed into the kit's card, so
// this card is where its own page says "Part of …" and links there; nothing
// else is offered until it leaves. The cid reference
// registry records that decision next to kit_member.endpoint_cid, and it is the
// reason that column is `shown_by` this card instead of being rendered by the
// reverse behavior walk.
//
// Everything this file does NOT have is the point of the split — a kit is the
// looser container, so:
//   • NO ELIGIBILITY TEST. A group is homogeneous and has to ask the server
//     which groups a service may join; a kit takes anything, so every kit is
//     offered and there is no candidate fetch.
//   • MEMBERS ARE WHOLE SERVICES. A group holds one matching CLUSTER of a
//     service; a kit holds the endpoint itself, so there is no cluster to derive.
//   • NOTHING TO REFRESH. Kits arrive as synthetic devices (is_kit) in the same
//     `devices` list as everything else — buildKitDevice — and the KIT_*
//     commands broadcast DEVICE_LIST_CHANGED, which App already answers with a
//     fresh DEVICE_GET_ALL. So the row appears when the list that owns it says
//     so, and a rejected write simply leaves it as it was.
//
// Props:
//   endpoint_cid  — the service's endpoint cid (required)
//   devices       — the live device list (App state); kits are the is_kit rows
//   send          — websocket send()
//   onOpenKit     — called with the kit's synthetic device when a row is tapped
//                    (optional — rows are static without it)

import { COMMANDS } from '../../../shared/Shared.js';
import { useT } from '../context/I18nContext.jsx';
import MembershipPicker from './membershipPicker.jsx';
import { useFeature } from '../hooks/useFeature.js';
import { KitIcon } from '../utils/Icons.jsx';

export default function KitMembershipPicker({ endpoint_cid, devices, send, onOpenKit }) {
    const { t } = useT();
    const canCreate = useFeature('kits');

    if (!endpoint_cid) return null;

    // Kits are the synthetic devices in the shared list — no second source.
    const allKits = (devices || []).filter(d => d.is_kit);
    // Switched off with none to join: the card would be empty and offer nothing.
    if (!canCreate && allKits.length === 0) return null;
    const mine    = allKits.filter(k =>
        (k.members || []).some(m => m.endpoint_cid === endpoint_cid));

    return (
        <MembershipPicker
            icon={<KitIcon />}
            persistKey="svc-kits"
            newNoun={t('noun.kit')}
            strings={{
                title:           t('kits.title'),
                none:            t('kits.none'),
                manage:          t('kits.manage'),
                addTitle:        t('kits.add_title'),
                namePlaceholder: t('kits.name_placeholder'),
                removeTitle:     t('kits.remove_title'),
                removeConfirm:   name => t('kits.remove_confirm', { name }),
            }}
            mine={mine}
            options={mine.length ? mine : allKits}
            keyOf={k => k.device_cid}
            nameOf={k => k.name}
            onOpenRow={onOpenKit}
            add={k => send(COMMANDS.KIT_ADD_MEMBER,    { kit_cid: k.device_cid, endpoint_cid })}
            remove={k => send(COMMANDS.KIT_REMOVE_MEMBER, { kit_cid: k.device_cid, endpoint_cid })}
            create={canCreate && mine.length === 0 ? async (name) => {
                const { kit } = await send(COMMANDS.KIT_CREATE, { name });
                await send(COMMANDS.KIT_ADD_MEMBER, { kit_cid: kit.kit_cid, endpoint_cid });
            } : undefined}
        />
    );
}
