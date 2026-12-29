// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cardEventLog.jsx
// ============================================================================
// Reusable on-demand event log for a SUBJECT — a service, a group or a kit.
// ONE COMBINED LIST over every service of the subject, newest first, each row
// naming the service it came from. Collapsed to a "Show events" button until
// the user expands it; loads 30 at a time.
//
//   <EventLogSection send services={[...]} resetKey={device_cid} />
//
//   services — the subject's services. ALL of them are queried together.
//   resetKey — identifies the subject; when it changes the log collapses back to
//              the on-demand button (mirrors switching devices).
//
// ★ ONE LIST, NOT A TAB PER SERVICE. A container exists because someone
// declared these services belong together, and tabs re-separated exactly what
// it unified. The chronology is the point: a door/lock kit's story is "lock
// unlocked 3:01, door opened 3:02", and that relationship is invisible when the
// two halves live in different tabs. EVENTS_GET already took an array of
// endpoints and ordered the union by time, so this removes a client-side
// narrowing rather than adding a server feature.
//
// The row label comes from useLabel().fromCid — THE cid resolver, which walks
// any depth (attribute, cluster, or the bare node_cid that node_status rows
// carry) and returns the minimally disambiguating form, so two same-named
// members in different rooms are told apart and a unique one stays short.
//
// The whole card hides when the subject has no events at all: a probe (limit 1)
// asks the same query the list uses, so "is there anything to show" can never
// disagree with what would be shown. An empty log is a device that never
// reports, and an empty card teaches the user their app is broken.

import { useState, useEffect, Fragment } from 'react';
import { COMMANDS, ORIGIN, LOG_EVENT, CHANGE, REPEAT_LINK, formatDurationHMS } from '../../../shared/Shared.js';
import { parseId, ENTITY } from '../../../shared/cid.js';
import { formatAttributeValue, formatDate, formatTime } from '../utils/display.js';
import { logAttrLabel } from '../utils/attributes.js';
import { useUser } from '../context/UserContext.js';
import { useLabel } from '../context/LabelContext.jsx';
import { useT } from '../context/I18nContext.jsx';
import { PowerIcon, ForwardIcon, ChevyRightIcon, LogsIcon, UserActionIcon, ButtonIcon, TimerIcon, WatchIcon, ScheduleDoIcon, ModeIcon, ActionIcon, CurveIcon, SliderIcon, RepeatIcon, HandIcon, EnabledIcon, IssueIcon, FingerprintIcon, KeypadIcon, RangeIcon, ICON_SIZE_SM } from '../utils/Icons.jsx';
import styles from '../pages/pageDeviceDetail.module.css';

// How the door was opened, as a glyph. The server sends a neutral method token
// (the lock's own OperationSource, lowercased) and the picture is chosen here —
// artwork is the client's business. It is drawn in the row's ICON COLUMN, at
// the head of the cause chain, because HOW is a more exact answer to "who did
// this" than the generic person glyph it replaces — and because every other
// icon on this timeline lives there.
//
// ⚠ ONLY THE METHODS THAT MEAN SOMETHING VISUALLY GET ONE. `manual` (thumbturn
// or the lock's outside button) and `remote` (us) have no glyph and are not
// spelled out either — the row falls back to the generic actor icon, which is
// what "no clear answer for how" should look like. The method is never printed
// as a word beside the icon: that would say the same thing twice.
//
// ⚠ `button` is drawn as a plain rectangle — the SPEC's meaning, a button
// mounted on the lock. On THIS lock it happens to mean a code entered from the
// vendor's own store, but a keypad glyph would have guessed wrong on every
// other lock, so the artwork stays with what the spec guarantees.
const _METHOD_ICON = {
    biometric: { Icon: FingerprintIcon, labelKey: 'detail.method_biometric' },
    keypad:    { Icon: KeypadIcon,      labelKey: 'detail.method_keypad' },
    button:    { Icon: ButtonIcon,      labelKey: 'detail.method_button' },
};

function formatEventTime(timestamp, settings) {
    const d    = new Date(timestamp);
    const opts = {
        hour:   '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: settings?.time_format !== '24h',
    };
    if (settings?.timezone) opts.timeZone = settings.timezone;
    return d.toLocaleTimeString(undefined, opts);
}

// ---- EventOrigin ------------------------------------------------------------
// The cause chain on an event row: one icon per actor that led to the change,
// joined by arrows and read left to right — watch → routine, mode → routine, or
// a single actor where nobody stood behind it. Autonomous device reports show
// nothing (kept blank so the common case stays uncluttered).
//
// The chain is DATA (ev.cause, resolved by EventLog.resolveCauseChains from the
// parent_event_id ancestry), never a rule. It used to be a rule: a watch was
// declared to always act through a routine, so the second icon was drawn
// whether or not a routine had run, and it named no routine because it knew of
// none. A row whose chain the server could not resolve falls back to its bare
// origin — one icon, claiming only what the row itself says.
//
// Keyed by ORIGIN (shared/Shared.js) — the server's own registry, not a private
// copy of it. This column used to hold its own spelling of each origin, and a
// server-side rename ('schedule' → 'schedule_do') left every schedule-fired row
// matching nothing and rendering BLANK, indistinguishable from the deliberately
// blank device rows. An origin missing from ORIGIN_META now falls to the loud
// fallback below instead: a wrong icon gets noticed, a missing one does not.

const ORIGIN_META = {
    [ORIGIN.PHYSICAL]:     { Icon: UserActionIcon, labelKey: 'detail.origin_physical' },
    [ORIGIN.UI]:           { Icon: PowerIcon,      labelKey: 'detail.origin_ui' },
    [ORIGIN.TIMER]:        { Icon: TimerIcon,      labelKey: 'detail.origin_timer' },
    [ORIGIN.ROUTINE]:      { Icon: ActionIcon,     labelKey: 'detail.origin_routine' },
    [ORIGIN.CURVE]:        { Icon: CurveIcon,      labelKey: 'detail.origin_curve' },
    [ORIGIN.CURVE_FOLLOW]: { Icon: CurveIcon,      labelKey: 'detail.origin_curve_follow' },
    [ORIGIN.INDICATOR]:    { Icon: EnabledIcon,    labelKey: 'detail.origin_indicator' },
    [ORIGIN.WATCH]:        { Icon: WatchIcon,      labelKey: 'detail.origin_watch' },
    [ORIGIN.SCHEDULE_DO]:  { Icon: ScheduleDoIcon, labelKey: 'detail.origin_schedule_do' },
    [ORIGIN.MODE]:         { Icon: ModeIcon,       labelKey: 'detail.origin_mode' },
    [ORIGIN.DEVICE]:       { Icon: null,           labelKey: 'detail.origin_device' },
    // Not an origin — a Repeat's pass count, beside the routine it belongs to.
    [REPEAT_LINK]:         { Icon: RepeatIcon,     labelKey: 'detail.origin_repeat' },
};

// One link's tooltip. A Repeat says how many times and how long, which is the
// whole of what it adds; every other link names its actor.
function linkLabel(meta, link, t) {
    if (link.origin === REPEAT_LINK) {
        const secs = (link.elapsed_ms ?? 0) / 1000;
        return t(meta.labelKey, { count: link.passes ?? '?', seconds: secs < 10 ? secs.toFixed(1) : Math.round(secs) });
    }
    const named = link.name ? `${t(meta.labelKey)}: ${link.name}` : t(meta.labelKey);
    // A routine a person ran by hand, or through a mode they switched.
    return link.by ? `${named} (${t('detail.run_by', { name: link.by })})` : named;
}

// An origin with no entry above. Carries the raw value in its tooltip so the
// spelling that drifted is readable straight off the timeline.
const UNKNOWN_ORIGIN_META = { Icon: IssueIcon, labelKey: 'detail.origin_unknown' };

/**
 * A row's cause chain as links — { Icon, tone?, label } — oldest first, then
 * what the row set off. ONE builder for both readings of it: the icons on line
 * one, and the words a tap opens beneath the row (a phone cannot hover, so the
 * icons' title is out of reach there).
 */
function chainLinks({ cause, effect, initiated_by, is_level, method, self = null, t }) {
    // A row with no resolved chain still has its own origin to show.
    const chain = cause?.length ? cause : [{ origin: initiated_by ?? ORIGIN.DEVICE, name: null }];

    // One link, mapped to its icon and tooltip. Shared by both directions so an
    // unregistered origin renders as the same visible unknown either way — the
    // fallback exists because a wrong icon gets noticed and a missing one does
    // not, and that argument does not change with direction.
    const toLink = (link) => {
        const meta = ORIGIN_META[link.origin];
        if (!meta) {
            return {
                Icon:  UNKNOWN_ORIGIN_META.Icon,
                tone:  'accent-amber',
                label: `${t(UNKNOWN_ORIGIN_META.labelKey)}: ${link.origin ?? '—'}`,
            };
        }
        if (!meta.Icon) return null;                  // device — deliberately silent
        return {
            Icon:  meta.Icon,
            label: linkLabel(meta, link, t),
        };
    };

    const links = [];
    chain.forEach((link, i) => {
        const meta = ORIGIN_META[link.origin];
        if (!meta) {
            links.push(toLink(link));
            return;
        }
        if (!meta.Icon) return;                       // device — deliberately silent
        // An in-app brightness change is a slider gesture, not a toggle — swap
        // the power glyph for a slider on level rows (only where the app is the
        // one acting, which is the head of the chain). Physical dims keep the
        // user icon.
        const Icon  = (i === 0 && link.origin === ORIGIN.UI && is_level) ? SliderIcon : meta.Icon;
        // The tooltip names the actor the chain actually recorded, so "Watch →
        // Routine" reads as which watch and which routine. One link per LINE:
        // an auto-derived watch name is itself "Sensor (Kitchen) → Motion", so
        // an arrow between links would be indistinguishable from one inside a
        // name.
        links.push({ Icon, label: linkLabel(meta, link, t) });
    });

    // HOW outranks WHO at the head of the chain: "a person" is what the origin
    // knows, "at the keypad" is what the lock said, and the second contains the
    // first. A row whose chain drew nothing (an autonomous device report — which
    // is what a lock's own event is) gets the method as its only icon.
    const M = _METHOD_ICON[method];
    if (M) {
        const methodLabel = t(M.labelKey);
        if (links.length) links[0] = { ...links[0], Icon: M.Icon, label: `${links[0].label} — ${methodLabel}` };
        else links.push({ Icon: M.Icon, label: methodLabel });
    }

    // …and then what this row SET OFF, reading on in the same direction:
    // "fingerprint → watch → routine → Home". A row that started something has
    // no cause chain at all — it IS the start — so without this half its story
    // ended at the icon for "the device said so".
    // Marked, so the icon strip can cap this half alone (EventOrigin).
    // `under` is the server's tree (EventLog._effectChain): the index of the
    // link each ran beneath, -1 for this row. Re-pointed into THIS list, so a
    // link drawn as nothing hands its children to its own parent. A server
    // without it sends no `under`, and every effect hangs from the row.
    const after = [];
    const at    = new Map();                         // server index -> index in `after`
    (effect ?? []).forEach((link, i) => {
        const under = at.get(link.under) ?? -1;
        const drawn = toLink(link);
        if (!drawn) { at.set(i, under); return; }
        at.set(i, after.length);
        after.push({ ...drawn, effect: true, under });
    });
    // ⚠ NO MARK BETWEEN THE TWO HALVES. A dot was tried here to show where the
    // row itself sat in the chain — and it answered a question nobody asks (the
    // reader knows which row they are looking at) while rendering BESIDE the
    // arrow rather than instead of it, so it read as clutter. The chain is one
    // story, left to right.
    //
    // ★ …BUT A ROW THAT IS ITSELF AN ACTOR IS A LINK (user, 2026-12-14). A mode
    // switch is a step everywhere else in the log — a device row reached
    // through one reads watch → routine → mode → routine — so on its OWN row,
    // leaving it out set the routine that switched it beside the routines it
    // ran: routine → routine ×4, with the switch that joined them nowhere. It
    // is drawn only between something before and something after, where it is
    // missing; on a row that set nothing off it would only repeat what every
    // line of the mode history already says. `self` is the caller's — the
    // server's chains never contain the row itself.
    if (self && after.length) {
        const drawn = toLink(self);
        if (drawn) links.push({ ...drawn, self: true });
    }
    links.push(...after);
    return links;
}

// How many EFFECT icons the strip draws before it counts the rest. The strip
// sits on the row's first line and never shrinks, so a long cascade would
// crowd out the row's own text; the words a tap opens list every link, and the
// cascade is readable on the timelines of the things it touched. The server
// sends the whole chain — this is the one place with a width to protect. It
// counts DRAWN icons (runs, below), since width is what it protects.
const MAX_EFFECT_ICONS = 4;

// ★ ONE ICON PER RUN OF THE SAME ICON (user, 2026-12-06), its count on a corner
// pip. Routine → routine → routine is a Run Routine chain; on the effect side
// the same three are a FAN-OUT (one watch running three routines, flattened by
// EventLog._effectChain) that the arrows between them misread as a chain — one
// icon with a 3 says it either way. A run never crosses from the cause half to
// the effect half: with no mark between them, a 2 there would mean "one
// before, one after". The words (title, and the tap) still list every link.
function iconRuns(links) {
    const runs = [];
    for (const link of links) {
        const last = runs[runs.length - 1];
        // The row's own link never joins a run: a mode before it and the mode
        // it is would read as one mode switch counted twice.
        if (last && !last.self && !link.self && last.Icon === link.Icon && last.tone === link.tone && last.effect === link.effect) last.count++;
        else runs.push({ Icon: link.Icon, tone: link.tone, effect: !!link.effect, self: !!link.self, count: 1 });
    }
    return runs;
}

/** The chain as icons, with its words as the hover title. */
function EventOrigin({ links }) {
    if (links.length === 0) return <span className={styles.eventSource} />;

    let effects = 0;
    const runs  = iconRuns(links);
    const shown = runs.filter(run => !run.effect || ++effects <= MAX_EFFECT_ICONS);
    const more  = links.length - shown.reduce((n, run) => n + run.count, 0);

    return (
        <span className={styles.eventSource} title={links.map(l => l.label).join('\n')}>
            {shown.map(({ Icon, tone, count }, i) => (
                <Fragment key={i}>
                    {i > 0 && <ForwardIcon size={ICON_SIZE_SM} />}
                    {count > 1
                        ? <span className={styles.eventIcon}>
                              <Icon size={ICON_SIZE_SM} tone={tone} />
                              <span className={`status-pip ${styles.eventCount}`} aria-hidden="true">{count}</span>
                          </span>
                        : <Icon size={ICON_SIZE_SM} tone={tone} />}
                </Fragment>
            ))}
            {more > 0 && <span className="dim font-sm ml-xs">+{more}</span>}
        </span>
    );
}

function groupEventsByDate(events, t) {
    const now      = new Date();
    const todayStr = now.toDateString();
    const yestStr  = new Date(now - 86400000).toDateString();
    const groups   = new Map();
    for (const ev of events) {
        const d     = new Date(ev.timestamp);
        const ds    = d.toDateString();
        const label = ds === todayStr ? t('common.today')
                    : ds === yestStr  ? t('common.yesterday')
                    : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
        if (!groups.has(label)) groups.set(label, []);
        groups.get(label).push(ev);
    }
    return [...groups.entries()];
}

// ---- What a person changed --------------------------------------------------
// The fields a CHANGE row can name on a device's timeline (ChangeLog.js), as the
// device's own page calls them. `quoted`: its values are names worth reading
// ("Kitchen → Garage"); the rest say only that they changed.
const _CHANGE_FIELD = {
    name:                   { labelKey: 'common.name', quoted: true },
    location_id:            { labelKey: 'detail.location', quoted: true },
    level_curve_cid:        { labelKey: 'curvepicker.title', quoted: true },
    override_indicator_cid: { labelKey: 'detail.hold_indicator', quoted: true },
    range:                  { labelKey: 'words.range_name', quoted: true },
    user_override_seconds:  { labelKey: 'detail.user_override' },
    state_verification:     { labelKey: 'detail.state_verification' },
    service_image:          { labelKey: 'detail.service_image' },
    importance:             { labelKey: 'detail.when_offline' },
    placement:              { labelKey: 'readings.title' },
    firmware:               { labelKey: 'firmware.title' },
    network:                { labelKey: 'network.title' },
};

/** One line per field that moved, or one for the act: { label, from, to }. */
function changeLines(ev, t) {
    const act  = t(`detail.change_${ev.new_value}`);
    const what = ev.change_kind === 'interlock' ? t('common.kind_interlock') : null;
    if (ev.new_value !== CHANGE.CHANGED || !ev.change_fields?.length) return [{ label: what, from: null, to: act }];
    return ev.change_fields.map(F_ => {
        const Field_ = _CHANGE_FIELD[F_.field];
        const label  = Field_ ? t(Field_.labelKey) : F_.field;
        return Field_?.quoted
            ? { label, from: F_.from ?? t('common.none'), to: F_.to ?? t('common.none') }
            : { label, from: null, to: act };
    });
}

/**
 * What happened to a timer: "Turns off at 9:30 PM", "Cancelled". The day is
 * added when it is not the row's own.
 */
function timerText(ev, settings, t) {
    const action = t(ev.timer_action === 'on' ? 'detail.timer_on' : 'detail.timer_off');
    if (ev.new_value !== 'set') {
        return ev.timer_reason === 'auto' ? t('detail.timer_not_needed', { action }) : t('detail.timer_cancelled');
    }
    const dayOf = at => new Date(at).toLocaleDateString('en-CA',
        settings?.timezone ? { timeZone: settings.timezone } : {});
    const format = dayOf(ev.timer_fire_at) === dayOf(ev.timestamp) ? formatTime : formatDate;
    return t('detail.timer_turns_at', { action, time: format(ev.timer_fire_at, settings) });
}

// ---- EventRow ---------------------------------------------------------------
// The row frame, so the row kinds (attribute change, override hold, mode
// switch) can never lay themselves out differently.
//
// ★ TWO LINES, ALWAYS (user decision, 2026-09-28): the timestamp — and the
// service, when the list combines several — with the cause chain on line one,
// the event itself on line two. The event is the variable-width part and now
// has the whole row to wrap in, so nothing has to flow around the icons.
//
// `details` is the cause chain in words, one link per line. A row that has
// one opens it beneath the event on a tap — there is no hover on a phone —
// and closes it on the next. A row with nothing to say does not respond.
function EventRow({ timeStr, service, icons, details = null, children }) {
    const [open, setOpen] = useState(false);
    return (
        <div className={`${styles.eventRow}${details ? ' pointer' : ''}`}
             onClick={details ? () => setOpen(o => !o) : undefined}>
            <div className={styles.eventHead}>
                <span className={styles.eventTime}>{timeStr}</span>
                {service && <span className={styles.eventService}>{service}</span>}
                {icons}
            </div>
            <div className={styles.eventAttr}>{children}</div>
            {open && details.map(({ Icon, tone, label, depth }, i) => (
                <div key={i} className={styles.eventTreeLine}
                     style={depth > 0 ? { '--indent': depth } : undefined}>
                    <Icon size={ICON_SIZE_SM} tone={tone} />
                    <span>{label}</span>
                </div>
            ))}
        </div>
    );
}

/**
 * The chain as a tree for a tapped row, or null when there is nothing to open.
 *
 * ★ THE HIERARCHY (user, 2026-12-06). Each cause started the next, so they step
 * in one level each; then the effects, depth-first along `under`, so a branch
 * reads down before the next begins. Every link is a line of its own: the
 * strip's counted run is spelled out here, where the detail goes.
 *
 * ★ THE ROW ITSELF IS NOT REPEATED. With no causes it is the root, already
 * drawn directly above, and the effects start flush under it — a line saying
 * it again read as a duplicate (user, same day). With causes, the effects hang
 * from it, not from the routine that caused it, so the chain marks where it
 * sits with a muted "This event", never a copy of its text.
 */
function chainTree(links, t) {
    if (!links.length) return null;
    const causes  = links.filter(l => !l.effect && !l.self);
    const effects = links.filter(l => l.effect);
    // A row that is an actor (a mode switch) marks its place with its own glyph
    // — still "This event", never a second copy of the row's text.
    const selfIcon = links.find(l => l.self)?.Icon ?? LogsIcon;
    const tree = causes.map((link, i) => ({ ...link, depth: i }));
    if (causes.length && effects.length) tree.push({ Icon: selfIcon, label: t('detail.this_event'), depth: causes.length });
    const branch = (under, depth) => effects.forEach((link, i) => {
        if (link.under !== under) return;
        tree.push({ ...link, depth });
        branch(i, depth + 1);
    });
    branch(-1, causes.length ? causes.length + 1 : 0);
    return tree;
}

// ── The list ─────────────────────────────────────────────────────────────────
// Rows, date headers and paging, with no card around them. Extracted so the
// device card and the mode bar's sheet render the SAME list: fold-aware paging
// on next_offset, the two-directional chain and the date grouping are subtle
// enough that a second copy would drift the first time either was touched.
//
// Owns its own fetching: mounting IS the request, which is what makes it drop
// into a sheet (opened deliberately) as easily as into a card (expanded on
// demand). `reloadKey` re-fetches the first page — that is the card's Refresh.
// `showAll` is the viewer's "Show all data": false asks for the tidy view,
// which leaves out rows the catalog flags hide_by_default (EVENTS_GET).
// `emptyText` replaces the plain "no events" line — the card uses it to say
// that the tidy view is empty but the log is not.
export function EventLogList({ send, cids = [], subjectCid = null, reloadKey = 0, onLoadingChange, showAll = false, emptyText }) {
    const { settings } = useUser();
    const { fromCid } = useLabel();
    const { t } = useT();

    // The subject, as cids: every service of a device or container, or the
    // entities that keep their own history (every mode, for the switch log).
    // subjectKey is the identity of that set — the effect below refetches when
    // the membership changes, not when a member's live state ticks.
    const subjectKey = (cids || []).join(',');
    // A single-subject list needs no per-row label — every row is that one
    // thing, and repeating its name down the page is noise. This is the same
    // condition the tab bar used to render on.
    const showService = (cids || []).length > 1;

    const [events,  setEvents]  = useState([]);
    const [total,   setTotal]   = useState(0);
    // ★ PAGE ON ROWS CONSUMED, NOT ROWS SHOWN. The server folds a lock's
    // operation event into the state change it explains, so a page of 30 log
    // rows can render fewer than 30 lines. Asking for the next page at
    // events.length would then re-walk ground already covered and never reach
    // the end. next_offset is what the server actually consumed.
    const [offset,  setOffset]  = useState(0);
    const [loading, setLoading] = useState(false);
    const [loaded,  setLoaded]  = useState(false);

    useEffect(() => { fetchPage(0, true); }, [subjectKey, reloadKey, showAll]);   // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => { onLoadingChange?.(loading); }, [loading]);         // eslint-disable-line react-hooks/exhaustive-deps

    async function fetchPage(offset, replace) {
        // No subject (a memberless group) → nothing to query.
        if (cids.length === 0) { setEvents([]); setTotal(0); setOffset(0); setLoaded(true); return; }
        setLoading(true);
        try {
            const result = await send(COMMANDS.EVENTS_GET, { cids, limit: 30, offset, show_all: showAll });
            setTotal(result.total || 0);
            setOffset(result.next_offset ?? (offset + (result.events?.length || 0)));
            if (replace) {
                setEvents(result.events || []);
            } else {
                setEvents(prev => {
                    const ids = new Set(prev.map(e => e.event_id));
                    return [...prev, ...(result.events || []).filter(e => !ids.has(e.event_id))];
                });
            }
            setLoaded(true);
        } catch { /* leave as-is */ }
        finally { setLoading(false); }
    }

    function loadMore() { if (!loading) fetchPage(offset, false); }

    const eventGroups = groupEventsByDate(events, t);
    const hasMore     = offset < total;

    if (!loaded) return <div className={styles.emptyEvents}>{t('common.loading')}</div>;

    return (
        <div className="mt-sm">
                        {eventGroups.length === 0 ? (
                            <div className={styles.emptyEvents}>{emptyText ?? t('detail.no_events')}</div>
                        ) : (
                            <>
                                {eventGroups.map(([dateLabel, dateEvents]) => (
                                    <div key={dateLabel}>
                                        <div className={styles.dateHeader}>{dateLabel}</div>
                                        {dateEvents.map(ev => {
                                            const timeStr  = formatEventTime(ev.timestamp, settings);
                                            // Which member this row came from. `qualified` is the
                                            // minimally disambiguating form, so two same-named
                                            // members in different rooms are told apart while a
                                            // unique one stays short. Resolved from the row's own
                                            // target_cid rather than a passed-in service, so the
                                            // node-level rows (online/offline) name their device
                                            // instead of coming out blank.
                                            // ⚠ NOT FOR A MODE SWITCH. The row already reads
                                            // "Away → Home", so a subject label would repeat the
                                            // destination — and fromCid resolves a device cid,
                                            // returning a Mode cid unchanged, which would print a
                                            // raw cid on screen for the sake of that repetition.
                                            // On a kit's own page its members are named without
                                            // the kit — the kit is the subject (`within`).
                                            const svcName = showService && ev.event_type !== LOG_EVENT.MODE_CHANGE
                                                ? (fromCid(ev.target_cid, { within: subjectCid })?.qualified || null)
                                                : null;
                                            // Override-hold rows read as their own line ("Hold engaged
                                            // — held On" / "Hold released — timer expired"), not an
                                            // attribute:value pair. Text carries the state (glyph is
                                            // supporting only — the app never signals by color alone).
                                            if (ev.event_type === LOG_EVENT.OVERRIDE_HOLD) {
                                                const engaged = ev.new_value === 'engaged';
                                                const label   = engaged ? t('detail.hold_engaged') : t('detail.hold_released');
                                                const suffix  = engaged
                                                    ? (ev.held_state ? t(`detail.hold_held_${ev.held_state}`) : null)
                                                    : ((ev.hold_reason === 'expired' || ev.hold_reason === 'cancelled')
                                                        ? t(`detail.hold_reason_${ev.hold_reason}`) : null);
                                                return (
                                                    <EventRow key={ev.event_id} timeStr={timeStr} service={svcName}
                                                        icons={
                                                            <span className={styles.eventSource} title={label}>
                                                                <HandIcon size={ICON_SIZE_SM} />
                                                            </span>
                                                        }>
                                                        {label}{suffix ? ` — ${suffix}` : ''}
                                                    </EventRow>
                                                );
                                            }
                                            // A mode switch reads as the switch itself — "Away →
                                            // Home" — because the row IS the transition, not an
                                            // attribute that happens to have a value. Leaving a
                                            // mode with nothing replacing it is recorded against
                                            // the mode that ended, so it reads "Away → No mode".
                                            // A band change reads as the move between two bands
                                            // of its Range, quoting the value that made it:
                                            // "Dew point gap : Damp → Pipes sweating (3.4°)".
                                            // A calculated reading is named by attr_name alone —
                                            // its cid resolves to no service.
                                            if (ev.event_type === LOG_EVENT.BAND) {
                                                // A time Range quotes how long the state had lasted
                                                // ("Open → Left open (10m)"), and a crossing first
                                                // seen at a restart says so.
                                                const value = ev.band_elapsed != null
                                                    ? formatDurationHMS(ev.band_elapsed)
                                                    : ev.band_value != null
                                                    ? (formatAttributeValue(ev.band_value, ev.attr_type, settings) ?? String(ev.band_value))
                                                    : null;
                                                const quote = [value, ev.band_late ? t('range.band_late') : null].filter(Boolean).join(' · ');
                                                const isCalc = parseId(ev.target_cid ?? '').type_id === ENTITY.CALC;
                                                return (
                                                    <EventRow key={ev.event_id} timeStr={timeStr} service={isCalc ? null : svcName}
                                                        icons={
                                                            <span className={styles.eventSource} title={t('range.band_changed')}>
                                                                <RangeIcon size={ICON_SIZE_SM} />
                                                            </span>
                                                        }>
                                                        {isCalc ? ev.attr_name : logAttrLabel(ev, t)}
                                                        {' : '}
                                                        {ev.old_value != null && <span className="dim">{ev.old_value} → </span>}
                                                        <span className={styles.eventValue}>{ev.new_value}</span>
                                                        {quote && <span className="dim">{` (${quote})`}</span>}
                                                    </EventRow>
                                                );
                                            }
                                            // What a person changed about the device: "Disabled :
                                            // Larry", "Location : Kitchen → Garage : Larry".
                                            if (ev.event_type === LOG_EVENT.CHANGE) {
                                                const links = chainLinks({ cause: ev.cause, effect: ev.effect,
                                                                           initiated_by: ev.initiated_by, t });
                                                return (
                                                    <EventRow key={ev.event_id} timeStr={timeStr} service={svcName}
                                                        icons={<EventOrigin links={links} />}
                                                        details={chainTree(links, t)}>
                                                        {changeLines(ev, t).map(({ label, from, to }, i) => (
                                                            <Fragment key={i}>
                                                                {i > 0 && ', '}
                                                                {label && <>{label}{' : '}</>}
                                                                {from != null && <span className="dim">{from} → </span>}
                                                                <span className={styles.eventValue}>{to}</span>
                                                            </Fragment>
                                                        ))}
                                                        {ev.person && <>{' : '}{ev.person}</>}
                                                    </EventRow>
                                                );
                                            }
                                            // A timer set or cancelled here: "Timer : Turns off
                                            // at 9:30 PM : Larry". What it then did is the
                                            // device's own row, under the timer icon.
                                            if (ev.event_type === LOG_EVENT.TIMER) {
                                                const links = chainLinks({ cause: ev.cause, effect: ev.effect,
                                                                           initiated_by: ev.initiated_by, t });
                                                return (
                                                    <EventRow key={ev.event_id} timeStr={timeStr} service={svcName}
                                                        icons={<EventOrigin links={links} />}
                                                        details={chainTree(links, t)}>
                                                        {t('detail.origin_timer')}{' : '}
                                                        <span className={styles.eventValue}>{timerText(ev, settings, t)}</span>
                                                        {ev.person && <>{' : '}{ev.person}</>}
                                                    </EventRow>
                                                );
                                            }
                                            if (ev.event_type === LOG_EVENT.MODE_CHANGE) {
                                                const from = ev.old_value != null ? String(ev.old_value) : null;
                                                const to   = ev.new_value != null ? String(ev.new_value) : t('detail.mode_cleared');
                                                const links = chainLinks({ cause: ev.cause, effect: ev.effect,
                                                                           initiated_by: ev.initiated_by,
                                                                           self: { origin: ORIGIN.MODE, name: to }, t });
                                                return (
                                                    <EventRow key={ev.event_id} timeStr={timeStr} service={svcName}
                                                        icons={
                                                            <EventOrigin links={links} />
                                                        }
                                                        details={chainTree(links, t)}>
                                                        {from && <span className="dim">{from} → </span>}
                                                        <span className={styles.eventValue}>{to}</span>
                                                        {ev.person && <>{' : '}{ev.person}</>}
                                                    </EventRow>
                                                );
                                            }
                                            const cidParts = ev.target_cid ? parseId(ev.target_cid) : null;
                                            const attrName = ev.attr_name
                                                ?? (cidParts ? [cidParts.cluster_id, cidParts.attribute_id].filter(x => x != null).join('.') : '');
                                            const rawVal   = ev.new_value != null ? String(ev.new_value) : null;
                                            const dispVal  = ev.display_value
                                                ?? (ev.attr_type ? (formatAttributeValue(ev.new_value, ev.attr_type, settings) ?? rawVal) : rawVal);
                                            // Range prefix: a coalesced ramp (or any change with a
                                            // distinct prior value) reads "old → new" so the whole
                                            // transition is visible, not just where it landed.
                                            const rawOld   = ev.old_value != null ? String(ev.old_value) : null;
                                            const dispOld  = rawOld == null ? null
                                                : (ev.attr_type ? (formatAttributeValue(ev.old_value, ev.attr_type, settings) ?? rawOld) : rawOld);
                                            const showRange = dispOld != null && dispVal != null && dispOld !== dispVal;
                                            const repeatLink = (ev.cause ?? []).find(l => l.origin === REPEAT_LINK) ?? null;
                                            const links = chainLinks({ cause: ev.cause, effect: ev.effect,
                                                                       initiated_by: ev.initiated_by, is_level: !!ev.is_level,
                                                                       method: ev.event_method, t });
                                            return (
                                                <EventRow key={ev.event_id} timeStr={timeStr} service={svcName}
                                                    icons={
                                                        <EventOrigin links={links} />
                                                    }
                                                    details={chainTree(links, t)}>
                                                    {/* Named as the card names it — "Humidity", and
                                                        CO₂ apart from PM2.5. A cid the catalog does
                                                        not know is shown as its ids. */}
                                                    {ev.attr_name == null && !ev.cluster_name ? attrName : logAttrLabel(ev, t)}
                                                    {dispVal != null && (
                                                        <>{' : '}
                                                            {showRange && <span className="dim">{dispOld} → </span>}
                                                            <span className={styles.eventValue}>{dispVal}</span>
                                                        </>
                                                    )}
                                                    {/* The reading behind a rating — "High (1003 ppm)". */}
                                                    {ev.reading && <span className="dim">{` (${ev.reading})`}</span>}
                                                    {/* Who did it, when the device said. The server folds a
                                                        lock's operation event into the state change it
                                                        explains, so one row reads "Lock State : Locked →
                                                        Unlocked : Larry" instead of two rows saying the
                                                        door opened twice. */}
                                                    {/* …or the person who did it from the app (Run,
                                                        a control, a mode) — the same slot, one "who". */}
                                                    {(ev.actor ?? ev.person) && <>{' : '}{ev.actor ?? ev.person}</>}
                                                    {/* A Repeat's one line per device says it was one,
                                                        or it reads as an ordinary change. */}
                                                    {repeatLink && <span className="dim">{' — '}{linkLabel(ORIGIN_META[REPEAT_LINK], repeatLink, t)}</span>}
                                                </EventRow>
                                            );
                                        })}
                                    </div>
                                ))}
                                {hasMore && (
                                    <button
                                        className={styles.loadMoreBtn}
                                        onClick={loadMore}
                                        disabled={loading}
                                    >
                                        {loading ? t('common.loading') : t('detail.load_more')}
                                    </button>
                                )}
                            </>
                        )}
        </div>
    );
}

// ── The card ─────────────────────────────────────────────────────────────────
export default function EventLogSection({ send, resetKey, cids = [], subjectCid = null }) {
    const { t } = useT();
    const { settings, updateSetting } = useUser();

    const subjectKey = (cids || []).join(',');

    const [expanded,  setExpanded]  = useState(false);
    const [reloadKey, setReloadKey] = useState(0);
    const [loading,   setLoading]   = useState(false);
    // null = not yet probed. The card renders nothing until the answer is known,
    // so a subject with no events never flashes a card that then disappears.
    const [hasAny,    setHasAny]    = useState(null);
    // "Show all data" — a per-user setting, remembered across cards, subjects
    // and devices. Someone who turns it on is usually working through several
    // devices, and re-ticking it on every one was the cost of forgetting. The
    // ticked box sits directly above the list, so a remembered "on" always says
    // why the log is noisy. ABSENT reads as off: accounts that never chose get
    // the tidy view. ⚠ The mode bar's sheet has no such box, so it stays tidy —
    // there a remembered "on" would have nothing on screen to explain it.
    const showAll = settings?.events_show_all === 1;

    // Subject changed → collapse back to the on-demand button and re-probe.
    // ⚠ hasAny is NOT reset to null here. Switching service tabs changes the
    // subject, and blanking the card until the probe answered unmounted it and
    // remounted it a round trip later — every card below it jumped up and back
    // down on each tab tap. The previous answer stands until the new one lands.
    useEffect(() => { setExpanded(false); }, [resetKey]);

    // Emptiness probe. Deliberately the SAME command the list uses, with
    // limit 1 — the handler returns the full count alongside, so one cheap
    // round trip answers "is there anything here" without a second query that
    // could drift from the first.
    //
    // ⚠ ASKED WITH show_all. A subject whose rows are all hidden by default
    // would otherwise probe empty and hide the card — and the "Show all data"
    // switch with it, leaving no way to reach its log.
    useEffect(() => {
        let cancelled = false;
        if (cids.length === 0) { setHasAny(false); return; }
        send(COMMANDS.EVENTS_GET, { cids, limit: 1, offset: 0, show_all: true })
            .then(r => { if (!cancelled) setHasAny((r?.total ?? 0) > 0); })
            // A failed probe must not hide a log that may well have content —
            // show the card and let the expand report the real error.
            .catch(() => { if (!cancelled) setHasAny(true); });
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [subjectKey, resetKey]);

    // Probed empty (or still probing) → no card at all. An electrical sensor
    // whose only cluster is Identify can never produce a row this list shows,
    // and an empty "View Events" reads as a broken app rather than a quiet
    // device.
    if (!hasAny) return null;

    return (
        <div className={styles.eventLog}>
            <div className="card">
                {/* Chevron header — toggles the on-demand event list. */}
                <div className="card-header--sticky row pointer"
                     onClick={() => setExpanded(e => !e)}>
                    <button
                        className="btn btn-icon"
                        title={expanded ? t('common.collapse') : t('common.expand')}
                        onClick={e => { e.stopPropagation(); setExpanded(v => !v); }}
                        style={{ flexShrink: 0, transition: 'transform var(--t)', transform: expanded ? 'rotate(90deg)' : 'none' }}
                    ><ChevyRightIcon /></button>
                    <LogsIcon />
                    <span className="font-lg dim">{t('detail.events')}</span>
                    {expanded && (
                        <button
                            className="btn btn-secondary font-sm ml-auto py-xs px-sm"
                            onClick={e => { e.stopPropagation(); setReloadKey(k => k + 1); }}
                            disabled={loading}
                        >
                            {loading ? '…' : t('common.refresh')}
                        </button>
                    )}
                </div>

                {/* Event list — directly on the card when expanded. */}
                {expanded && (
                    <>
                    <label className="checkbox-row font-sm mt-sm">
                        <input type="checkbox" checked={showAll}
                               onChange={e => updateSetting('events_show_all', e.target.checked ? 1 : 0).catch(() => {})} />
                        {t('detail.events_show_all')}
                    </label>
                    <EventLogList send={send} cids={cids} subjectCid={subjectCid} reloadKey={reloadKey}
                                  onLoadingChange={setLoading} showAll={showAll}
                                  emptyText={showAll ? undefined : t('detail.no_events_tidy')} />
                    </>
                )}
            </div>
        </div>
    );
}
