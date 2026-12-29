// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// MATTER CREDENTIALS — a lock's users and their access codes
// ============================================================================
// Matter's DoorLock keeps USERS in numbered slots, each holding CREDENTIALS
// (here, PINs). This file reads and writes them, and turns a lock event back
// into the person whose code was used:
//
//   supports / list / names   which slots are occupied, and by whom
//   add / changePin / remove  SetUser + SetCredential, Modify, ClearUser
//   describeEvent             "Cynthia unlocked it", from the event's UserIndex
//
// ★ A PIN NEVER COMES BACK. Matter returns credential INDICES, not their data,
// and every payload that carries one is logged through MatterCommands.redact.
// On the wire a PIN is an OCTET STRING (MatterCommands.encodeOctetStrings).
//
// Reaches the device only through two calls the adapter hands it — `read` (an
// attribute) and `command` (one cluster command, its reply returned) — so it
// never touches a peer or the library itself.
// ============================================================================

import { log }     from '../../../../shared/Utils.js';
import { parseId } from '../../../../shared/cid.js';

export class MatterCredentials {
    // Commands that must BOTH be accepted before a service is treated as holding
    // credentials. Named rather than inferred from the cluster id: a device that
    // implements DoorLock without the USR feature answers neither, and the
    // AcceptedCommandList half catches a lock whose FeatureMap over-promises.
    static CREDENTIAL_COMMAND = {
        LIST: 'GetUser',
        SET:  'SetUser',
    };

    // How long a lock must report no further user change before its names are
    // read again.
    static REREAD_QUIET_MS = 10_000;

    // DoorLock attributes that bound what a lock can hold.
    static ATTRIBUTE = {
        TOTAL_USERS:    17,  // uint16 — how many user slots exist at all
        MAX_PIN_LENGTH: 23,  // uint8 — longest PIN this lock will accept
        MIN_PIN_LENGTH: 24,  // uint8 — shortest PIN this lock will accept
    };

    /**
     * @param {object} app
     * @param {string} protocol
     * @param {object} Hooks_
     * @param {MatterCommands} Hooks_.Commands  shapes payloads and names replies
     * @param {Function} Hooks_.read     async (node_id, endpoint_id, cluster_id, attribute_id) -> value | null
     * @param {Function} Hooks_.command  async (node_id, endpoint_id, cluster_id, command_name, payload) -> reply
     */
    constructor(app, protocol, Hooks_) {
        this.app       = app;
        this.protocol  = protocol;
        this._Commands = Hooks_.Commands;
        this._read     = Hooks_.read;
        this._command  = Hooks_.command;

        // cluster_cid → Map(slot → name) for access codes. Filled by
        // listCredentials, invalidated by the lock's own LockUserChange events,
        // and read when a timeline row needs to say WHO opened the door rather
        // than paying a device round-trip per row.
        this._credentialNames = new Map();
        this._CHANGES  = new Map();   // cluster_cid → how many user changes it has reported
        this._READING  = new Map();   // cluster_cid → the names read under way (shared)
        this._REREAD   = new Map();   // cluster_cid → timer reading them again after a change
    }

    /**
     * Drop a service's cached names — the lock reported a user change — and read
     * them again once it has been quiet for a while. One change arrives as
     * several events, and the access-codes card reads the list itself after its
     * own, which leaves nothing to do here.
     */
    forget(cluster_cid) {
        this._credentialNames.delete(cluster_cid);
        this._CHANGES.set(cluster_cid, (this._CHANGES.get(cluster_cid) ?? 0) + 1);
        clearTimeout(this._REREAD.get(cluster_cid));
        const timer = setTimeout(() => {
            this._REREAD.delete(cluster_cid);
            this.app.DeviceService.readCredentialNames([cluster_cid]);
        }, MatterCredentials.REREAD_QUIET_MS);
        timer.unref?.();
        this._REREAD.set(cluster_cid, timer);
    }

    /** Can names() answer without asking the lock? */
    known(cluster_cid) {
        return this._credentialNames.has(cluster_cid) || !this.supports(cluster_cid);
    }

    /**
     * Whether this cluster holds credentials we can read and write.
     *
     * Asks eligibleCommands, which already filters by the FeatureMap AND the
     * AcceptedCommandList — the same two declarations that decide whether a
     * command would work at all. Nothing here knows a lock's model or vendor,
     * so a lock that declares users gets the surface and one that does not
     * never shows it.
     */
    supports(cluster_cid) {
        const accepted = new Set(
            this.app.DeviceService.eligibleCommands(cluster_cid).map(c => c.name)
        );
        return accepted.has(MatterCredentials.CREDENTIAL_COMMAND.LIST)
            && accepted.has(MatterCredentials.CREDENTIAL_COMMAND.SET);
    }

    /**
     * Read every occupied user slot on a lock.
     *
     * ★ SEQUENTIAL, NEVER PARALLEL. Ten concurrent GetUsers to a Thread lock
     * had the last two answer "Operation aborted" — the device services these
     * one at a time, and firing them together simply loses the tail.
     *
     * ★ The walk follows NextUserIndex when the lock offers one (O(occupied)
     * rather than O(capacity), which matters on a 250-slot lock) and steps by
     * one when it does not. Measured: an EMPTY lock answers null, so a walk
     * that trusted NextUserIndex alone would stop at slot 1 and report an empty
     * lock as empty — right by accident. A lock that names a NextUserIndex at
     * or behind the current slot is not trusted either; that would loop.
     *
     * A PIN never appears here. Matter returns credential INDICES, not their
     * data, so the list can say a slot holds two credentials and can never say
     * what they are — which is the correct behaviour anyway.
     */
    async list(cluster_cid, include_codes = true) {
        const { node_id, endpoint_id, cluster_id } = parseId(cluster_cid);
        const A = MatterCredentials.ATTRIBUTE;

        const [capacity, max_length, min_length] = await Promise.all([
            this._read(node_id, endpoint_id, cluster_id, A.TOTAL_USERS),
            this._read(node_id, endpoint_id, cluster_id, A.MAX_PIN_LENGTH),
            this._read(node_id, endpoint_id, cluster_id, A.MIN_PIN_LENGTH),
        ]);

        const slots  = Number(capacity) || 0;
        const limits = {
            capacity:   slots,
            min_length: min_length == null ? null : Number(min_length),
            max_length: max_length == null ? null : Number(max_length),
        };
        if (!include_codes) return limits;

        const codes   = [];
        const changes = this._CHANGES.get(cluster_cid);

        // Bounded by the slot count however the walk moves, so a lock that
        // misreports NextUserIndex costs one wasted pass and not a hang.
        for (let index = 1, visited = 0; index <= slots && visited < slots; visited++) {
            const User_ = await this._getUserSlot(node_id, endpoint_id, cluster_id, index);
            if (User_?.occupied) codes.push(User_.code);

            const next = Number(User_?.next_index);
            if (Number.isInteger(next) && next > index) { index = next; continue; }

            // ★ A NULL NextUserIndex MEANS TWO DIFFERENT THINGS, and which one
            // is told apart by the slot it came from. From an OCCUPIED slot it
            // is the spec's "no more occupied users" — stop, because walking the
            // remaining slots is a second of lock traffic each to be told what
            // the lock already said. From an EMPTY slot it is ambiguous: an
            // empty lock answers exactly this at slot 1 (measured), and so does
            // a lock that does not implement the chain at all. Keep stepping
            // there, because a code that is not listed is a code nobody can
            // revoke, and that is the worse failure of the two.
            if (User_?.occupied) break;
            index += 1;
        }

        // Warm the name cache from the same read. A timeline that says who
        // opened the door needs slot → name, and this is the one place that
        // pairing is already in hand. Not if a change was reported meanwhile:
        // this read may be from before it.
        if (this._CHANGES.get(cluster_cid) === changes) {
            this._credentialNames.set(cluster_cid, new Map(codes.map(c => [c.index, c.name])));
        }

        return { ...limits, used: codes.length, codes };
    }

    /**
     * Slot → name for a service's credentials, from cache unless refreshed.
     *
     * ★ The cache is not a guess about staleness: the lock REPORTS every add
     * and clear as a LockUserChange event, and that is what invalidates it (see
     * MatterAdapter._clusterEvent, which calls forget). So a name is wrong only
     * between a change made on the lock's own keypad — which this protocol
     * cannot see at all — and the next explicit read.
     */
    async names(cluster_cid, refresh = false) {
        if (!refresh && this._credentialNames.has(cluster_cid)) {
            return this._credentialNames.get(cluster_cid);
        }
        if (!this.supports(cluster_cid)) return new Map();

        // Fills the cache. Shared: the lock serves one read at a time, about a
        // second for each user.
        if (!this._READING.has(cluster_cid)) {
            this._READING.set(cluster_cid,
                this.list(cluster_cid).finally(() => this._READING.delete(cluster_cid)));
        }
        await this._READING.get(cluster_cid);
        return this._credentialNames.get(cluster_cid) ?? new Map();
    }

    /**
     * The people a lock event's UserIndex can name, for a watch to pick from
     * ("Who: Cynthia") instead of comparing a slot number nobody knows.
     *
     * Read from the cache only — the caller warms it first (credentialNames),
     * the way the timeline does, because this answers inside a synchronous
     * describer.
     *   · a lock that keeps no users: [] — the index is always empty, so there
     *     is nobody to choose and the field is left out;
     *   · names not read (the lock did not answer): null — the field falls back
     *     to the plain number it is, so a stored condition still loads whole
     *     rather than being dropped by a form that cannot show it;
     *   · otherwise one choice per occupied slot, `person` its name or null.
     */
    whoChoices(cluster_cid) {
        if (!this.supports(cluster_cid)) return [];
        const names = this._credentialNames.get(cluster_cid);
        if (!names) return null;
        return [...names.entries()]
            .sort(([a], [b]) => a - b)
            .map(([index, name]) => ({ value: String(index), person: name || null, slot: index }));
    }

    /**
     * Turn a lock event into the two strings a timeline row is made of.
     *
     * ★ WHO, NOT JUST HOW. A `UserIndex` on the event is the slot whose code was
     * used, and the cache turns that into the name it was issued under — so the
     * row reads "Cynthia" rather than "Keypad".
     *
     * ⚠ THE ACTOR IS A PERSON OR IT IS NOTHING. It used to fall back to the
     * OperationSource, so an unattributable unlock read "Biometric" — but the
     * method now travels in its own field and the timeline draws it as a glyph,
     * so the word only said a second time what the picture already said. An
     * event that names nobody names nobody, and the reader still sees how.
     *
     * ⚠ Only credentials issued OVER MATTER carry a UserIndex. A code living in
     * the lock vendor's own store reports `Button` with no index and can never
     * be attributed — see the events project note. The silence is not a bug.
     */
    describeEvent(cluster_cid, event_name, fields) {
        const by    = Object.fromEntries((fields ?? []).map(f => [f.name, f]));
        const index = by.UserIndex?.value;
        const name  = index == null ? null : this._credentialNames.get(cluster_cid)?.get(Number(index));
        const who   = name || (index == null ? null : `Slot ${index}`);

        // The door was operated. Named only if the credential was issued through
        // us — a code kept in the lock vendor's own store arrives with no index
        // and nothing here can turn it into a person.
        if (by.LockOperationType?.display) {
            return {
                label:  by.LockOperationType.display,
                actor:  who,
                // ★ THE OPERATION AND THE STATE ARE ONE HAPPENING. The lock
                // reports an unlock TWICE — once as this event, once as
                // LockState going Locked → Unlocked milliseconds either side of
                // it — and a timeline that prints both says the door opened
                // twice. Saying which attribute this event EXPLAINS, and what it
                // moved that attribute TO, lets the reader fold the pair into the
                // single line it always was. Which attribute a lock operation
                // moves is DoorLock's vocabulary, so the answer belongs here and
                // nowhere else.
                //
                // ⚠ THE VALUE IS WHAT KEEPS THE PAIRING HONEST. An unlock of an
                // ALREADY-unlocked door moves nothing, so it has no partner, and
                // proximity alone would let it claim the next real change — the
                // timeline would then name the wrong person for locking the
                // door. A `value` we cannot name (an operation type this map
                // does not cover) pairs on proximity alone, as before.
                annotates: {
                    attribute: 'LockState',
                    value:     { Lock: 'Locked', Unlock: 'Unlocked', Unlatch: 'Unlatched' }
                                   [by.LockOperationType.display] ?? null,
                },
                // ★ THE METHOD TRAVELS SEPARATELY FROM THE ACTOR. Once a slot
                // resolves to a person the actor says "Cynthia", and HOW she
                // opened the door would be lost — but that is exactly what a
                // reader wants to see beside the name. A neutral token, not an
                // icon name: which picture means "keypad" is the client's
                // business, and this file has no opinion about artwork.
                method: (by.OperationSource?.display ?? '').toLowerCase() || null,
            };
        }

        // The codes themselves changed. Two rows arrive per add — one for the
        // slot, one for the code in it — so the label says WHICH, rather than
        // printing the same sentence twice a second apart.
        const op = { Add: 'added', Clear: 'removed', Modify: 'changed' }[by.DataOperationType?.display];
        if (op) {
            const subject = by.LockDataType?.display === 'PIN' ? 'Access code' : 'Access code slot';
            return { label: `${subject} ${op}`, actor: who };
        }

        return null;
    }

    /**
     * Read one user slot and name what it holds.
     *
     * An unoccupied slot answers with every field null rather than with a
     * status of Available, so emptiness is read from the status being absent OR
     * naming Available — locks do both.
     */
    async _getUserSlot(node_id, endpoint_id, cluster_id, index) {
        let raw;
        try {
            raw = await this._command(node_id, endpoint_id, cluster_id,
                MatterCredentials.CREDENTIAL_COMMAND.LIST, { userIndex: index });
        } catch (error) {
            // One unreadable slot must not lose the slots after it: a sleepy
            // lock can abort a single request under load. Reported, skipped.
            log(this.app, 'WARN', 'MatterCredentials.list',
                `Slot ${index} on ${node_id}/${endpoint_id}/${cluster_id} unreadable: ${error.message}`);
            return null;
        }

        // The catalog knows this reply's shape and that UserStatus is a
        // UserStatusEnum — it used to be named here by hand, which was a second
        // copy of what _resolveCommandReply now reads off the dictionary.
        const { fields } = this._Commands.resolveReply(cluster_id, MatterCredentials.CREDENTIAL_COMMAND.LIST, raw);
        const Field_ = new Map(fields.map(f => [f.name, f]));
        const valueOf   = (name) => Field_.get(name)?.value ?? null;
        const displayOf = (name) => Field_.get(name)?.display ?? null;

        const status      = valueOf('UserStatus');
        const credentials = Array.isArray(raw?.credentials) ? raw.credentials : [];
        // `Credentials` is a CredentialStruct list, so the resolver hands it
        // back unnamed and by value — the scalar rule. Read from the payload for
        // exactly that reason.
        const occupied    = status != null && displayOf('UserStatus') !== 'Available';

        return {
            occupied,
            next_index: valueOf('NextUserIndex'),
            // The credential list itself, for callers that must address one
            // (changing a PIN). The listing below deliberately carries only its
            // COUNT — see the method contract.
            credentials,
            code: {
                index,
                // A slot created outside our UI can carry no name at all; the
                // client decides what to call a nameless slot, not this adapter.
                name:             valueOf('UserName'),
                status:           displayOf('UserStatus') ?? status,
                type:             displayOf('UserType') ?? valueOf('UserType'),
                // Count only. See the method contract: never the credential data.
                credential_count: credentials.length,
            },
        };
    }

    /**
     * Look a catalog enum value up BY NAME.
     *
     * The reverse of what _resolveEventPayload does with the same dictionary.
     * Sending needs the number, and writing `1` for PIN in this file would be a
     * spec constant nobody could grep for — the catalog already names them all.
     */
    _enumValue(cluster_id, type, name) {
        const Values = this.app.Dictionaries?.CLUSTER_TYPE_VALUE_DICT?.[this.protocol]?.[cluster_id]?.[type] ?? {};
        for (const [item_id, Row] of Object.entries(Values)) {
            if (Row?.name === name) return Number(item_id);
        }
        throw new Error(`Matter catalog has no ${type} named "${name}" on cluster ${cluster_id}`);
    }

    /**
     * Add a PIN credential, in the two steps the protocol actually requires.
     *
     * ★ SetUser THEN SetCredential, not SetCredential alone. SetCredential can
     * create its own user by passing a null UserIndex, which is one round-trip
     * fewer and leaves the slot with NO NAME — and a list of nameless codes is
     * exactly what this feature exists to avoid. The name is the reason for the
     * extra call.
     *
     * ★ IF THE SECOND STEP FAILS THE FIRST IS UNDONE. Otherwise a failed add
     * leaves an occupied, named, credential-less slot that looks like a working
     * code in every listing and opens nothing.
     *
     * The lock is the authority on whether the code is acceptable — a duplicate
     * PIN or an exhausted slot comes back as a status, and is reported as what
     * it is rather than retried or smoothed over.
     */
    async add(cluster_cid, code) {
        const { node_id, endpoint_id, cluster_id } = parseId(cluster_cid);

        // The PIN feature is what makes a PIN credential meaningful; a lock
        // holding users without it takes RFID or nothing.
        const Cluster = this.app.DeviceService.getCluster(cluster_cid);
        if (!(Cluster?.active_features ?? []).includes('PIN')) {
            throw new Error('This lock does not accept PIN codes');
        }

        const { codes, capacity } = await this.list(cluster_cid);
        const taken = new Set(codes.map(c => c.index));

        // A named slot is checked and used; an unnamed one means "anywhere", and
        // the lowest free slot is the answer that keeps a lock's numbering
        // readable. Free is checked against what the WALK found — a code living
        // in the lock vendor's own store is invisible to it, so the lock itself
        // remains the last word and its refusal is reported as it comes.
        let index = Number(code.index) || 0;
        if (index) {
            if (index < 1 || index > capacity) {
                throw new Error(`This lock has slots 1 to ${capacity}`);
            }
            if (taken.has(index)) throw new Error(`Slot ${index} already holds a code`);
        } else {
            for (let i = 1; i <= capacity; i++) {
                if (!taken.has(i)) { index = i; break; }
            }
            if (!index) throw new Error('This lock has no free slots');
        }

        const ADD = this._enumValue(cluster_id, 'DataOperationTypeEnum', 'Add');

        await this._userCommand(node_id, endpoint_id, cluster_id, 'SetUser', {
            operationType:  ADD,
            userIndex:      index,
            userName:       code.name || null,
            userUniqueId:   null,
            userStatus:     this._enumValue(cluster_id, 'UserStatusEnum', 'OccupiedEnabled'),
            userType:       this._enumValue(cluster_id, 'UserTypeEnum',   'UnrestrictedUser'),
            credentialRule: this._enumValue(cluster_id, 'CredentialRuleEnum', 'Single'),
        });

        try {
            const result = await this._userCommand(node_id, endpoint_id, cluster_id, 'SetCredential', {
                operationType: ADD,
                credential: {
                    credentialType:  this._enumValue(cluster_id, 'CredentialTypeEnum', 'PIN'),
                    credentialIndex: index,
                },
                credentialData: code.pin,
                userIndex:      index,
                // Null for BOTH on purpose: the spec reads these as "set the
                // user's status/type" and the user was just created with the
                // ones we want. Sending them again re-states a decision already
                // made, and a lock is entitled to refuse the restatement.
                userStatus: null,
                userType:   null,
            });

            this._assertCredentialAccepted(result, cluster_id);
        } catch (error) {
            // Best-effort: if the undo fails too, the original failure is still
            // the one worth reporting.
            try {
                await this.remove(cluster_cid, index);
            } catch (undoError) {
                log(this.app, 'ERROR', 'MatterCredentials.add',
                    `Slot ${index} on ${cluster_cid} was created but neither filled nor removed: ${undoError.message}`);
            }
            throw error;
        }

        return { index, name: code.name || null };
    }

    /**
     * Replace the PIN on a slot that already exists, keeping its name.
     *
     * ★ MODIFY, NOT CLEAR-THEN-ADD. Removing and re-adding would free the slot
     * between the two calls — a failure in the middle leaves the person with no
     * code at all, and even a success would renumber nothing but would report
     * itself to the lock's own log as a removal followed by an addition. Modify
     * is one operation and reads as one.
     *
     * ★ THE CREDENTIAL INDEX IS READ, NOT ASSUMED. It usually matches the user
     * slot because that is how addCredential assigns it, but a code added by
     * another controller need not follow that, and writing to the wrong
     * credential index would silently change someone else's code.
     */
    async changePin(cluster_cid, index, pin) {
        const { node_id, endpoint_id, cluster_id } = parseId(cluster_cid);

        const User_ = await this._getUserSlot(node_id, endpoint_id, cluster_id, Number(index));
        if (!User_?.occupied) throw new Error('There is no code in that slot');

        const PIN_TYPE   = this._enumValue(cluster_id, 'CredentialTypeEnum', 'PIN');
        const credential = (User_.credentials ?? []).find(c => Number(c?.credentialType) === PIN_TYPE);
        if (!credential) throw new Error('That code has no PIN to change');

        const result = await this._userCommand(node_id, endpoint_id, cluster_id, 'SetCredential', {
            operationType: this._enumValue(cluster_id, 'DataOperationTypeEnum', 'Modify'),
            credential: {
                credentialType:  PIN_TYPE,
                credentialIndex: Number(credential.credentialIndex),
            },
            credentialData: pin,
            userIndex:      Number(index),
            // Null for both: this changes the CODE, and re-stating the slot's
            // status and type would be asking for a decision nobody made here.
            userStatus: null,
            userType:   null,
        });

        this._assertCredentialAccepted(result, cluster_id);
    }

    /**
     * Turn a SetCredential reply into a thrown refusal, or nothing.
     *
     * ★ THE LOCK'S OWN WORD FOR WHY, not one we would invent. DlStatus 0 is
     * Success; anything else is the device declining, and the catalog already
     * carries the name for each code — "DuplicateCode" tells a person what to do
     * next in a way "status 2" never will. An unknown code still reports its
     * number rather than being swallowed.
     *
     * Shared by the add and the change paths, which is the point: the two are
     * the only writers that can be refused, they were checking it identically,
     * and a refusal reported by one and ignored by the other would read as a
     * code that saved and then did not work.
     */
    _assertCredentialAccepted(result, cluster_id) {
        const status = Number(result?.status ?? 0);
        if (status === 0) return;

        const named = this.app.Dictionaries?.CLUSTER_TYPE_VALUE_DICT?.[this.protocol]?.[cluster_id]
            ?.DlStatus?.[status]?.name ?? `status ${status}`;
        throw new Error(`The lock refused the code (${named})`);
    }

    /**
     * Clear a user slot and everything in it.
     *
     * ClearUser rather than ClearCredential: a slot whose only credential is
     * gone still reads as occupied in every listing, so clearing the credential
     * alone would look like a code that cannot be used and cannot be removed.
     */
    async remove(cluster_cid, index) {
        const { node_id, endpoint_id, cluster_id } = parseId(cluster_cid);
        await this._userCommand(node_id, endpoint_id, cluster_id, 'ClearUser', {
            userIndex: Number(index),
        });
    }

    /**
     * Send one user-management command and hand back its response.
     *
     * Separate from sendClusterCommand because these are the only commands we
     * send whose ANSWER is the point — SetCredential's status is how a duplicate
     * PIN is discovered. Nothing here reaches the echo-verification or
     * origin-stamp machinery: a user slot is not a device state, and there is no
     * attribute for it to land on.
     */
    async _userCommand(node_id, endpoint_id, cluster_id, command_name, payload) {
        payload = this._Commands.encodeOctetStrings(cluster_id, command_name, payload);

        log(this.app, 'DEBUG', 'MatterCredentials._userCommand',
            `Sending ${command_name} to ${node_id}/${endpoint_id}/${cluster_id} ` +
            `payload=${JSON.stringify(this._Commands.redact(cluster_id, command_name, payload))}`);

        return await this._command(node_id, endpoint_id, cluster_id, command_name, payload);
    }
}
