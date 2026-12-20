// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// TIME SPEC — the shape, and the one question both sides ask about it
// ============================================================================
// The time spec is the product's single vocabulary for "when": a fixed clock
// time, or sunrise/sunset with a ± offset.
//
//   "HH:MM"                                    — fixed time (legacy string form)
//   { type: 'fixed',   time: 'HH:MM' }         — fixed wall-clock time
//   { type: 'sunrise', offset_minutes: -30 }   — 30 min before sunrise
//   { type: 'sunset',  offset_minutes: 15 }    — 15 min after sunset
//
// It lives in shared/ because THREE places reason about it and they must not
// disagree: the server resolves it (managers/Sun.js), the client edits it
// (parts/timeSpec.js / timeSpec.jsx), and the broken-record rule asks whether a
// record can fire at all (Broken.js). The shape was already described in prose
// in two of those files before this one existed.
//
// Only the rules that BOTH sides need are here. Display and ordering stay in
// client/src/parts/timeSpec.js, which is where the words and the widget live.
//
// ⚠ BOTH SIDES DO FORMAT A SPEC FOR A HUMAN, and this file used to say only the
// client did. The server writes derived descriptions (AutoName's Do, Allow and
// curve derivers), in English and on the stored 24h clock, because a stored
// string serves every reader at once; the client renders the same spec in the
// reader's own language and time_format. Those are different jobs and stay
// apart — but the SHAPE of the offset is one rule, and it drifted into three
// spellings before withOffset() below existed.
// ============================================================================

/**
 * A spec in object form, or null.
 *
 * The bare "HH:MM" string is the legacy stored shape and still turns up in
 * saved rows, so every reader normalizes before asking anything else.
 */
export function normalizeSpec(spec) {
    if (!spec) return null;
    return typeof spec === 'string' ? { type: 'fixed', time: spec } : spec;
}

/**
 * True when resolving this spec to a real instant requires knowing where the
 * home is.
 *
 * ★ This is the ONLY thing that makes a schedule depend on the home location.
 * Sun.js is the sole consumer of `config.location` in the entire server
 * (Calendar deliberately does not derive holiday sets from it), so "does this
 * record need coordinates" and "does it name a sun event" are the same
 * question — and asking it in one place is what stops the engine that SKIPS an
 * unresolvable row and the rule that REPORTS it from drifting apart.
 *
 * @param {string|object|null} spec
 * @returns {boolean}
 */
export function needsSun(spec) {
    const s = normalizeSpec(spec);
    return s?.type === 'sunrise' || s?.type === 'sunset';
}

/**
 * True when ANY spec in the list needs the sun. Accepts the raw stored values
 * (JSON text, object, or the legacy string) so callers reading straight from a
 * row do not each write their own parse.
 *
 * ⚠ A spec that fails to parse is NOT counted. An unreadable row is its own
 * defect and reporting it as "needs the sun" would send the user to set
 * coordinates that cannot fix it — the same mistake as telling someone a device
 * is missing when it is merely offline.
 */
export function anyNeedsSun(specs) {
    return (specs || []).some(raw => needsSun(parseSpec(raw)));
}

/**
 * Whether a curve's rows need the home location.
 *
 * ★★ ANY row is enough — NOT all of them, and the difference is the whole
 * point. evaluateCurveRows() drops a row it cannot resolve and evaluates the
 * rest, so a four-point curve with one sunset point silently becomes a
 * three-point curve and returns the WRONG level. A curve that went dark would
 * at least be noticeable; this one just holds the light at the wrong
 * brightness with nothing anywhere reporting a fault.
 *
 * Pure, and here rather than in Sun.js, because that is the only way this rule
 * can be tested — the server-side version needs a database, and the rule is the
 * part worth asserting.
 *
 * @param {Array<{from: *}>} rows
 */
export function curveNeedsSun(rows) {
    return anyNeedsSun((rows || []).map(r => r?.from));
}

/**
 * Parse a stored spec that may be JSON text, an object, or a bare "HH:MM".
 * Returns null for anything unreadable — never throws.
 */
export function parseSpec(raw) {
    if (raw == null) return null;
    if (typeof raw === 'object') return raw;
    if (typeof raw !== 'string') return null;
    // A bare clock string is a spec in its own right, not JSON.
    if (/^\d{1,2}:\d{2}$/.test(raw)) return { type: 'fixed', time: raw };
    try { return JSON.parse(raw); } catch { return null; }
}

/**
 * A Do moment's spec from its watch_source row: the stored time spec plus its
 * special date, which lives in its own columns (migration 3069) so the cid
 * registry can see it. The one reader of those columns' shape — the engine and
 * the editor's projection both ask this.
 *
 * @param {{time_spec:*, special_date_cid?:?string, special_offset_days?:?number}} row
 * @returns {?object} the spec, with special_date: {special_date_cid, offset_days}
 */
export function momentSpec(row) {
    const spec = parseSpec(row?.time_spec);
    if (!spec) return null;
    if (!row.special_date_cid) return spec;
    return { ...spec, special_date: { special_date_cid: row.special_date_cid, offset_days: row.special_offset_days ?? 0 } };
}

/**
 * The reverse: what a moment's spec writes to its row.
 *
 * ⚠ A special date that names no cid is REFUSED, never dropped. Dropped, the
 * moment would have no date and no days — and fire every day. A client from
 * before 3069 sends the date by name.
 *
 * @param {*} raw - the spec as sent (object or JSON text)
 * @returns {{time_spec: ?string, special_date_cid: ?string, special_offset_days: ?number}}
 */
export function momentColumns(raw) {
    const spec = parseSpec(raw);
    if (!spec) return { time_spec: null, special_date_cid: null, special_offset_days: null };
    const { special_date, ...rest } = spec;
    if (special_date && !special_date.special_date_cid) {
        throw new Error('A special date must be chosen again — reload the app and pick it from the list');
    }
    return {
        time_spec:           JSON.stringify(rest),
        special_date_cid:    special_date?.special_date_cid ?? null,
        special_offset_days: special_date ? (Number(special_date.offset_days) || 0) : null,
    };
}

/**
 * A sun word with its offset: "Sunset −30m", "sunrise +15m", or the bare word
 * when the offset is zero.
 *
 * ★ The CALLER supplies the word, because that is the half that legitimately
 * differs — the client passes a translated, capitalized label, the server
 * passes plain English it is about to store. What must NOT differ is the rest:
 * a space before the sign, a true minus (U+2212) rather than a hyphen, and the
 * "m". Three callers each wrote that themselves, and the server's copy had no
 * space, so one curve read "Sunrise +15m → 0%" in its editor and
 * "sunrise+15m → 0%" on its card.
 *
 * @param {string} base            — the already-chosen word ("Sunset")
 * @param {?number} offset_minutes — signed minutes; 0/absent returns `base`
 */
export function withOffset(base, offset_minutes) {
    const off = Number(offset_minutes ?? 0);
    if (!off) return base;
    // A true minus sign, not a hyphen: "sunset-30m" reads as a hyphenated word.
    return `${base} ${off > 0 ? '+' : '−'}${Math.abs(off)}m`;
}
