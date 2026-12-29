// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// pageGlossary.jsx
// ============================================================================
// Words and icons: first the words whose meaning here is not plain from the
// word, then every other icon the app draws without its name beside it, and what
// it does there. A phone shows no tooltips, so this is where they are explained.
// Reached from the Help card on the About page, and open to every signed-in
// user, like About.
//
// ★ A thing is here ONCE. One in WORDS brings its icon with it, so it is not in
// GROUPS as well. Self-explanatory words (Location, Group) are not in
// WORDS; their icons are in GROUPS.
// ★ Drawn with the app's own components, so a changed icon changes here too.
// ★ test/iconGuide.test.js fails when Icons.jsx gains an icon that is neither
// here nor on that test's list of the ones left out on purpose.
//
// Not here: pictures of devices, and the icons people choose for their modes
// and routines, which mean whatever their owner says.
//
// Props:
//   open    — whether the page is visible
//   in_use  — see cardGlossary.jsx
//   onClose — called when the page is dismissed

import Page         from '../parts/page.jsx';
import GlossaryCard from '../cards/cardGlossary.jsx';
import StatusPip    from '../parts/statusPip.jsx';
import {
    AddIcon, ActionIcon, ArchiveIcon, BackIcon, BackupIcon, BatteryIndicator, BeginningIcon, BluetoothIcon,
    BorderRouterIcon, ButtonIcon, CalcIcon, CalendarGridIcon, CancelIcon, CategoryIcon, CheckIcon, ChevyRightIcon,
    CircleCheckIcon, CircleIcon, CurveIcon, DatabaseIcon, DecreaseIcon, DeleteIcon, DeviceIcon, DragIcon, DueIcon,
    EditIcon, EnabledIcon, EveryDayIcon, EyeIcon, EyeOffIcon, FavoriteFilledIcon, FavoriteIcon, FilterIcon,
    FingerprintIcon, ForwardIcon, GlobeIcon, GroupIcon, HandIcon, IncreaseIcon, InfoIcon, IssueIcon, KeypadIcon,
    KitIcon, LocationIcon, LockIcon, LogsIcon, LoopIcon, MailIcon, MenuIcon, ModeIcon, MoveIcon, NetworkIcon,
    NotesIcon, OsUpdatesIcon, PauseIcon, PowerIcon, ProtoBadge, QuickNoteIcon, RangeIcon, RedoIcon, ReminderIcon,
    RepeatIcon, RouterIcon, RunIcon, SaveIcon, ScheduleAllowIcon, ScheduleDoIcon, ScheduleIcon, SensorHistoryIcon,
    ServiceIcon, SettingsIcon, ShareIcon, SliderIcon, SnoozeIcon, SortIcon, SpeechIcon, StarFilledIcon, StarIcon,
    SwipeHintIcon, TableIcon, ThreadBadge, TimerIcon, TodoListIcon, TokenIcon, UndoIcon, UnarchiveIcon,
    UnsyncedIcon, UserActionIcon, VendorCloudIcon, VolumeIcon, WatchIcon, WifiIcon, WifiListIcon,
} from '../utils/Icons.jsx';
import { useUser } from '../context/UserContext.js';
import { useT }    from '../context/I18nContext.jsx';

const AMBER = 'accent-amber';

// `name` is the key the rest of the app names it by, so the two cannot differ;
// `words.<key>` is what it means.
const WORDS = [
    { key: 'device',        name: 'detail.type_device',          glyph: <DeviceIcon /> },
    { key: 'service',       name: 'device.service',              glyph: <ServiceIcon /> },
    { key: 'attribute',     name: 'watchedit.attribute',         glyph: null },
    { key: 'kit',           name: 'common.kind_kit',             glyph: <KitIcon />,   feature: 'kits' },
    { key: 'range',         name: 'words.range_name',            glyph: <RangeIcon />, feature: 'ranges' },
    { key: 'watch',         name: 'common.kind_watch',           glyph: <WatchIcon /> },
    { key: 'routine',       name: 'common.kind_routine',         glyph: <ActionIcon /> },
    { key: 'mode',          name: 'common.kind_mode',            glyph: <ModeIcon />,  feature: 'modes' },
    { key: 'do',            name: 'schedules.do_header',         glyph: <ScheduleDoIcon /> },
    { key: 'allow',         name: 'schedules.allow_header',      glyph: <ScheduleAllowIcon /> },
    { key: 'curve',         name: 'schedules.curve_header',      glyph: <CurveIcon />, feature: 'curves' },
    { key: 'interlock',     name: 'common.kind_interlock',       glyph: <LockIcon />,  feature: 'interlocks' },
    { key: 'override',      name: 'detail.user_override',        glyph: <HandIcon />,  feature: 'user_override' },
    { key: 'thread',        name: 'matter.connection_thread',    glyph: <ThreadBadge isThread /> },
    { key: 'border_router', name: 'mesh.unknown_border_router',  glyph: <BorderRouterIcon /> },
];

// `icons.<key>` is the name and `icons.<key>_does` what it does.
const GROUPS = [
    { key: 'around', ICONS: [
        { key: 'back',      glyph: <BackIcon /> },
        { key: 'menu',      glyph: <MenuIcon /> },
        { key: 'help',      glyph: <InfoIcon /> },
        { key: 'forward',   glyph: <ForwardIcon /> },
        { key: 'chevron',   glyph: <ChevyRightIcon /> },
        { key: 'locations', glyph: <LocationIcon /> },
        { key: 'schedules', glyph: <ScheduleIcon /> },
        { key: 'organizer', glyph: <NotesIcon /> },
        { key: 'quicknote', glyph: <QuickNoteIcon /> },
        { key: 'beginning', glyph: <BeginningIcon /> },
    ] },
    { key: 'buttons', ICONS: [
        { key: 'add',      glyph: <AddIcon /> },
        { key: 'edit',     glyph: <EditIcon /> },
        { key: 'save',     glyph: <SaveIcon /> },
        { key: 'done',     glyph: <CheckIcon /> },
        { key: 'cancel',   glyph: <CancelIcon /> },
        { key: 'delete',   glyph: <DeleteIcon /> },
        { key: 'run',      glyph: <RunIcon /> },
        { key: 'favorite', glyph: <><FavoriteIcon /><FavoriteFilledIcon tone={AMBER} /></> },
        { key: 'drag',     glyph: <DragIcon /> },
        { key: 'slides',   glyph: <SwipeHintIcon /> },
        { key: 'move',     glyph: <MoveIcon /> },
        { key: 'filter',   glyph: <FilterIcon /> },
        { key: 'sort',     glyph: <SortIcon /> },
        { key: 'step',     glyph: <><DecreaseIcon /><IncreaseIcon /></> },
        { key: 'undo',     glyph: <><UndoIcon /><RedoIcon /></> },
        { key: 'show',     glyph: <><EyeIcon /><EyeOffIcon /></> },
        { key: 'token',    glyph: <TokenIcon /> },
        { key: 'wifilist', glyph: <WifiListIcon /> },
        { key: 'loop',     glyph: <LoopIcon /> },
    ] },
    { key: 'device', ICONS: [
        { key: 'power',     glyph: <><PowerIcon /><PowerIcon tone={AMBER} /></> },
        { key: 'press',     glyph: <ButtonIcon /> },
        { key: 'timer',     glyph: <TimerIcon /> },
        { key: 'identify',  glyph: <LocationIcon tone={AMBER} /> },
        { key: 'settings',  glyph: <SettingsIcon /> },
        { key: 'log',       glyph: <LogsIcon /> },
        { key: 'chart',     glyph: <><SensorHistoryIcon /><TableIcon /></> },
        { key: 'calc',      glyph: <CalcIcon /> },
        { key: 'headline',  glyph: <StarFilledIcon tone={AMBER} /> },
        { key: 'signal',    glyph: <><WifiIcon rssi={-40} title={null} /><WifiIcon rssi={-70} title={null} /></> },
        { key: 'battery',   glyph: <><BatteryIndicator percent={100} title="" /><BatteryIndicator percent={5} title="" /></> },
        { key: 'matter',    glyph: <ProtoBadge protocol="Matter" />, protocol: 'Matter' },
        { key: 'yolink',    glyph: <ProtoBadge protocol="YoLink" />, protocol: 'YoLink' },
        { key: 'repeater',  glyph: <><ThreadBadge isThread repeaterRole="active" /><ThreadBadge isThread repeaterRole="standby" /></> },
        { key: 'group',     glyph: <GroupIcon />, feature: 'groups' },
        { key: 'paused',    glyph: <PauseIcon /> },
    ] },
    { key: 'history', ICONS: [
        { key: 'by_hand',     glyph: <UserActionIcon /> },
        { key: 'by_app',      glyph: <><PowerIcon /><SliderIcon /></> },
        { key: 'indicator',   glyph: <EnabledIcon />, feature: 'user_override' },
        { key: 'repeated',    glyph: <RepeatIcon /> },
        { key: 'fingerprint', glyph: <FingerprintIcon /> },
        { key: 'keypad',      glyph: <KeypadIcon /> },
        { key: 'lock_button', glyph: <ButtonIcon /> },
    ] },
    { key: 'organizer', ICONS: [
        { key: 'todo',       glyph: <TodoListIcon /> },
        { key: 'check',      glyph: <><CircleIcon /><CircleCheckIcon /></> },
        { key: 'priority',   glyph: <><StarIcon /><StarFilledIcon tone={AMBER} /></> },
        { key: 'due',        glyph: <DueIcon /> },
        { key: 'month',      glyph: <CalendarGridIcon /> },
        { key: 'reminder',   glyph: <ReminderIcon /> },
        { key: 'list',       glyph: <EveryDayIcon /> },
        { key: 'snooze',     glyph: <SnoozeIcon /> },
        { key: 'categories', glyph: <CategoryIcon /> },
        { key: 'share',      glyph: <ShareIcon /> },
        { key: 'archive',    glyph: <><ArchiveIcon /><UnarchiveIcon /></> },
        { key: 'unsynced',   glyph: <UnsyncedIcon /> },
    ] },
    { key: 'marks', ICONS: [
        { key: 'up',        glyph: <StatusPip standalone state="up" /> },
        { key: 'attention', glyph: <StatusPip standalone state="degraded" /> },
        { key: 'down',      glyph: <StatusPip standalone state="down" /> },
        { key: 'not_set',   glyph: <StatusPip standalone state="not_configured" /> },
        { key: 'issue',     glyph: <IssueIcon /> },
    ] },
    { key: 'server', ICONS: [
        { key: 'network',       glyph: <NetworkIcon /> },
        { key: 'bluetooth',     glyph: <BluetoothIcon /> },
        { key: 'speakers',      glyph: <VolumeIcon /> },
        { key: 'voice',         glyph: <SpeechIcon /> },
        { key: 'email',         glyph: <MailIcon /> },
        { key: 'database',      glyph: <DatabaseIcon /> },
        { key: 'backup',        glyph: <BackupIcon /> },
        { key: 'os_updates',    glyph: <OsUpdatesIcon />, feature: 'os_updates' },
        { key: 'remote',        glyph: <GlobeIcon /> },
        { key: 'router',        glyph: <RouterIcon /> },
        { key: 'cloud',         glyph: <VendorCloudIcon /> },
    ] },
];

export default function GlossaryPage({ open, in_use, onClose }) {
    const { t } = useT();
    const { settings } = useUser();
    // Remote access shows nowhere on a server that is not offered it.
    const shown = I => I.key !== 'remote' || settings?.remote_access_offered;
    return (
        <Page open={open} title={t('icons.title')} onClose={onClose}>
            <main className="card-grid">
                <GlossaryCard title={t('words.title')} in_use={in_use} defaultExpanded
                    Items={WORDS.map(W => ({ ...W, name: t(W.name), text: t(`words.${W.key}`) }))} />
                {GROUPS.map(({ key, ICONS }) => (
                    <GlossaryCard key={key} title={t(`icons.group_${key}`)} in_use={in_use}
                        Items={ICONS.filter(shown).map(I => ({ ...I, name: t(`icons.${I.key}`), text: t(`icons.${I.key}_does`) }))} />
                ))}
            </main>
        </Page>
    );
}
