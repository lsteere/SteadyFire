// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// _autoNameFields.jsx — the Name + Description pair for a self-describing record
// ============================================================================
// Watches and routines can describe themselves from their own configuration, so
// their name and description are either written by the user or written by the
// server. This is the control that decides which, and the ONE place the choice
// is drawn — both editors rendered a byte-identical copy of this block before.
//
// THE MARKER IS NOT TYPED. A leading "·" in the stored text means the server
// owns it (shared/Utils.js AUTO_NAME_PREFIX). The Auto toggle here is what puts
// it there and takes it away; the character never has to be entered by hand,
// which is why it can be one a keyboard cannot produce.
//
// ★ AND IT IS NOT SHOWN IN THE BOX EITHER. The input is bound to fieldText()
// rather than to the raw value, so the marker is drawn once — on the toggle
// beside the field — and the text box holds only the wording. That is what keeps
// the caret still: see fieldText in _autoNameFields.js for the bug it retired.
//
// The button ADDS AND REMOVES THE MARKER AND LEAVES THE TEXT ALONE — see
// _autoNameFields.js for why that is safe.
//
// ★ TYPING INTO AN AUTO FIELD TAKES IT BACK, so the button is a shortcut and not
// the only door. An auto field used to be READ-ONLY — the generator owning the
// whole string, made visible — but on a phone a read-only input may not even
// raise the keyboard, so the gesture that means "I want to rename this" produced
// nothing at all and the glyph button had to be learned first. The filled toggle
// still says who owns the wording, and nothing is lost by being wrong: press Auto
// again and the server re-derives the name on save.
//
// ⚠ AUTO IS DERIVED FROM THE VALUE, NOT STORED ALONGSIDE IT. `isAutoName(value)`
// is the same test the server applies, so there is no second flag to drift out
// of step — which matters because these editors load their record ASYNCHRONOUSLY
// and set the value after mount. A boolean captured at mount would decide from
// the empty string and then wrongly hold a freshly-loaded custom name read-only.
//
// `claimed` is the ONE thing state is needed for: the instant after Auto is
// turned off, a NAME can legitimately be blank, and a blank name reads as auto.
// It says "the user has taken this field back in this editing session" and
// nothing more. It is needed only until the first keystroke, and only for a
// field where blank still means auto.
//
// ⚠ WHICH FIELD IT IS DECIDES WHAT BLANK MEANS — pass `field`. A blank NAME is a
// record nobody has named, so clearing one and saving hands it back to the
// server; that is the load-bearing rule, not an oversight. A blank DESCRIPTION
// is a person saying "none", and it sticks. See OPTIONAL_AUTO_FIELDS in
// shared/Utils.js for why the two differ.

import { useState } from 'react';
import { isAutoName, AUTO_NAME_PREFIX } from '../../../shared/Utils.js';
import { toggleAuto, editAutoName, fieldText } from './_autoNameFields.js';
import { useT }    from '../context/I18nContext.jsx';
import NameInput   from './nameInput.jsx';
import AutoTextarea from './autoTextarea.jsx';

/**
 * The Auto button itself. Exported because a service is named from its page
 * HERO rather than from a form field, and the control has to be the same one:
 * same glyph, same filled-vs-outline state, same meaning. A second button drawn
 * to match is a second button to keep matching.
 */
export function AutoNameToggle({ auto, onToggle }) {
    const { t } = useT();
    return (
        /* The button sits inline to the LEFT of the input, showing the marker
           alone. Its glyph is the one that appears in the name itself, which is
           what ties the control to the "·" a user sees on a card — a word on the
           button would explain it once, the glyph explains it every time. State
           reads as filled-vs-outline, never a colour swap. */
        <button
            type="button"
            className={`btn btn-icon btn-icon--small font-lg shrink-0 ${auto ? 'btn-primary' : 'btn-secondary'}`}
            aria-pressed={auto}
            aria-label={t('common.auto_name_toggle')}
            title={t(auto ? 'common.auto_name_on' : 'common.auto_name_off')}
            onClick={onToggle}
        >
            {AUTO_NAME_PREFIX}
        </button>
    );
}

/**
 * The auto state of a field and the handler that flips it.
 *
 * ⚠ AUTO IS DERIVED FROM THE VALUE (see the file header), so the only state is
 * `claimed`. Shared with the hero rename for that reason — the derivation and
 * the claim have to move together, and a caller re-deriving `auto` by hand is
 * how the polarity trap got in the first time.
 */
export function useAutoName(value, onChange, field = 'name') {
    const [claimed, setClaimed] = useState(false);
    const auto = !claimed && isAutoName(value, field);

    return {
        auto,
        toggle() {
            const next = toggleAuto({ auto, value });
            setClaimed(!next.auto);   // the transition decides; `auto` re-derives to match
            onChange(next.value);
        },
        /* Every field that can be auto-named passes its edits through here, which
           is what makes typing into one a way of taking it back. Wiring the input
           straight to `onChange` instead leaves the marker sitting in front of
           whatever was typed, and the server rewrites the lot on save. */
        change(typed) {
            const next = editAutoName({ auto, value: typed });
            setClaimed(!next.auto);
            onChange(next.value);
        },
    };
}

/**
 * One auto-namable field: label, Auto toggle, and the input itself.
 *
 * Exported because a SERVICE is renamed from a sheet off its device page rather
 * than from an editor form, and it has to be this control — the Auto toggle,
 * typing-takes-it-back and the placeholder that says the server owns the text are
 * one behaviour, and a second copy drawn to match is a second copy to keep
 * matching.
 *
 * ★ MOUNT IT WITH THE EDIT SESSION. useAutoName holds one piece of state — "the
 * user has taken this field back" — and that claim belongs to a single edit; a
 * field claimed and then cancelled must not still read as claimed next time. A
 * Sheet unmounts its children when it closes, so hosting this in one satisfies
 * that for free (the hero splits HeroNameEditor out for the same reason).
 */
export function AutoField({ label, value, onChange, placeholder, autoPlaceholder, multiline, field }) {
    const { auto, toggle, change } = useAutoName(value, onChange, field);

    // The box shows the wording; the button beside it shows the marker. See
    // fieldText in _autoNameFields.js — this is what holds the caret still.
    const shown = fieldText({ auto, value });

    const Input = multiline ? AutoTextarea : NameInput;
    const inputProps = multiline
        ? { value: shown, onChange: e => change(e.target.value) }
        : { value: shown, onChange: change };

    return (
        <div className="field">
            <label className="font-sm dim">{label}</label>
            <div className="row">
                <AutoNameToggle auto={auto} onToggle={toggle} />
                {/* Wrapper rather than a className override on the input: both the
                    input and the textarea are already width:100%, so flex-1 here
                    fills the row for either without NameInput losing its own
                    styling contract. */}
                <div className="flex-1">
                    <Input placeholder={auto ? autoPlaceholder : placeholder} {...inputProps} />
                </div>
            </div>
        </div>
    );
}

/**
 * A name the server will never write: label, optional leading glyph, input.
 *
 * ★ THE GLYPH TAKES THE SLOT THE AUTO BUTTON VACATED, which is the whole reason
 * this variant looks like the auto one. Both are "the thing to the left of the
 * name that says what kind of record this is" — one says who owns the wording,
 * the other says what the record IS — so a field that loses the toggle does not
 * also lose its alignment with the field above or below it.
 */
function PlainNameField({ label, icon, value, onChange, placeholder }) {
    return (
        <div className="field">
            <label className="font-sm dim">{label}</label>
            <div className="row">
                {icon}
                <div className="flex-1">
                    <NameInput value={value} onChange={onChange} placeholder={placeholder} />
                </div>
            </div>
        </div>
    );
}

/**
 * @param autoName  — can the SERVER write this record's name? False for a record
 *                    whose derived name would say nothing: a Do schedule derives
 *                    to the literal word "Schedule" (AutoName._deriveWatch),
 *                    which is the tab it is already filed under. Its DESCRIPTION
 *                    still derives — that one says the times and the modes, which
 *                    is worth having written for you.
 *                    ⚠ WITH THE TOGGLE GONE, BLANK NO LONGER MEANS BLANK: a blank
 *                    name still reads as auto to the server (isAutoName), so a
 *                    host passing false must not let one be saved. pageWatchEdit
 *                    holds Save closed until the field has something in it, the
 *                    same rule ScheduleAllow.create enforces by throwing.
 * @param nameIcon  — a glyph for the left of the name field, in the slot the Auto
 *                    toggle would occupy. Only drawn on the plain variant.
 */
export default function AutoNameFields({ name, description, onNameChange, onDescriptionChange, autoName = true, nameIcon = null, nameLabel, namePlaceholder }) {
    const { t } = useT();
    return (
        <div className="separator-line">
            {autoName ? (
            <AutoField
                label={nameLabel ?? t('common.name')}
                value={name}
                onChange={onNameChange}
                placeholder={namePlaceholder ?? t('common.name_placeholder')}
                autoPlaceholder={t('common.name_auto_placeholder')}
            />
            ) : (
            <PlainNameField
                label={nameLabel ?? t('common.name')}
                icon={nameIcon}
                value={name}
                onChange={onNameChange}
                placeholder={namePlaceholder ?? t('common.name_placeholder')}
            />
            )}
            <AutoField
                label={t('common.description_optional')}
                value={description}
                onChange={onDescriptionChange}
                placeholder={t('common.description_placeholder')}
                autoPlaceholder={t('common.description_auto_placeholder')}
                field="description"
                multiline
            />
        </div>
    );
}
