// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// MATTER COMMANDS — a command, shaped for the wire and read back
// ============================================================================
// The app speaks one vocabulary for every protocol: milliseconds, Kelvin,
// degrees and percent, one checkbox per option, arguments by their catalog
// names. Matter's wire speaks tenths of a second, mireds, bytes, a mask and an
// override, camelCase keys and explicit nulls. This file is the translation
// between the two, in both directions:
//
//   reviseArgList   the catalog's arguments -> the form a person fills in
//   compose         what the form produced  -> the payload the device takes
//   resolveReply    a command's reply       -> named fields
//   redact          any payload             -> one safe to record
//
// Everything is read off the dictionaries App.Dictionaries loaded at start-up
// (load), so an argument, bit or reply field the catalog gains is honoured
// with no edit here.
//
// ★ NO DEVICE. Nothing here sends anything; the adapter does
// (MatterAdapter.sendClusterCommand), and lock user commands go through
// MatterCredentials.
// ============================================================================

import { camelKey } from '../ProtocolAdapter.js';
import { log }      from '../../../../shared/Utils.js';

export class MatterCommands {
    // Mireds are reciprocal megakelvin: K = MIRED_SCALE / mireds, and the same
    // expression inverts. Named once because both directions of one conversion
    // read it — MatterAdapter.resolveConversion turns a report into Kelvin,
    // _applyColorTemperature turns Kelvin into a command — and a scale that
    // differed between them would be a bulb that reports one temperature and
    // lands on another.
    static MIRED_SCALE = 1000000;

    // ColorControl carries hue and saturation as BYTES — 0-254 across a full
    // turn of the color wheel, and 0-254 from grey to full strength. Nothing
    // outside protocol/matter/ says color that way: the app says degrees and percent,
    // which is what a color picker produces and what a swatch is painted from.
    // The scaling is Matter's own encoding, so it lives here with the rest of
    // the wire, beside the mired scale for the same reason.
    static HUE_MAX = 254;
    static SAT_MAX = 254;

    // ── The Options bits, in words ───────────────────────────────────────────
    // LevelControl and ColorControl both carry an Options bitmap, and both spell
    // it on the wire as a MASK and an OVERRIDE: the bit takes effect only when
    // it is set in both, and the mask alone decides whether the device consults
    // its own stored Options attribute instead. That is a sound wire encoding
    // and an unusable form — see reviseArgList, which turns each bit into one
    // checkbox and composes the pair on the way out.
    //
    // Only the WORDS are here. Which bits a cluster has, and which commands
    // carry the pair, are read from the dictionary at startup (load)
    // rather than repeated here, so a bit cannot exist in one place and not the
    // other. A bit with no entry below still works; it just gets its spaced name.
    static OPTION_BIT_TEXT = {
        ExecuteIfOff: {
            label: 'Apply even when off',
            hint:  'Normally a device that is off ignores this command. Tick to change the ' +
                   'setting anyway, without switching it on — it comes on this way next time.',
        },
        CoupleColorTempToLevel: {
            label: 'Dimming shifts color temperature',
            hint:  'Let a change in brightness also warm the light, on devices that support it.',
        },
    };

    constructor(app, protocol) {
        this.app      = app;
        this.protocol = protocol;
        // Built by load(); null until then, and null again if it failed — see
        // there for why each reader treats an absent map as "not known".
        this.OPTION_BITS     = null;
        this.COMMAND_ARGS    = null;
        this.COMMAND_REPLIES = null;
    }

    /**
     * Shape a command's arguments into the payload the device takes. Every
     * transform below, in the order that matters, then the signature check.
     *
     * @param {number} cluster_id
     * @param {string} command_name
     * @param {*}      value        - the caller's arguments, a scalar, or null
     * @returns {object} the payload to send
     */
    compose(cluster_id, command_name, value) {
        let payload = value === null          ? {}
                   : typeof value === 'object' ? this._toCamelCaseKeys(value)
                   : { value };
        // Options first: it SETS the pair, and the transition defaults below
        // only fill them in when nobody has.
        payload = this._applyOptionBits(cluster_id, command_name, payload);
        payload = this._applyTransitionTime(payload);
        payload = this._applyColorTemperature(cluster_id, command_name, payload);
        payload = this._applyHueSaturation(cluster_id, command_name, payload);
        // Last of the transforms: it fills only what nothing above supplied, so a
        // caller's own transition or color survives and only the genuinely
        // unspoken arguments become an explicit null.
        payload = this.encodeOctetStrings(cluster_id, command_name, payload);
        payload = this._applyMandatoryNulls(cluster_id, command_name, payload);
        // Checked AFTER every transform, so what is verified is what is sent —
        // including the fields this file composed itself.
        this._warnPayloadMismatch(cluster_id, command_name, payload);
        return payload;
    }

    /**
     * Convert PascalCase object keys to camelCase. The library takes command
     * payload fields in camelCase (as matter.js names them), but the Matter XML
     * spec and our database store argument names in PascalCase.
     */
    _toCamelCaseKeys(obj) {
        const result = {};
        for (const [key, val] of Object.entries(obj)) {
            result[camelKey(key)] = val;
        }
        return result;
    }

    /**
     * Shape the command vocabulary for the send path: every command's argument
     * names, and which Options bits each cluster defines. Built from the
     * dictionaries App.Dictionaries loaded at start-up (no table is queried
     * here), because the send path may not wait on one.
     *
     * Read rather than declared because the same two tables already state it —
     * one of them is what builds the checkboxes — and a second copy here would
     * be free to disagree. A bit or an argument the dictionary gains is honoured
     * with no edit to this file.
     */
    async load() {
        try {
            const Dict = this.app.Dictionaries;
            const Bits = {};
            for (const [cluster_id, Types_] of Object.entries(Dict.CLUSTER_TYPE_VALUE_DICT?.[this.protocol] ?? {})) {
                for (const Row of Object.values(Types_?.OptionsBitmap ?? {})) {
                    (Bits[cluster_id] ??= {})[Row.name] = Row.item_id;
                }
            }

            // Keyed per COMMAND, not per cluster: MoveToClosestFrequency sits on
            // LevelControl and takes no Options, and a device rejects a payload
            // carrying a field its command never declared.
            //
            // Stored camelCased — the form a payload key actually arrives in,
            // so the check is a lookup rather than a conversion per send. The
            // value is what the argument OBLIGES a caller to do: a Map, not a
            // Set, because knowing an argument exists is only half of what the
            // send path has to check.
            //
            // The shape of the ANSWER, for the commands that have one, is the
            // same read in the opposite direction: a reply's fields are argument
            // rows on the reply command, reached through the pairing the catalog
            // states (migration 2067) rather than by matching command ids —
            // DoorLock pairs GetWeekDaySchedule 12 with reply 12 but GetUser 27
            // with reply 28, so no id rule is right twice.
            const Args = {};
            const Replies = {};
            for (const [cluster_id, Commands_] of Object.entries(Dict.CLUSTER_COMMAND_DICT?.[this.protocol] ?? {})) {
                for (const Cmd of Object.values(Commands_)) {
                    const key = `${cluster_id}.${Cmd.name}`;
                    for (const Arg of Dict.commandArgs(this.protocol, cluster_id, Cmd.command_id)) {
                        (Args[key] ??= new Map()).set(camelKey(Arg.name), {
                            is_optional: !!Arg.is_optional,
                            is_nullable: !!Arg.is_nullable,
                            is_secret:   !!Arg.is_secret,
                            type:        Arg.type ?? null,
                        });
                    }
                    if (Cmd.response_command_id == null) continue;
                    const Reply = Dict.CLUSTER_REPLY_DICT?.[this.protocol]?.[cluster_id]?.[Cmd.response_command_id];
                    if (!Reply) continue;
                    Replies[key] = {
                        name:   Reply.name,
                        fields: Dict.commandArgs(this.protocol, cluster_id, Reply.command_id, 'server')
                            .map(Arg => ({
                                argument_id: Arg.argument_id,
                                name:        Arg.name,
                                key:         camelKey(Arg.name),
                                type:        Arg.type ?? null,
                            })),
                    };
                }
            }

            this.OPTION_BITS     = Bits;
            this.COMMAND_ARGS    = Args;
            this.COMMAND_REPLIES = Replies;

            log(this.app, 'INFO', 'MatterCommands.load',
                `Loaded ${Object.keys(Args).length} command signatures, ` +
                `${Object.keys(Replies).length} reply shapes, ` +
                `Options bits for ${Object.keys(Bits).length} cluster(s)`);

        } catch (error) {
            // Leaving both unset is the honest failure: reviseArgList shows the
            // raw pair again, _applyOptionBits stops composing so commands still
            // carry the fields they must, and the unknown-key check goes quiet
            // rather than warning about everything. Worse form, working commands.
            this.OPTION_BITS     = null;
            this.COMMAND_ARGS    = null;
            this.COMMAND_REPLIES = null;
            log(this.app, 'ERROR', 'MatterCommands.load', 'Failed to load command maps', error);
        }
    }

    /**
     * Name the fields of a command's REPLY, and name their enum values.
     *
     * The mirror of ProtocolAdapter._resolveEventPayload, deliberately: an event payload and a
     * command reply are the same problem — a bag of values whose meaning lives
     * in the catalog — and they resolve through the same type dictionary. What
     * differs is only where the field list comes from, so that is the only part
     * written twice.
     *
     * ★ THE REPLY IS FOUND BY WHAT THE COMMAND DECLARES, never by its id.
     * `response_command_id` (migration 2067) carries the spec's own pairing:
     * DoorLock answers GetWeekDaySchedule (12) with command 12 and GetUser (27)
     * with command 28, and Thermostat answers GetWeeklySchedule (2) with
     * command 0. An id rule would be right on one and wrong on the next.
     *
     * ⚠ THE VALUES ARRIVE ALREADY NAMED. The library hands back camelCased
     * keys, so this does not have to reconstruct the payload — it says which of
     * those keys the reply DECLARES, in declared order, and what each one
     * means. A key the catalog does not declare is passed through untouched
     * under `extra` rather than dropped: a device that answers with more than
     * the spec promises is reporting something, and silently discarding it is
     * how the last class of bug in this file stayed invisible.
     *
     * @returns {{reply_name: string|null, fields: object[], extra: object}}
     *   fields: [{ argument_id, name, type, value, display }] in declared order.
     */
    resolveReply(cluster_id, command_name, data) {
        const Reply_ = this.COMMAND_REPLIES?.[`${cluster_id}.${command_name}`];
        if (!Reply_) return { reply_name: null, fields: [], extra: { ...(data ?? {}) } };

        const Values = this.app.Dictionaries?.CLUSTER_TYPE_VALUE_DICT?.[this.protocol]?.[cluster_id] ?? {};
        const payload = data ?? {};
        const claimed = new Set();
        const fields  = [];

        for (const Field_ of Reply_.fields) {
            claimed.add(Field_.key);
            if (!(Field_.key in payload)) continue;   // optional field the device omitted

            const value = payload[Field_.key];
            // ⚠ ONLY A SCALAR GETS A NAME — the same rule as the event path, for
            // the same reason: a dictionary lookup coerces its key to a string,
            // so a LIST would resolve as though it were its first element, and a
            // STRUCT has no enum row at all. Both keep their raw value.
            const scalar  = typeof value === 'number' || typeof value === 'string';
            const display = scalar ? (Values?.[Field_.type]?.[value]?.name ?? null) : null;
            fields.push({
                argument_id: Field_.argument_id,
                name:        Field_.name,
                type:        Field_.type,
                value,
                display,
            });
        }

        const extra = {};
        for (const [key, value] of Object.entries(payload)) {
            if (!claimed.has(key)) extra[key] = value;
        }

        return { reply_name: Reply_.name, fields, extra };
    }

    /**
     * Compare a composed payload against the command's declared signature, both
     * ways: keys the command never declared, and mandatory arguments nobody
     * supplied.
     *
     * ⚠ NEITHER MISTAKE IS REJECTED. Nothing between here and the device
     * compares a payload against a signature, so both travel the whole way and
     * simply do not happen — the command still acks, and the part the caller
     * asked for is silently absent.
     *
     * ★ THE TWO HALVES FAIL DIFFERENTLY AND BOTH ARE SILENT.
     *  · A WRONG KEY is ignored. That is how `transition_time` (for
     *    `transitionTime`) sat in the dimmer slider unnoticed: it was always
     *    null, so nothing visibly broke.
     *  · A MISSING MANDATORY ARGUMENT is the one that bites, and it bites
     *    unevenly, which is why it needs a detector rather than a habit.
     *    LevelControl's TransitionTime is NULLABLE, so MoveToLevel has always
     *    worked without it and taught everyone that leaving it out is fine.
     *    ColorControl's is NOT — MoveToColorTemperature and
     *    MoveToHueAndSaturation both require a real number. The same omission
     *    is harmless on one cluster and fatal on the next.
     *
     * A nullable argument never reaches here missing — _applyMandatoryNulls has
     * already written the null that says "not specified", because the wire does
     * NOT read an absent field as one. That is the distinction separating the
     * two clusters above: one has a null to fall back on, the other does not.
     *
     * ★ WARNS, NEVER DROPS AND NEVER FILLS IN. The dictionary is not complete —
     * three ColorControl commands were missing their Options pair until
     * migration 2048 — so an unrecognised key is not proof the DEVICE would have
     * refused it, and inventing a value for a missing one would send a command
     * nobody wrote. Say what is wrong; send what was asked.
     */
    _warnPayloadMismatch(cluster_id, command_name, payload) {
        if (!this.COMMAND_ARGS) return;

        const Declared = this.COMMAND_ARGS[`${cluster_id}.${command_name}`];
        if (!Declared) return;

        const unknown = Object.keys(payload).filter(key => !Declared.has(key));
        const missing = [...Declared.entries()]
            .filter(([name, Arg]) =>
                !Arg.is_optional && !Arg.is_nullable && payload[name] === undefined)
            .map(([name]) => name);

        if (unknown.length === 0 && missing.length === 0) return;

        const parts = [];
        if (missing.length) {
            parts.push(`mandatory argument(s) NOT SENT — the device will reject or ignore ` +
                       `the command: ${missing.join(', ')}`);
        }
        if (unknown.length) {
            parts.push(`payload key(s) the command does not declare — sent anyway, and the ` +
                       `device will ignore them: ${unknown.join(', ')}`);
        }

        log(this.app, 'WARN', 'MatterCommands.compose',
            `${cluster_id}.${command_name}: ${parts.join('; ')}. ` +
            `Declared: ${[...Declared.keys()].join(', ') || '(none)'}`);
    }

    /**
     * Replace the Options mask/override pair with one checkbox per bit.
     *
     * ⚠ THE OBVIOUS ACTION ON THE RAW PAIR IS A NO-OP. Two identically labelled
     * checkbox groups, where ticking ExecuteIfOff under Override and not under
     * Mask means "consult the device's own setting" — i.e. nothing. The routine
     * saves, runs, reports success, and the option it names never applied.
     *
     * The bit's own name is kept as the argument name, so a routine's stored
     * params still read against the form that produced them; only the wire
     * fields go, and _applyOptionBits puts those back.
     */
    reviseArgList(cluster_id, args) {
        return this._offerTransitionTime(
            this._collapseHueSaturation(this._collapseOptionBits(cluster_id, args)));
    }

    /**
     * Offer Matter's TransitionTime as the ramp duration the SYSTEM speaks.
     *
     * ★ transition_ms IS NOT A NEW IDEA HERE — it is the one this codebase has
     * been using all along, and this is the last caller to reach it. A curve
     * fades a lamp with `transition_ms: 5000` (DeviceService._levelCurveValue)
     * and every interactive slider sends `AT_ONCE` ({ transition_ms: 0 }); both
     * arrive as milliseconds and _applyTransitionTime renders them to the
     * tenths-of-a-second the wire wants. Only the routine editor was still
     * reading the raw dictionary argument, which is why a step could not say
     * "fade over two seconds" while a curve could.
     *
     * ⚠ THE TENTHS STAY IN THIS FILE, and that is the whole reason the swap
     * happens here rather than in the editor. 1/10 of a second is a Matter unit;
     * a routine step that stored 20 to mean two seconds would be a protocol
     * detail written into the database, waiting for the first adapter that
     * counts in something else. Milliseconds are what every other duration in
     * the system is in.
     *
     * OPTIONAL, WHERE THE WIRE FIELD IS MANDATORY. Nobody should have to answer
     * "how long" to set a color, so the form does not ask — the routine editor
     * stores 0 when the field is untouched, exactly as it has always sent 0 for
     * the hidden argument this replaces. ColorControl's TransitionTime is
     * mandatory and NOT nullable, so something must always supply it; the
     * difference is that now it can be a number the user chose.
     */
    _offerTransitionTime(args) {
        const Transition = args.find(Arg => Arg.name === 'TransitionTime');
        if (!Transition) return args;

        const revised = args.filter(Arg => Arg !== Transition);
        revised.push({
            argument_id:  Transition.argument_id,
            name:         'transition_ms',
            input_type:   'duration_ms',
            label:        'Transition',
            unit:         null,     // derived from the input type — see argUnit
            is_optional:  true,
            is_nullable:  false,
            hint:         'How long the change takes. Blank or 0 happens at once.',
            applies_when: null,
            default:      0,
            min:          0,
            // The wire field is a 16-bit count of tenths, so 6553.5 seconds is
            // the ceiling however the value is spelled above it.
            max:          65535 * 100,
        });
        return revised.sort((a, b) => a.argument_id - b.argument_id);
    }

    /** @see reviseArgList — the Options half of it. */
    _collapseOptionBits(cluster_id, args) {
        const Bits = this.OPTION_BITS?.[cluster_id];
        if (!Bits) return args;

        const Pair = args.filter(Arg => Arg.name === 'OptionsMask' || Arg.name === 'OptionsOverride');
        if (Pair.length === 0) return args;

        // The vacated ids, so the checkboxes land where the pair stood rather
        // than after arguments the user fills in first.
        const spare_ids = Pair.map(Arg => Arg.argument_id).sort((a, b) => a - b);
        const revised   = args.filter(Arg => !Pair.includes(Arg));

        Object.entries(Bits)
            .sort((a, b) => a[1] - b[1])
            .forEach(([bit_name, bit_value], index) => {
                const Text = MatterCommands.OPTION_BIT_TEXT[bit_name] ?? {};
                revised.push({
                    argument_id:  spare_ids[index] ?? (spare_ids[spare_ids.length - 1] + index),
                    name:         bit_name,
                    input_type:   'boolean',
                    label:        Text.label ?? null,
                    unit:         null,
                    // Unticked is a complete answer — see _applyOptionBits for
                    // why it is a real "no" rather than an absence.
                    is_optional:  true,
                    is_nullable:  false,
                    hint:         Text.hint ?? null,
                    applies_when: null,
                });
            });

        return revised.sort((a, b) => a.argument_id - b.argument_id);
    }

    /**
     * Replace Hue and Saturation with the one thing they mean: a color.
     *
     * ⚠ NEITHER HALF MEANS ANYTHING ALONE. Hue 85 is not a color; it is a
     * direction round a wheel, and the color it names depends entirely on the
     * saturation beside it. Offered as two boxes of 0-254 the pair is not an
     * argument a person can answer — which is the same complaint the raw
     * Options pair answers, and this is the same fix: one control for one
     * decision, and the wire fields composed back on the way out.
     *
     * ★ IDENTIFIED BY THE PAIR, NOT BY THE COMMAND. reviseArgList is handed one
     * command's arguments and not its name, and it does not need it: only
     * MoveToHueAndSaturation declares both, so MoveToHue and MoveToSaturation —
     * which set one axis on purpose — are left exactly as they are.
     *
     * The composed argument travels in DEGREES and PERCENT, so nothing above
     * this file has to know that Matter counts color in bytes.
     * _applyHueSaturation is the half that puts the bytes back.
     */
    _collapseHueSaturation(args) {
        const Hue = args.find(Arg => Arg.name === 'Hue');
        const Sat = args.find(Arg => Arg.name === 'Saturation');
        if (!Hue || !Sat) return args;

        const revised = args.filter(Arg => Arg !== Hue && Arg !== Sat);
        revised.push({
            // The earlier of the two ids, so the color lands where the pair
            // stood rather than after the arguments filled in around it.
            argument_id:  Math.min(Hue.argument_id, Sat.argument_id),
            name:         'Color',
            input_type:   'color_hs',
            label:        null,
            unit:         null,
            // Both halves are mandatory on the wire and the composed argument
            // inherits that: there is no color with the hue left out.
            is_optional:  false,
            is_nullable:  false,
            hint:         null,
            applies_when: null,
        });
        return revised.sort((a, b) => a.argument_id - b.argument_id);
    }

    /**
     * Compose the color the picker chose back into the hue/saturation pair the
     * command actually takes — the other half of _collapseHueSaturation.
     *
     * Keyed on what the DICTIONARY says the command declares, so a caller that
     * already speaks hue and saturation is never second-guessed and a command
     * that takes neither is left alone.
     */
    _applyHueSaturation(cluster_id, command_name, payload) {
        if (payload.color == null || typeof payload.color !== 'object') return payload;

        const out = { ...payload };
        const { hue_deg, sat_pct } = out.color;
        delete out.color;

        // ⚠ A LOADED MAP WITH NO ENTRY IS PROOF OF ABSENCE; a map that never
        // loaded is not. Without the first half a stray `color` would compose
        // hue and saturation onto a command that takes neither; without the
        // second, a failed load would silently drop the color the user asked
        // for. The two cases need different answers, so both are tested.
        const Loaded   = this.COMMAND_ARGS;
        const Declared = Loaded?.[`${cluster_id}.${command_name}`];
        if (Loaded && !(Declared?.has('hue') && Declared?.has('saturation'))) return payload;
        if (!Number.isFinite(Number(hue_deg)) || !Number.isFinite(Number(sat_pct))) return out;

        const { HUE_MAX, SAT_MAX } = MatterCommands;
        // Hue wraps: 360° and 0° are the same red, and the wire has one byte for
        // it. Modulo rather than clamp, so a picker that lands on the far edge
        // does not stick at the last byte short of the turn.
        out.hue        = Math.round(((Number(hue_deg) % 360) / 360) * HUE_MAX);
        out.saturation = Math.round(Math.max(0, Math.min(100, Number(sat_pct))) / 100 * SAT_MAX);
        return out;
    }

    /**
     * Compose the checkboxes reviseArgList offered back into the mask/override
     * pair the command actually takes.
     *
     * ★ ALWAYS SENT, EVEN WHEN NOTHING WAS TICKED. The fields are mandatory, and
     * this is the half that makes hiding them safe — the reason an earlier
     * attempt to simply suppress them broke every MoveToLevel.
     *
     * ★ EVERY OFFERED BIT IS MASKED, so an unticked box is a decision and not a
     * shrug. The wire encoding also allows "defer to whatever the device has
     * stored", which would make a routine's behaviour depend on a vendor default
     * this system never reads or writes — the same routine doing different
     * things on two bulbs, with nothing on screen to say so. The checkbox is the
     * truth: ticked does it, unticked does not.
     */
    _applyOptionBits(cluster_id, command_name, payload) {
        if (!this.COMMAND_ARGS?.[`${cluster_id}.${command_name}`]?.has('optionsMask')) return payload;

        const Bits = this.OPTION_BITS?.[cluster_id] ?? {};
        const out  = { ...payload };
        let mask = 0, override = 0;

        for (const [bit_name, bit_value] of Object.entries(Bits)) {
            mask |= bit_value;
            // Keys arrive camelCased (_toCamelCaseKeys); the stored param is the
            // bit's own PascalCase name.
            const key = camelKey(bit_name);
            if (out[key] === true || out[key] === 1 || out[key] === 'true') override |= bit_value;
            delete out[key];
        }

        out.optionsMask     = mask;
        out.optionsOverride = override;
        return out;
    }

    /**
     * Render a protocol-neutral ramp duration (transition_ms) onto Matter's
     * TransitionTime, whose unit is 1/10 of a second — the tenths conversion is
     * a Matter detail and stays here. Also supplies the mandatory Options fields
     * when the caller left them out. Routine actions carry an explicit
     * TransitionTime from the arg dict and never set transition_ms, so they pass
     * through untouched.
     *
     * Not a LevelControl idea, despite arriving as one from the curve path:
     * ColorControl times its fades the same way, and its TransitionTime is
     * MANDATORY and NOT NULLABLE where LevelControl's may be omitted. A caller
     * that wants a color to land at once says so with transition_ms 0 rather
     * than by saying nothing.
     */
    _applyTransitionTime(payload) {
        if (payload.transition_ms == null) return payload;
        const out = { ...payload };
        out.transitionTime   = Math.round(out.transition_ms / 100);
        out.optionsMask    ??= 0;
        out.optionsOverride ??= 0;
        delete out.transition_ms;
        return out;
    }

    /**
     * Render a color temperature the system speaks — Kelvin — onto the mireds
     * argument the command actually declares.
     *
     * ★ THE UNIT INVERTS, AND ONLY THIS FILE SHOULD KNOW IT. Every reader in
     * the system has been handed Kelvin, because attribute_dict marks
     * ColorTemperatureMireds and both physical limits conversion_type
     * 'color_temp' and resolveConversion turns them at the door. The write side
     * had no such door: ColorTemperatureMireds is is_writable=0, so the only
     * way to set it is MoveToColorTemperature, whose argument is raw mireds. A
     * caller that sent its Kelvin straight through would ask a 2700 K bulb for
     * 2700 mireds — 370 K, off the bottom of every physical range there is.
     *
     * Keyed on the argument the DICTIONARY says the command takes, so a command
     * that does not declare it is left alone and a caller that already speaks
     * mireds is never second-guessed.
     */
    _applyColorTemperature(cluster_id, command_name, payload) {
        if (payload.kelvin == null) return payload;

        const out = { ...payload };
        const kelvin = Number(out.kelvin);
        delete out.kelvin;

        const Declared = this.COMMAND_ARGS?.[`${cluster_id}.${command_name}`];
        // No loaded signature is not proof of absence — the maps may have
        // failed to load — so fall back to naming the argument outright rather
        // than silently dropping the temperature the user asked for.
        if (Declared && !Declared.has('colorTemperatureMireds')) return payload;
        if (!Number.isFinite(kelvin) || kelvin <= 0) return out;

        out.colorTemperatureMireds = Math.round(MatterCommands.MIRED_SCALE / kelvin);
        return out;
    }

    /**
     * Supply an explicit null for every argument the command declares as
     * MANDATORY and NULLABLE that the caller left out.
     *
     * ★ ABSENT AND NULL ARE NOT THE SAME ANSWER ON THE WIRE, and believing they
     * were is what silently broke the brightness slider. A device checks
     * PRESENCE before it checks type: a mandatory field that is missing is
     * refused outright (ValidationMandatoryFieldMissingError), while the same
     * field sent as null is accepted and means what its absence was meant to
     * mean — a MoveToLevel with a null TransitionTime rides the lamp's own
     * default ramp. Every field the slider named was correct; the one it did not
     * name is the one that failed it.
     *
     * Writing a null is not inventing a value — null IS the encoding of "not
     * specified", which is precisely what the caller said. A mandatory argument
     * that is NOT nullable has no such encoding, so it is still only warned
     * about below: any number chosen for it would be a command nobody wrote.
     */
    _applyMandatoryNulls(cluster_id, command_name, payload) {
        const Declared = this.COMMAND_ARGS?.[`${cluster_id}.${command_name}`];
        if (!Declared) return payload;

        const out = { ...payload };
        for (const [name, Arg] of Declared) {
            if (!Arg.is_optional && Arg.is_nullable && out[name] === undefined) {
                out[name] = null;
            }
        }
        return out;
    }

    /**
     * Turn any argument the catalog declares as an octet string into bytes: a PIN
     * typed as "1234" reaches the lock as those four characters.
     */
    encodeOctetStrings(cluster_id, command_name, payload) {
        const Declared = this.COMMAND_ARGS?.[`${cluster_id}.${command_name}`];
        if (!Declared || !payload || typeof payload !== 'object') return payload;

        let encoded = null;
        for (const [key, value] of Object.entries(payload)) {
            if (typeof value !== 'string') continue;
            if (!/octet/i.test(Declared.get(key)?.type ?? '')) continue;
            encoded ??= { ...payload };
            encoded[key] = this._octetArgument(value);
        }
        return encoded ?? payload;
    }

    // An octet string, as the library takes it: the bytes themselves.
    _octetArgument(value) {
        return new Uint8Array(Buffer.from(value, 'utf8'));
    }

    /**
     * Replace every argument the catalog marks `is_secret` with a placeholder.
     *
     * The catalog decides, not this function: a door PIN is a secret because
     * cluster_command_arg_dict says CredentialData is one (migration 2059), so
     * an argument marked later is covered here with no code change. The keys
     * stay — an audit line saying which command ran on which slot is worth
     * having; only the value that would open the door goes.
     *
     * @param {number} cluster_id
     * @param {string} command_name
     * @param {*}      payload      - Command arguments, or any non-object value
     * @returns {*} the payload with secret values replaced
     */
    redact(cluster_id, command_name, payload) {
        if (!payload || typeof payload !== 'object') return payload;

        const Declared = this.COMMAND_ARGS?.[`${cluster_id}.${command_name}`];
        if (!Declared) return payload;

        let redacted = null;
        for (const key of Object.keys(payload)) {
            if (!Declared.get(key)?.is_secret) continue;
            redacted ??= { ...payload };
            redacted[key] = '[redacted]';
        }
        return redacted ?? payload;
    }
}
