// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageWords.jsx
// ============================================================================
// The words we use: what the app means by Service, Watch, Kit and the rest, a
// line or two each, with the icon each is known by. Reached from the Help card
// on the About page, and open to every signed-in user, like About.
//
// Props:
//   open    — whether the page is visible
//   in_use  — see cardGlossary.jsx
//   onClose — called when the page is dismissed

import Page         from '../parts/page.jsx';
import GlossaryCard from '../cards/cardGlossary.jsx';
import {
    KIND_ICONS, SCHEDULE_ICONS, LocationIcon, RangeIcon, WatchIcon, ActionIcon, ModeIcon,
    LockIcon, HandIcon, ScheduleIcon, BorderRouterIcon, ProtoBadge, ThreadBadge,
} from '../utils/Icons.jsx';
import { useT } from '../context/I18nContext.jsx';

// `name` is the key the rest of the app names it by, so the two cannot differ.
const GROUPS = [
    { key: 'devices', WORDS: [
        { key: 'device',    name: 'detail.type_device',   glyph: <KIND_ICONS.device /> },
        { key: 'service',   name: 'device.service',       glyph: <KIND_ICONS.service /> },
        { key: 'attribute', name: 'watchedit.attribute',  glyph: null },
        { key: 'location',  name: 'detail.location',      glyph: <LocationIcon /> },
        { key: 'group',     name: 'common.kind_group',    glyph: <KIND_ICONS.group />, feature: 'groups' },
        { key: 'kit',       name: 'common.kind_kit',      glyph: <KIND_ICONS.kit />,   feature: 'kits' },
        { key: 'range',     name: 'words.range_name',     glyph: <RangeIcon />,        feature: 'ranges' },
    ] },
    { key: 'doing', WORDS: [
        { key: 'watch',     name: 'common.kind_watch',    glyph: <WatchIcon /> },
        { key: 'routine',   name: 'common.kind_routine',  glyph: <ActionIcon /> },
        { key: 'action',    name: 'routineedit.action_singular', glyph: null },
        { key: 'mode',      name: 'common.kind_mode',     glyph: <ModeIcon />, feature: 'modes' },
        { key: 'interlock', name: 'common.kind_interlock', glyph: <LockIcon />, feature: 'interlocks' },
        { key: 'override',  name: 'detail.user_override', glyph: <HandIcon />, feature: 'user_override' },
    ] },
    { key: 'time', WORDS: [
        { key: 'schedule',  name: 'common.kind_schedule',   glyph: <ScheduleIcon /> },
        { key: 'do',        name: 'schedules.do_header',    glyph: <SCHEDULE_ICONS.do /> },
        { key: 'allow',     name: 'schedules.allow_header', glyph: <SCHEDULE_ICONS.allow /> },
        { key: 'curve',     name: 'schedules.curve_header', glyph: <SCHEDULE_ICONS.curve />, feature: 'curves' },
    ] },
    { key: 'links', WORDS: [
        { key: 'matter',        name: 'matter.server_section',      glyph: <ProtoBadge protocol="Matter" />, protocol: 'Matter' },
        { key: 'thread',        name: 'matter.connection_thread',   glyph: <ThreadBadge isThread /> },
        { key: 'border_router', name: 'mesh.unknown_border_router', glyph: <BorderRouterIcon /> },
        { key: 'repeater',      name: 'mesh.role_router',           glyph: <ThreadBadge isThread repeaterRole="active" /> },
        { key: 'yolink',        name: 'yolink.title',               glyph: <ProtoBadge protocol="YoLink" />, protocol: 'YoLink' },
    ] },
];

export default function WordsPage({ open, in_use, onClose }) {
    const { t } = useT();
    return (
        <Page open={open} title={t('words.title')} onClose={onClose}>
            <main className="card-grid">
                {GROUPS.map(({ key, WORDS }) => (
                    <GlossaryCard key={key} title={t(`words.group_${key}`)} in_use={in_use}
                        Items={WORDS.map(W => ({ ...W, name: t(W.name), text: t(`words.${W.key}`) }))} />
                ))}
            </main>
        </Page>
    );
}
