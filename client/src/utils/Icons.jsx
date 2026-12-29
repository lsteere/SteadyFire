// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere
//
// ⚠ THE CODE IN THIS FILE IS AGPL; THE ARTWORK IN IT IS NOT ALL OURS. The SPDX
// line above covers the components, maps and resolution logic. The inline SVG
// path data is vendored third-party glyph artwork under its own separate
// license — see the ICON ARTWORK CREDIT block below and the full notices in
// ../../../THIRD_PARTY_LICENSES.md. Do not read the header as a claim over the
// path data, and do not relicense the path data by editing this header.

// ============================================================================
// Icons.jsx
// ============================================================================
// Single source of truth for all icons in the app. No third-party icon package
// is imported — the artwork is vendored file-by-file, which is a statement
// about our dependency graph and NOT about who owns the glyphs (see above).
//
// Four categories:
//   1. Action/UI icons  — local inline-SVG components (currentColor, sizable)
//   2. Protocol icons   — ProtoBadge / ThreadBadge for Matter, YoLink, Thread
//   3. Tile icons       — getIconUrl(name) resolves an SVG URL from images/icons/
//   4. Endpoint icons   — getEndpointIcon(systemName, hotValue) resolves hot/cold SVG
//
// Glyph artwork lives in images/icons/system/*.svg — one cleaned file per glyph,
// loaded at build time and resolved by name through _FILE_MAP + _d(). To add or
// swap an icon: drop its .svg in system/, run scripts/normalize-icons.mjs, add a
// _FILE_MAP entry, and wire a named export. The protocol badges are ordinary
// glyphs too (line-art, currentColor); only the data-driven sets (tile,
// endpoint/service) stay file-based via <img>, since those are multicolor art.
//
// ICON ARTWORK CREDIT: every vendored glyph comes from ONE set — Lucide (parts
// of which derive from Feather). It was not always so: this comment used to name
// Bootstrap, Microsoft and Iconscout as well, and stayed that way after those
// glyphs had been deliberately removed — so the file was crediting sources no
// longer present while THIRD_PARTY_LICENSES.md credited only Lucide. Two files
// disagreeing about provenance is the failure worth avoiding here, since the
// notices file is the one with legal effect. Verified 2026-08-11: all 168 files
// under images/icons/ are 24×24, fill="none", stroke="currentColor",
// stroke-width="2" — Lucide's geometry, no other set's. (The four added since
// the previous count are the volume set, Lucide like the rest, so the notices
// file needed no new section.)
//
// ⚠ SINGLE-SOURCE IS A PROPERTY TO PRESERVE, not just a fact. Adding a glyph
// from anywhere but Lucide means adding a section to
// ../../../THIRD_PARTY_LICENSES.md in the same commit — the notices file is
// what the license obliges us to keep true, and this comment is not a
// substitute for it.
//
// The protocol lettermarks (Matter/Thread/YoLink) are our own placeholders, not
// vendored — see the first-party section of the notices file for why they must
// not be swapped for the official logos.

// The app's icon sizes — THE single source of truth for every icon size in
// the app. Every icon renders at one of these, whether it's an inline <svg>
// (via Glyph's `size` prop, defaulting here) or an <img>/masked logo sized by
// CSS. CSS can't read a JS constant, so applyIconSizeVars() mirrors these into
// the matching --icon-size / --icon-size-sm / --icon-size-lg custom properties
// at boot — that is the ONLY definition of those CSS vars, so they can never
// drift apart.
//   • ICON_SIZE_XS — glyphs sitting INSIDE a corner pip. The .status-pip disc is
//                    itself sized off ICON_SIZE_SM, so anything it CONTAINS has
//                    to sit a rung below it: the Thread repeater pip, the
//                    group/kit marker on a picklist option.
//                    ★ THE BOTTOM RUNG, and the disc's floor because of it: a
//                    pip cannot be shrunk to ICON_SIZE_XS, because that is what
//                    it HOLDS. A context that needs a smaller pip derives the
//                    diameter from this rung plus the ring instead of taking a
//                    lower one — see --pip-size / .card-flow--device in
//                    index.css, the one place that does.
//   • ICON_SIZE    — the default: standalone/tappable icons, identity-row
//                    badges (protocol / thread / wifi / battery), buttons.
//                    ★ The device family (device / group / kit card) renders
//                    these one rung DOWN — see .card-flow--device in index.css.
//                    That is a context picking a lower rung, not a size of its
//                    own, so the ladder here is unchanged and the defaults
//                    above still describe every other surface.
//   • ICON_SIZE_SM — icons sitting inline with text: count pills, corner
//                    badges (e.g. subsystem status pips), disclosure carets,
//                    dense event-log glyphs.
//   • ICON_SIZE_LG — emphasized standalone icons that need to read at a glance,
//                    e.g. the System Settings subsystem-status row.
// Only the service/device-type artwork (getServiceIcon / getEndpointIcon) sits
// outside this set — those are photographic-style images, not UI glyphs.
import { useT } from '../context/I18nContext.jsx';
import StatusPip from '../parts/statusPip.jsx';

export const ICON_SIZE_XS = 10;
export const ICON_SIZE    = 23;
export const ICON_SIZE_SM = 18;
export const ICON_SIZE_LG = 30;
const _STROKE = 1.5;
// The protocol lettermarks (Matter/Thread/YoLink) are simple 1–2 stroke letters,
// so they carry a heavier weight than the detailed UI glyphs and read as solid
// badges. One value, shared by ProtoBadge and ThreadBadge.
const _PROTO_STROKE = 2.5;

// Mirror the size constants into CSS custom properties so CSS-sized icons
// (.card-icon, .btn-icon--small, .tile-btn-icon)
// resolve to the exact same values as the JS `size` prop.
// Called once at boot from main.jsx — no CSS-side literal exists, so there's
// nothing to keep in sync.
export function applyIconSizeVars(root = document.documentElement) {
    root.style.setProperty('--icon-size-xs', `${ICON_SIZE_XS}px`);
    root.style.setProperty('--icon-size', `${ICON_SIZE}px`);
    root.style.setProperty('--icon-size-sm', `${ICON_SIZE_SM}px`);
    root.style.setProperty('--icon-size-lg', `${ICON_SIZE_LG}px`);
}

// Base inline-SVG renderer. Every glyph carries the `.icon` class, so its color
// comes from the centralized icon-color system in index.css (default brand
// color, --icon-color container overrides, or a `tone` modifier here). props
// spread last so callers can still override size, strokeWidth, fill, style, etc.
function Glyph({ d, size = ICON_SIZE, strokeWidth = _STROKE, tone, className, ...props }) {
    const cls = ['icon', tone && `icon--${tone}`, className].filter(Boolean).join(' ');
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width={size}
            height={size}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeLinejoin="round"
            className={cls}
            dangerouslySetInnerHTML={{ __html: d }}
            {...props}
        />
    );
}

// ── File-backed glyphs ────────────────────────────────────────────────────────
// Every glyph's artwork lives in images/icons/system/*.svg, loaded as raw
// strings at build time (no runtime fetch, no new dep). _d(key) resolves the
// inner markup by name; <Glyph> owns viewBox, size, stroke-width and
// currentColor, so the files stay bare geometry.
const _SYSTEM_SVGS = import.meta.glob('../../images/icons/system/*.svg', { eager: true, query: '?raw', import: 'default' });

// Icon key → system filename (no extension). Comments flag the few where the
// file is a deliberate variant of the glyph the key name implies.
const _FILE_MAP = {
    // A Range: bands over a reading, read off like a dial.
    Gauge:               'gauge',
    // A calculated attribute: worked out from others (dew point).
    Calculator:          'calculator',
    // Action / UI glyphs
    EllipsisVertical:    'ellipsis-vertical',
    Logs:                'logs',
    ArrowRight:          'arrow-right',
    ArrowLeft:           'arrow-left',
    ArrowLeftToLine:     'arrow-left-to-line',
    ArrowDownNarrowWide: 'arrow-down-narrow-wide',
    ArrowUpDown:         'arrow-down-up',       // variant: down-up in place of up-down
    ChevronRightIcon:    'chevron-right',
    CirclePlus:          'circle-plus',
    Plus:                'plus',
    Minus:               'minus',
    Undo:                'undo-2',
    Redo:                'redo-2',
    Check:               'check',
    X:                   'x',
    Pencil:              'pencil',
    Trash2:              'trash-2',
    Copy:                'copy',
    CornerDownRight:     'corner-down-right',
    Play:                'play',
    Power:               'power',
    Zap:                 'zap',
    CirclePause:         'circle-pause',
    Eye:                 'eye',
    EyeOff:              'eye-closed',           // variant: closed-lid in place of eye-off
    Lock:                'lock',
    Hand:                'hand',
    FingerprintPattern:  'fingerprint-pattern',
    Building:            'building',
    Timer:               'timer',
    Braces:              'braces',
    NotebookPen:         'notebook-pen',
    StickyNote:          'sticky-note',
    Archive:             'archive',
    ArchiveRestore:      'archive-restore',
    Funnel:              'filter',               // Lucide renamed filter -> funnel; same glyph
    Settings2:           'settings-2',
    ServerCog:           'server-cog',
    Server:              'server',
    Activity:            'activity',
    Share2:              'share-2',
    Group:               'toolbox',
    HandPlatter:         'hand-platter',
    LayoutGrid:          'layout-grid',
    HardHat:             'hard-hat',
    ChartSpline:         'chart-spline',
    // Sensor History's readings, as a table rather than a chart.
    Table:               'table',
    Clapperboard:        'clapperboard',
    CalendarClock:       'calendar-clock',
    // The Reminders tab's three views: days with reminders, the month as a
    // grid, every day as a list.
    Bell:                'bell',
    CalendarDays:        'calendar-days',
    List:                'list',
    // A to-do item's due date (user, 2026-12-09).
    CalendarCheck:       'calendar-check',
    // The Calendar's categories.
    Tag:                 'tag',
    // Snooze a line on Coming Up (user, 2026-12-22).
    AlarmClock:          'alarm-clock',
    Curve:               'spline',
    Wand:                'wand',
    Handshake:           'handshake',
    TriangleAlert:       'triangle-alert',
    Triangle:            'triangle',
    MapPin:              'map-pin',
    RectangleHorizontal: 'rectangle-horizontal',
    ListTodo:            'list-todo',
    User:                'user-round',           // variant: rounded single user
    Users:               'users-round',          // variant: rounded users
    shieldCheck:         'shield-check',
    // Toggle / state pairs
    Heart:               'heart',
    Star:                'star',
    Circle:              'circle',
    CircleCheck:         'circle-check-big',     // variant: only the "big" file present
    Cloud:               'cloud',
    RadioTower:          'radio-tower',
    Router:              'router',
    CloudOff:            'cloud-off',
    // Battery / wifi indicators (value-driven)
    BatteryFull:         'battery-full',
    BatteryMedium:       'battery-medium',
    BatteryLow:          'battery-low',
    BatteryWarning:      'battery-warning',
    Wifi:                'wifi',
    WifiHigh:            'wifi-high',
    WifiLow:             'wifi-low',
    WifiZero:            'wifi-zero',
    Bluetooth:           'bluetooth',
    Database:            'database',
    Network:             'network',
    Mail:                'mail',
    RotateCcw:           'rotate-ccw',
    ArrowDownToDot:      'arrow-down-to-dot',
    Globe:               'globe',
    // volume-2 (speaker + two arcs), not the bare `volume` cone: this icon's
    // job on the Monitor is "can the box make a noise", and a cone with no
    // sound coming off it reads as MUTED — the same glyph family carries
    // volume-off for exactly that meaning.
    Volume:              'volume-2',
    Speech:              'speech',
    Device:              'tablet',
    Save:                'save',
    SliderVertical:      'git-commit-vertical',
    Repeat:              'repeat',
    // A sound that loops — plays for a set time, not a count. NOT Repeat: a
    // looping sound is the one a Play does not offer Repeat for.
    Infinity:            'infinity',
    Info:                'info',
    // Protocol badge lettermarks (our own placeholders, not vendored logos)
    MatterLogo:          'matter-logo',
    ThreadLogo:          'thread-logo',
    YoLinkLogo:          'yolink-logo',
};

// Pulls the inner markup out of a raw <svg> string. The files are pre-cleaned
// by scripts/normalize-icons.mjs to one canonical form (24×24 viewBox, bare
// geometry, no per-element fill/stroke), so <Glyph>'s svg attributes and caller
// props own color and stroke — nothing to sanitize here. Cached per key.
const _glyphCache = {};
function _fileGlyph(key) {
    if (key in _glyphCache) return _glyphCache[key];
    const file = _FILE_MAP[key];
    const raw  = file && _SYSTEM_SVGS[`../../images/icons/system/${file}.svg`];
    _glyphCache[key] = raw
        ? raw.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '').trim()
        : null;
    return _glyphCache[key];
}

// Resolves a glyph's inner markup by key, from its system/*.svg file.
function _d(key) {
    return _fileGlyph(key);
}

// ── Action / UI icons ─────────────────────────────────────────────────────────
export const MenuIcon             = (props) => <Glyph d={_d('EllipsisVertical')} {...props} />;
export const ForwardIcon          = (props) => <Glyph d={_d('ArrowRight')} {...props} />;
export const RepeatIcon           = (props) => <Glyph d={_d('Repeat')} {...props} />;
export const LoopIcon             = (props) => <Glyph d={_d('Infinity')} {...props} />;
export const BackIcon             = (props) => <Glyph d={_d('ArrowLeft')} {...props} />;
export const AddIcon              = (props) => <Glyph d={_d('CirclePlus')} {...props} />;
// NAMED FOR WHAT THEY DO, not for their shape: these step a VALUE up or down —
// the nudge buttons flanking a HoldSlider. AddIcon above is the circled plus
// that means "make a new record", which is a different verb wearing a similar
// glyph, and borrowing it here would put "add" on a control that adds nothing.
export const IncreaseIcon         = (props) => <Glyph d={_d('Plus')} {...props} />;
export const DecreaseIcon         = (props) => <Glyph d={_d('Minus')} {...props} />;
// Take back / put back the last change to typed text (the note editor's bar).
export const UndoIcon             = (props) => <Glyph d={_d('Undo')} {...props} />;
export const RedoIcon             = (props) => <Glyph d={_d('Redo')} {...props} />;
export const EditIcon             = (props) => <Glyph d={_d('Pencil')} {...props} />;
// The record of what happened — a LOG, not a list: it opens the event history,
// never a picklist of things to choose from.
export const LogsIcon             = (props) => <Glyph d={_d('Logs')} {...props} />;
// Opens the WiFi networks this server hears, to choose one by name. A BUTTON,
// not a reading: signal strength is WifiIcon, which draws from the same glyphs.
export const WifiListIcon         = (props) => <Glyph d={_d('Wifi')} {...props} />;
// The floppy disk: pressing it KEEPS something — an editor's header Save, or a
// typed name or a sheet on a save-as-you-go page. A press that only puts a
// change into a draft is CheckIcon (design/Save_Rules_Design.md rule 5).
export const SaveIcon             = (props) => <Glyph d={_d('Save')} {...props} />;
export const CancelIcon           = (props) => <Glyph d={_d('X')} {...props} />;
export const DeleteIcon           = (props) => <Glyph d={_d('Trash2')} {...props} />;
export const CopyIcon             = (props) => <Glyph d={_d('Copy')} {...props} />;
export const MoveIcon             = (props) => <Glyph d={_d('CornerDownRight')} {...props} />;
export const CornerDownRightIcon  = (props) => <Glyph d={_d('CornerDownRight')} {...props} />;
export const DragIcon             = (props) => <Glyph d={_d('ArrowUpDown')} {...props} />;
export const RunIcon              = (props) => <Glyph d={_d('Play')} {...props} />;
// The edge marker on a row that slides (SwipeHints in rowSwipe.jsx). Fill only,
// no stroke — the corners are rounded in Lucide's path itself — so CSS can bring
// it in from nothing over the hold (fill-opacity). The bottom size rung.
export const SwipeHintIcon        = (props) => <Glyph d={_d('Triangle')} size={ICON_SIZE_XS} stroke="none" fill="currentColor" {...props} />;
// The thermostat's setpoint arrows: ONE triangle, turned over for `down`, so the
// two cannot differ. As text (▲ ▼) each came from whatever font the device had.
export const SetpointArrowIcon    = ({ down = false, ...props }) => (
    <Glyph d={_d('Triangle')} stroke="none" fill="currentColor" style={down ? { transform: 'rotate(180deg)' } : undefined} {...props} />
);
export const FavoriteIcon         = (props) => <Glyph d={_d('Heart')} fill="none" {...props} />;
export const FavoriteFilledIcon   = (props) => <Glyph d={_d('Heart')} fill="currentColor" {...props} />;
export const LocationIcon         = (props) => <Glyph d={_d('MapPin')} {...props} />;
export const PowerIcon            = (props) => <Glyph d={_d('Power')} {...props} />;
export const EnabledIcon          = (props) => <Glyph d={_d('Zap')} {...props} />;
export const PauseIcon            = (props) => <Glyph d={_d('CirclePause')} {...props} />;
export const ChevyRightIcon       = (props) => <Glyph d={_d('ChevronRightIcon')} {...props} />;
export const BeginningIcon        = (props) => <Glyph d={_d('ArrowLeftToLine')} {...props} />;
export const DeviceIcon           = (props) => <Glyph d={_d('Device')} {...props} />;
export const GroupIcon            = (props) => <Glyph d={_d('LayoutGrid')} {...props} />;
export const KitIcon              = (props) => <Glyph d={_d('Group')} {...props} />;
export const ServiceIcon          = (props) => <Glyph d={_d('HandPlatter')} {...props} />;

// The kinds this product sorts everything it controls into, and the glyph each
// one is known by. ONE registry because the same kinds are named in several
// places — the tabs on the Devices page, a card's title, the hero on a detail
// page — and a kind wearing one picture in a tab and another in a hero is two
// kinds to whoever is reading. Keyed by the kind's own word; the test that
// reads it off a device POJO lives with the other device-shaped presentation,
// in deviceComponents.jsx.
// `service` has no tab: it is worn by a service card standing on its own (a
// favourite on Home), where the card is the service rather than its device.
export const KIND_ICONS = { device: DeviceIcon, group: GroupIcon, kit: KitIcon, service: ServiceIcon };
export const ActionIcon           = (props) => <Glyph d={_d('Clapperboard')} {...props} />;
export const WatchIcon          = (props) => <Glyph d={_d('Eye')} {...props} />;
// THE WHOLE OF TIME, all three kinds — the menu row that opens the Schedules
// page, and nothing narrower. A Do has its own glyph below (SCHEDULE_ICONS): a
// calendar-clock fits an Allow just as well, so using it for a Do says only
// "something time-based" exactly where the kind is the point.
export const ScheduleIcon         = (props) => <Glyph d={_d('CalendarClock')} {...props} />;
export const CurveIcon            = (props) => <Glyph d={_d('Curve')} {...props} />;

// The three kinds of schedule, and the glyph each is known by. ONE registry for
// the same reason KIND_ICONS is one: the tabs name them, and anything that
// later marks a Do or an Allow beside a name has to reach for the same picture.
//
// The Curve entry is CurveIcon itself — the spline that already stands for a
// curve everywhere else, including the event log's origin marks. A second
// spline would be a second curve.
//
// ★ THE WAND IS THE Do EVERYWHERE, not just on the tab: the event log's
// schedule_do origin, the Controls lens's invoker rows, the behaviour count
// pills, and a time-only watch's row glyph all read from here. The
// calendar-clock they used to wear says "a schedule" — which is equally true of
// an Allow, so it could not tell the two apart in the one place a reader has to.
export const ScheduleDoIcon       = (props) => <Glyph d={_d('Wand')} {...props} />;
export const ScheduleAllowIcon    = (props) => <Glyph d={_d('Handshake')} {...props} />;
export const SCHEDULE_ICONS = { do: ScheduleDoIcon, allow: ScheduleAllowIcon, curve: CurveIcon };
export const SliderIcon           = (props) => <Glyph d={_d('SliderVertical')} {...props} />;
// Something is WRONG with this record — the mark that fronts a reason line.
// Named for the product's word ("Current Issues", the System Problems page).
export const IssueIcon            = (props) => <Glyph d={_d('TriangleAlert')} {...props} />;
export const SettingsIcon         = (props) => <Glyph d={_d('Settings2')} {...props} />;
// The developer's own corner of a page — the Device Catalog / Properties /
// Control links, which are tools for the person BUILDING the system rather than
// for the person living in the house.
export const DeveloperIcon        = (props) => <Glyph d={_d('HardHat')} {...props} />;
// A sensor's readings over TIME. Not CurveIcon (a spline too): that one is the
// Curve entity, a schedule that drives a level, and borrowing it here would put
// a thing the user can edit on a card that only reports.
export const SensorHistoryIcon    = (props) => <Glyph d={_d('ChartSpline')} {...props} />;
export const TableIcon            = (props) => <Glyph d={_d('Table')} {...props} />;
export const RangeIcon            = (props) => <Glyph d={_d('Gauge')} {...props} />;
export const CalcIcon             = (props) => <Glyph d={_d('Calculator')} {...props} />;
export const InfoIcon             = (props) => <Glyph d={_d('Info')} {...props} />;
export const ServerConfigIcon     = (props) => <Glyph d={_d('ServerCog')} {...props} />;
// THIS SERVER ITSELF, as the maker or the home of a thing: a system routine
// (made by the server, not a person) and the Local protocol (the server's own
// outputs). Not ServerConfigIcon — the cog is its settings.
export const ServerIcon           = (props) => <Glyph d={_d('Server')} {...props} />;
export const SystemMonitorIcon    = (props) => <Glyph d={_d('Activity')} {...props} />;
export const BluetoothIcon        = (props) => <Glyph d={_d('Bluetooth')} {...props} />;
export const DatabaseIcon         = (props) => <Glyph d={_d('Database')} {...props} />;
export const NetworkIcon          = (props) => <Glyph d={_d('Network')} {...props} />;
export const MailIcon             = (props) => <Glyph d={_d('Mail')} {...props} />;
export const BackupIcon           = (props) => <Glyph d={_d('RotateCcw')} {...props} />;
// Updates coming down onto the machine — the Monitor's os_updates subsystem.
export const OsUpdatesIcon        = (props) => <Glyph d={_d('ArrowDownToDot')} {...props} />;
// The server reached from anywhere — the Monitor's remote_access subsystem.
export const GlobeIcon            = (props) => <Glyph d={_d('Globe')} {...props} />;
// SOUND COMING OUT OF A SPEAKER — the Monitor's local_audio subsystem, which is
// the host's own outputs. Deliberately a speaker and not a bell: this icon says
// whether the server can make a noise at all, not that something sounded.
export const VolumeIcon           = (props) => <Glyph d={_d('Volume')} {...props} />;
// The SPEECH service (Piper), not the speaker it comes out of. A head
// talking rather than a second speaker glyph, because the two sit beside each
// other on the Monitor and answer different questions — whether the box has an
// output at all, and whether it can put words through one.
export const SpeechIcon           = (props) => <Glyph d={_d('Speech')} {...props} />;
export const UserAdminIcon        = (props) => <Glyph d={_d('Users')} {...props} />;
export const UserActionIcon       = (props) => <Glyph d={_d('User')} {...props} />;
export const AccountIcon          = (props) => <Glyph d={_d('User')} {...props} />;
export const HandIcon             = (props) => <Glyph d={_d('Hand')} {...props} />;
// How a door was opened. Named for the METHOD, not the artwork — the glyph for
// a code entered at the lock is a building, which is a choice about pictures and
// not about meaning, and a caller asking for "keypad" should keep working if
// that picture is ever swapped.
export const FingerprintIcon      = (props) => <Glyph d={_d('FingerprintPattern')} {...props} />;
export const KeypadIcon           = (props) => <Glyph d={_d('Building')} {...props} />;
export const ButtonIcon           = (props) => <Glyph d={_d('RectangleHorizontal')} {...props} />;
export const TimerIcon            = (props) => <Glyph d={_d('Timer')} {...props} />;
export const TokenIcon            = (props) => <Glyph d={_d('Braces')} {...props} />;
export const NotesIcon            = (props) => <Glyph d={_d('NotebookPen')} {...props} />;
// The header's Quick Note button — a jot, distinct from the Organizer's
// notebook it files into (user, 2026-12-09).
export const QuickNoteIcon        = (props) => <Glyph d={_d('StickyNote')} {...props} />;
export const LockIcon             = (props) => <Glyph d={_d('Lock')} {...props} />;
export const EyeIcon              = (props) => <Glyph d={_d('Eye')} {...props} />;
export const EyeOffIcon           = (props) => <Glyph d={_d('EyeOff')} {...props} />;
export const ShareIcon            = (props) => <Glyph d={_d('Share2')} {...props} />;
export const CircleIcon           = (props) => <Glyph d={_d('Circle')} {...props} />;
export const CircleCheckIcon      = (props) => <Glyph d={_d('CircleCheck')} {...props} />;
// A plain check: Done on a sub-form whose change goes into an editor's draft,
// kept only by the header Save. Nothing is written when it is pressed, which is
// why it is not SaveIcon (design/Save_Rules_Design.md rule 5). CircleCheckIcon
// is a note's checkbox.
export const CheckIcon            = (props) => <Glyph d={_d('Check')} {...props} />;
export const UnsyncedIcon         = (props) => <Glyph d={_d('CloudOff')} {...props} />;
// A border router on the network map: this server's own mark when it is one.
export const BorderRouterIcon     = (props) => <Glyph d={_d('RadioTower')} {...props} />;
// The router and its Wi-Fi on the network map.
export const RouterIcon           = (props) => <Glyph d={_d('Router')} {...props} />;
// A vendor's cloud on the network map.
export const VendorCloudIcon      = (props) => <Glyph d={_d('Cloud')} {...props} />;
export const TodoListIcon         = (props) => <Glyph d={_d('ListTodo')} {...props} />;
export const StarIcon             = (props) => <Glyph d={_d('Star')} fill="none" {...props} />;
export const StarFilledIcon       = (props) => <Glyph d={_d('Star')} fill="currentColor" {...props} />;
export const FilterIcon           = (props) => <Glyph d={_d('Funnel')} {...props} />;
export const SortIcon             = (props) => <Glyph d={_d('ArrowDownNarrowWide')} {...props} />;
export const ArchiveIcon          = (props) => <Glyph d={_d('Archive')} {...props} />;
export const UnarchiveIcon        = (props) => <Glyph d={_d('ArchiveRestore')} {...props} />;
// The Reminders tab's three views: days with reminders, the month as a grid,
// every day as a list. Not ScheduleIcon: that calendar-clock is the whole of
// time (the Schedules page); a reminder is a day a person wants to remember.
export const ReminderIcon         = (props) => <Glyph d={_d('Bell')} {...props} />;
export const CalendarGridIcon     = (props) => <Glyph d={_d('CalendarDays')} {...props} />;
export const EveryDayIcon         = (props) => <Glyph d={_d('List')} {...props} />;
// A to-do item's due date: a day on the calendar with a check, never the
// Month view's grid of days.
export const DueIcon              = (props) => <Glyph d={_d('CalendarCheck')} {...props} />;

// The Calendar's categories: a word tied to a thing, in a colour.
export const CategoryIcon         = (props) => <Glyph d={_d('Tag')} {...props} />;

// Snooze: put a line on Coming Up away until later. An alarm clock, not the
// timer's stopwatch, which counts down to something a device does.
export const SnoozeIcon           = (props) => <Glyph d={_d('AlarmClock')} {...props} />;
export const ModeIcon             = (props) => <Glyph d={_d('shieldCheck')} {...props} />;

// FavoriteButton — single source of truth for the favorite toggle button.
// Renders nothing when onToggle is not provided.
// Filled heart uses the amber accent tone; empty heart uses the icon default.
// `on` answers "is it on Home" for a thing that is not a favourite record (the
// derived High Priority card, which is a setting); otherwise `favorites` does.
export function FavoriteButton({ cid, favorites, onToggle, on }) {
    const { t } = useT();
    if (!onToggle) return null;
    const isFav = on ?? favorites?.has(cid);
    return (
        <button
            className="btn btn-icon"
            title={isFav ? t('common.remove_favorite') : t('common.add_favorite')}
            onClick={e => { e.stopPropagation(); onToggle(cid); }}
        >
            {isFav
                ? <FavoriteFilledIcon tone="accent-amber" />
                : <FavoriteIcon />}
        </button>
    );
}

// ── Semantic / domain icons ───────────────────────────────────────────────────

// BatteryIndicator — battery level icon for devices that report it. Sits in the
// device identity row, so it is ICON_SIZE like its ProtoBadge /
// ThreadBadge / WifiIcon siblings. Low and critical levels stroke the danger tone.
// `title` defaults to the percentage, as WifiIcon's does to the RSSI.
export function BatteryIndicator({ percent, title }) {
    if (percent == null) return null;
    const n = Number(percent);
    const { d, tone } =
        n <= 10 ? { d: _d('BatteryWarning'), tone: 'danger' } :
        n <= 30 ? { d: _d('BatteryLow'),     tone: 'danger' } :
        n <= 60 ? { d: _d('BatteryMedium'),  tone: undefined } :
                  { d: _d('BatteryFull'),    tone: undefined };
    return (
        <span title={title ?? `Battery: ${n}%`} style={{ display: 'flex' }}>
            <Glyph d={d} strokeWidth={_STROKE} tone={tone} />
        </span>
    );
}

// Signal-strength bands per radio technology. RSSI (dBm) is negative; higher
// (closer to 0) is stronger. Each entry is [floor, glyph, color?]; the first
// floor the value meets wins, otherwise the WifiZero fallback. WiFi bottoms out
// around -90, but LoRa carries much further — down to about -110 — so
// it gets its own, wider band spread instead of being squeezed into the WiFi
// thresholds. The weakest band strokes red like a low battery.
const _RSSI_BANDS = {
    WiFi: [[-50, 'Wifi'], [-65, 'WifiHigh'], [-75, 'WifiLow', 'danger']],
    LoRa: [[-70, 'Wifi'], [-90, 'WifiHigh'], [-105, 'WifiLow', 'danger']],
    // Thread's own link-quality bands (margin > 20 / > 10 / > 2 dB, the
    // server's ThreadBorderRouter.js) read against a 2.4 GHz 802.15.4 noise floor of about
    // -100 dBm, so the bars agree with the Mesh card's Strong / Good / Weak.
    Thread: [[-80, 'Wifi'], [-90, 'WifiHigh'], [-98, 'WifiLow', 'danger']],
};

// A reading's band as a 3 (strongest) … 0 (below the weakest) quality — the
// Network card's line style, read from the same table the badge is, so a line
// and its device's badge never disagree about how strong a link is.
export function rssiQuality(rssi, radio) {
    if (rssi == null || !_RSSI_BANDS[radio]) return null;
    const i = _RSSI_BANDS[radio].findIndex(([floor]) => Number(rssi) >= floor);
    return i === -1 ? 0 : 3 - i;
}

// The signal a device's badge shows, and the band table it is read against:
// its own radio's RSSI, else — on a mesh — the weakest hop to the border
// router. A device has one or the other. THE rule, so a kit's weakest member
// is chosen by the same reading its own badge draws. `radio` is the device's
// `signal_radio`: which radio its own RSSI is measured on is its adapter's to
// say, never the client's to guess from the protocol.
export function signalOf(radio, wifiRssi, meshRssi) {
    if (wifiRssi != null) return { rssi: wifiRssi, radio: radio ?? 'WiFi', mesh: false };
    if (meshRssi != null) return { rssi: meshRssi, radio: 'Thread', mesh: true };
    return null;
}

// WifiIcon — signal-strength indicator mapping RSSI (dBm) to one of four glyphs.
// The band table is chosen by radio so LoRa isn't judged on WiFi thresholds.
// Identity-row sibling of BatteryIndicator; defaults to ICON_SIZE.
// `title` defaults to the RSSI readout; pass null where the caller already
// labels the icon (a nested title would mask the outer one on hover).
// `radio` names the band table ('WiFi' when absent — this machine's own link).
export function WifiIcon({ rssi, radio: radio_ = null, size = ICON_SIZE, title }) {
    if (rssi == null) return null;
    const n = Number(rssi);
    const radio = radio_ ?? 'WiFi';
    const band = _RSSI_BANDS[radio].find(([floor]) => n >= floor);
    const glyph = band?.[1] ?? 'WifiZero';    // below the weakest band → no signal
    const tone = band ? band[2] : 'danger';   // weakest band and no-signal stroke danger
    return (
        <span
            title={title === undefined ? `${radio} RSSI: ${n} dBm` : (title ?? undefined)}
            style={{ display: 'flex' }}
        >
            <Glyph d={_d(glyph)} size={size} strokeWidth={_STROKE} tone={tone} />
        </span>
    );
}

// ── Protocol icons ────────────────────────────────────────────────────────────
// ProtoBadge / ThreadBadge render the protocol lettermark as an ordinary Glyph —
// line-art in currentColor, so it inherits --icon-color and sits identically
// beside the Wi-Fi / battery glyphs in the same badge row. Unknown protocols
// fall back to a text label (styled by .card-icon).

const _PROTOCOL_GLYPHS = {
    Matter: 'MatterLogo',
    YoLink: 'YoLinkLogo',
};

// A protocol's lettermark as an ordinary icon component ({ size, … }), or null
// for a protocol with none — where ProtoBadge would print the name instead,
// which beside the name itself (a tab) would say it twice. Cached, so a caller
// gets the same component every render.
const _protocolIcons = {};
export function protocolIcon(protocol) {
    if (!_PROTOCOL_GLYPHS[protocol]) return null;
    return _protocolIcons[protocol] ??= (props) => <ProtoBadge protocol={protocol} {...props} />;
}

export function ProtoBadge({ protocol, size = ICON_SIZE, className }) {
    const key = _PROTOCOL_GLYPHS[protocol];
    if (key) return <Glyph d={_d(key)} size={size} strokeWidth={_PROTO_STROKE} className={className} />;
    return <span className={className ?? 'card-icon'}>{protocol}</span>;
}

// ThreadBadge renders the Thread lettermark for devices on a Thread network. When
// the node takes part in mesh routing it carries a small "repeat" pip in the
// corner, colored by its role from the SAME --status-* tokens the subsystem
// strip uses: sage/--status-up = 'active' (Router/Leader, forwarding traffic
// now), slate/--status-off = 'standby' (REED, router-capable and promoted only
// when the mesh needs it). The tooltip names the state, so the distinction never
// leans on hue alone. repeaterRole null → no pip.
//
// `elsewhere` — the device is on another Thread network than the one this
// server chose — is said in words (the tooltip text, passed in) and drawn as
// the degraded "!" disc in the OTHER corner, so the two never overlap. A shape,
// never only a hue: the owner is red/green colour impaired.
export function ThreadBadge({ isThread, repeaterRole = null, elsewhere = null, size = ICON_SIZE }) {
    if (!isThread) return null;
    const repeater = repeaterRole === 'active' || repeaterRole === 'standby';
    if (!repeater && !elsewhere) {
        return (
            <span title="Thread" style={{ display: 'inline-flex' }}>
                <Glyph d={_d('ThreadLogo')} size={size} strokeWidth={_PROTO_STROKE} />
            </span>
        );
    }
    const label = [
        repeater && (repeaterRole === 'active' ? 'Thread repeater (active)' : 'Thread repeater (standby)'),
        elsewhere,
    ].filter(Boolean).join(' · ');
    return (
        <span className={`thread-badge--repeater${repeater ? ` thread-badge--repeater-${repeaterRole}` : ''}`} title={label} aria-label={label}>
            <Glyph d={_d('ThreadLogo')} size={size} strokeWidth={_PROTO_STROKE} />
            {repeater && (
                <span className="status-pip thread-repeater-pip" aria-hidden="true">
                    <Glyph d={_d('Repeat')} size={ICON_SIZE_XS} strokeWidth={2.5} />
                </span>
            )}
            {elsewhere && <StatusPip state="degraded" className="status-pip--secondary thread-repeater-pip" />}
        </span>
    );
}

// ── Tile icons ────────────────────────────────────────────────────────────────
// Resolves a tile-bar icon URL by name (case-insensitive): a curated user/ icon
// first (the user's own picks win on a name clash), then any system/ icon, and
// finally the generic shield-check default so every tile keeps a uniform size
// even when no specific icon resolves.
//
// Both things drawn as a tile store a bare name in this set: a mode's `icon`
// column and a routine's (migration 2071).
const _iconModules = import.meta.glob(
    ['../../images/icons/user/*.svg', '../../images/icons/system/*.svg'],
    { eager: true, query: '?url', import: 'default' },
);
const _ICON_DEFAULT = '../../images/icons/system/shield-check.svg';

export function getIconUrl(name) {
    const key = (name || '').toLowerCase();
    return _iconModules[`../../images/icons/user/${key}.svg`]
        ?? _iconModules[`../../images/icons/system/${key}.svg`]
        ?? _iconModules[_ICON_DEFAULT]
        ?? null;
}

// Renders a chosen icon from the curated set — the artwork a tile shows, minus
// the bar's dim/active opacity states, for picklists and list rows that need it
// next to a name. `icon` is the bare name an IconPicker stores (a mode's `icon`
// column, a routine's).
//
// ⚠ NOTHING CHOSEN DRAWS NOTHING. getIconUrl() answers every name — including
// the empty string — with the shield-check default, so a caller whose icon is
// optional (a routine's is) would otherwise print the same placeholder on every
// row that never picked one. The guard is here rather than at each call site.
export function ChosenIcon({ icon, style }) {
    if (!icon) return null;
    const url = getIconUrl(icon);
    if (!url) return null;
    return <span className="tile-btn-icon" aria-hidden="true"
        style={{ '--tile-icon-url': `url("${url}")`, opacity: 1,
            backgroundColor: 'var(--icon-color, var(--icon-default))', ...style }} />;
}

// A specific mode's glyph. A mode ALWAYS draws one — the name is the fallback,
// and the default artwork behind it is deliberate here, which is exactly the
// case ChosenIcon's guard excludes.
export function ModeGlyph({ mode }) {
    return <ChosenIcon icon={mode?.icon || mode?.name} />;
}

// Curated user/ icons offered in the icon picker → [{ name, url }] sorted.
export function getIconChoices() {
    const prefix = '../../images/icons/user/';
    return Object.entries(_iconModules)
        .filter(([p]) => p.startsWith(prefix))
        .map(([p, url]) => ({ name: p.slice(prefix.length).replace('.svg', ''), url }))
        .sort((a, b) => a.name.localeCompare(b.name));
}

// ── Endpoint icons ────────────────────────────────────────────────────────────
// serviceImageKey — the ONE definition of which image a service wears.
// getEndpointIcon — resolves a variant SVG URL from a raw image key.
// getServiceIcon — service-aware entry point: use this at all call sites.
// Which variant (hot, cold, …) is shared/ImageStates.js pickImageState.

export function getEndpointIcon(typeKey, variant) {
    // variant: a suffix string ('hot', 'cold', 'ac', …) or the legacy hot flag
    // (1 → hot, anything else → cold) still passed by simple call sites.
    const suffix   = typeof variant === 'string' ? variant : (variant === 1 ? 'hot' : 'cold');
    const safeName = typeKey?.replace(/[/ ]/g, '') ?? typeKey;
    return new URL(`../../images/service_images/${safeName}-${suffix}.svg`, import.meta.url).href;
}

/**
 * The image key a service wears — the only place this is decided.
 *
 * TWO levels, most specific first:
 *   1. service_image         — the per-service override the user picked
 *   2. service_image_default — endpoint_type_dict's image for the device type
 *
 * ★ THERE IS NO THIRD LEVEL. A type key was once tried as a filename when both
 * of these were null — DimmableLight the type finding DimmableLight-hot.svg by
 * spelling alone. That was an unwritten contract between a text column and a
 * directory listing, and it failed silently in both directions: 78 of 103 types
 * matched nothing (and paid the _missingIcons 404 round trip to find out), while
 * four complete image pairs — CeilingFan, ColorLight, Garage, GarageRemote —
 * could not be reached by ANY device, because `Fan`, `ColorTemperatureLight` and
 * `GarageDoor` are not spelled like their own artwork. Nobody noticed for the
 * same reason the override bug went unnoticed: a missing picture is not an error.
 * endpoint_type_dict.service_image is now the whole type-level answer, set in the
 * Device Catalog; null there means NO ARTWORK, and callers render their fallback.
 *
 * The server ships both levels SEPARATELY and collapses neither, so that
 * `service_image` means the override and nothing else — an editor (the Service
 * Settings row, the image picker) has to be able to tell "no override, showing
 * the type default" from "pinned to this image", and a single pre-collapsed
 * field cannot say which it is.
 *
 * Anything that shows a service image — a card, a picklist row, a collapsed
 * picker trigger — must go through this, never `svc.icon_name` on its own.
 * icon_name remains on the service POJO, but it is a TYPE KEY, not an image:
 * reading it as one is exactly how overrides got lost in picklists.
 *
 * @param {object|null} svc - service POJO
 * @returns {string|null} bare image name (no variant suffix), or null
 */
export function serviceImageKey(svc) {
    return svc?.service_image ?? svc?.service_image_default ?? null;
}

export function getServiceIcon(svc, variant) {
    return getEndpointIcon(serviceImageKey(svc), variant);
}

// The generic device picture (images/service_images/Generic-*.svg), for a
// surface that must draw SOMETHING when a service's type has no artwork. Not
// folded into serviceImageKey: a card with no artwork shows its reading as text
// instead, and a generic picture there would hide that reading.
export function getGenericServiceIcon(variant) {
    return getEndpointIcon('Generic', variant);
}

// The glyph for a used-by KIND — the slug the server sends with each row of the
// cid registry read backwards (CidReferences.used_by.kind). It lives here, and
// not beside either renderer, because two surfaces draw these rows: the
// behaviors page lists them and the device page's Behaviors card counts them,
// and a relationship wearing one glyph in the count and another in the list
// reads as two different things.
//
// A kind with no entry falls back to the generic "reads this" eye rather than
// rendering nothing: an unrecognised relationship is still one the user has to
// see.
const _USED_BY_ICON = {
    override_indicator: HandIcon,
    interlock_target:   LockIcon,
    annunciator:        VolumeIcon,
};

export function usedByIcon(kind) {
    return _USED_BY_ICON[kind] ?? EyeIcon;
}

// Every service image file, path → URL, resolved at build time.
const _SERVICE_IMAGE_FILES = import.meta.glob('../../images/service_images/*.svg', { eager: true, query: '?url', import: 'default' });

// The variant suffixes that exist on disk for one image — <name>-<suffix>.svg —
// sorted. What an image-state rule may name for a type wearing that image.
export function serviceImageVariants(name) {
    if (!name) return [];
    const safeName = name.replace(/[/ ]/g, '');
    return Object.keys(_SERVICE_IMAGE_FILES)
        .map(path => path.match(/\/([^/]+)-([a-z0-9_]+)\.svg$/))
        .filter(m => m && m[1] === safeName)
        .map(m => m[2])
        .sort();
}

// Get all available service image choices by scanning the service_images directory.
// Returns [{ name, url, hotUrl, coldUrl }, ...] sorted by name.
export function getServiceImageChoices() {
    const imageMap = {};

    // Build a map: imageName → { name, hotUrl, coldUrl }
    for (const [path, url] of Object.entries(_SERVICE_IMAGE_FILES)) {
        // Extract image name and suffix (hot/cold) from path
        const match = path.match(/\/([^/]+)-(hot|cold)\.svg$/);
        if (!match) continue;
        const [, name, suffix] = match;

        if (!imageMap[name]) {
            imageMap[name] = { name };
        }
        imageMap[name][`${suffix}Url`] = url;
    }

    // Filter to only complete pairs (both hot and cold), then sort
    return Object.values(imageMap)
        .filter(img => img.hotUrl && img.coldUrl)
        .map(img => ({
            name: img.name,
            hotUrl: img.hotUrl,
            coldUrl: img.coldUrl,
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
}