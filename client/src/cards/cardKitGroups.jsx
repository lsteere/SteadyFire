// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardKitGroups.jsx — the groups a kit's members are in
// ============================================================================
// A member has no service page of its own (design/Kit_Types_Design.md §11),
// so the kit's page says which groups still act on its members.
// ============================================================================

import { useT } from '../context/I18nContext.jsx';
import { kitMembers, kitMemberLabel } from '../utils/kitTypes.js';
import { ForwardIcon } from '../utils/Icons.jsx';
import CollapseCard from '../parts/cardCollapse.jsx';


/**
 * The groups a kit's members are in — read-only, each row opening its group.
 * A member's own page used to show (and edit) this; it has none now
 * (design/Kit_Types_Design.md §11), and a group still acts on its member, so
 * the kit says so. Joining and leaving are the group page's. Nothing at all
 * when no member is in a group.
 */
export default function KitMemberGroups({ kit, devices, groups = [], onOpenGroup }) {
    const { t } = useT();
    const rows = kitMembers(kit, devices).flatMap(({ svc }) => (groups || [])
        .filter(g => (g.members || []).some(c => c.startsWith(svc.endpoint_cid + '.')))
        .map(g => ({ key: `${g.cluster_group_cid}|${svc.endpoint_cid}`, g, member: kitMemberLabel(svc) })));
    if (rows.length === 0) return null;
    return (
        <CollapseCard title={t('groups.title')} defaultExpanded={true} persistKey="kit-member-groups">
            {rows.map(({ key, g, member }, i) => (
                <div key={key}>
                    {i > 0 && <div className="drawer-divider" />}
                    <div className={`drawer-item drawer-item--spread${onOpenGroup ? ' pointer' : ''}`}
                         onClick={onOpenGroup ? () => onOpenGroup(g) : undefined}>
                        <span className="font-md">{`${g.name} · ${member}`}</span>
                        {onOpenGroup && <ForwardIcon />}
                    </div>
                </div>
            ))}
        </CollapseCard>
    );
}
