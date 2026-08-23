// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// Notification.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// Resolving a sound is where two bugs of the same family landed, three days
// apart, and both reached the user as the same sentence: "Sound not found in
// ./sounds: <something that was never a filename>".
//
// The shape is always a caller handing this a KIND where a NAME belongs. It
// cannot be caught by reading the call — 'chime' and 'file' are perfectly good
// strings — only by asking what the resolver does with them.
//
// Built with Object.create so the constructor's timers, mail transport and
// player stay out of it. What is under test is a pure lookup over a map.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import { Notification } from '../server/classes/notification/Notification.js';

// A resolver over a known library, with a configured default that is NOT the
// first entry — so "it returned the default" cannot be confused with "it
// returned whatever came first".
function resolver({ default_sound = 'chime.wav' } = {}) {
    const N = Object.create(Notification.prototype);
    N.App = { config: { sounds_dir: './sounds', default_sound } };
    N.SOUNDS = new Map([
        ['alarm.wav', { sound_id: 'alarm.wav', file_path: 'alarm.wav', is_loopable: 0 }],
        ['chime.wav', { sound_id: 'chime.wav', file_path: 'chime.wav', is_loopable: 0 }],
    ]);
    return N;
}

test('naming no sound resolves to the configured default, not to an error', () => {
    // NULL in alert_action.sound_id means "the sound this house uses". That is
    // what lets one config key change every alert that never picked one —
    // eighteen rows spelling 'chime.wav' were what it replaced.
    assert.equal(resolver()._lookupSound(null).sound_id,      'chime.wav');
    assert.equal(resolver()._lookupSound(undefined).sound_id, 'chime.wav');
    assert.equal(resolver()._lookupSound('').sound_id,        'chime.wav');

    // It reads the setting, rather than knowing an answer of its own.
    assert.equal(resolver({ default_sound: 'alarm.wav' })._lookupSound(null).sound_id, 'alarm.wav');
});

test('a KIND is not a NAME — neither "file" nor a pre-2020 shorthand resolves', () => {
    // The two live bugs, pinned as one rule. 'file' came from a fallback that
    // read sound_type when sound_id was empty; 'chime' came from a client that
    // never learned migration 2020's spelling. Both looked like sound names and
    // neither was one.
    for (const kind of ['file', 'tts', 'chime', 'alarm']) {
        assert.throws(() => resolver()._lookupSound(kind), /Sound not found/,
            `"${kind}" resolved to a sound — a kind or a shorthand must never name one`);
    }
});

test('a sound that was NAMED and is missing throws — it does not become the default', () => {
    // The asymmetry is the point. Silence about an absent choice is helpful;
    // silence about a WRONG one would sound the chime where the user asked for
    // the klaxon, with nothing in the log saying so.
    assert.throws(() => resolver()._lookupSound('klaxon.wav'), /Sound not found in \.\/sounds: klaxon\.wav/);
});

test('a named sound resolves to itself', () => {
    assert.equal(resolver()._lookupSound('alarm.wav').sound_id, 'alarm.wav');
});

// ⚠⚠ THE ANNUNCIATOR-TARGET TESTS STOOD HERE AND ARE GONE WITH _annunciatorsFor.
// Two of the five properties moved to test/routineTarget.test.js with '@speaker':
// "no named speaker sounds where it always did" (the sentinel resolves through
// Local.annunciatorClusterCid) and "the speaker it names wins" (a literal
// target_cid is returned untouched).
//
// ★★ TWO DID NOT SURVIVE, AND THE USER CHOSE THAT DELIBERATELY (2026-08-15,
// "remove the fallback for now, I'm just trying to simplify"):
//
//   · "a named speaker that is GONE falls back — it never silences the alert"
//   · "an emptied group falls back rather than sounding nothing"
//
// An alert whose named speaker had vanished still sounded, on the default. A
// routine `command` action whose target has vanished is flagged is_dangling and
// SKIPPED. The new behaviour is VISIBLE where the old was silent — a broken row
// reads as broken instead of quietly coming out of another room — but between
// the config breaking and somebody noticing, that alarm does not sound. That
// trades this area's stated rule, "falling towards audible", for one behaviour
// across every action type.
//
// If it is ever wanted back it belongs in _executeCommand for annunciator
// targets, and those two sentences are the shape it has to satisfy.


// ── the notice shape reaches the column that stores it ──────────────────────
// ⚠ THIS IS A SILENT-NULL TEST, NOT A CRASH TEST, which is the only reason it
// earns its place. `_log` reads its entry by key and every read is `?? null`, so
// a field the caller stopped writing under that name does not throw and does not
// log — it binds NULL. node:sqlite does the same to a missing bind. The whole
// failure is a history column that quietly stops naming anything.
//
// That is exactly the shape migration 2038's rename could have taken: `notify`
// builds the notice, `_logOutcome` and `postAppNotification` copy fields out of
// it, `_log` names the columns. Three places, one word, and nothing between them
// checks that the word matches.
//
// The column list is read out of the INSERT rather than written down here, so
// the test pins the RELATIONSHIP (the value arrives under the name the schema
// uses) and not a column order it would only have to be updated for.
function logCapture() {
    const N = Object.create(Notification.prototype);
    const Captured_ = {};
    N.App = { Database: { run: async (sql, params) => {
        Captured_.sql    = sql;
        Captured_.params = params;
    } } };
    N.Captured_ = Captured_;
    // The value bound under a given column name.
    N.bound = (column) => {
        const columns = Captured_.sql
            .match(/\(([^)]*)\)\s*VALUES/i)[1]
            .split(',').map(s => s.trim());
        const i = columns.indexOf(column);
        assert.notEqual(i, -1, `notification_log INSERT names no "${column}" column`);
        return Captured_.params[i];
    };
    return N;
}

test('★ a notice reaches notification_log under the name the schema uses', async () => {
    const N = logCapture();
    await N._log({
        source_cid:   'Rout.019eaa17-85da-773b-9b08-1be3aa48abc5',
        channel_type: 'app_notification',
        event_type:   'routine',
        status:       'delivered',
    });

    // Not `alert_id`, and not NULL: the routine that PRODUCED the notice.
    assert.equal(N.bound('source_cid'), 'Rout.019eaa17-85da-773b-9b08-1be3aa48abc5');

    // Its twin still means the other thing — what the notice is ABOUT. The pair
    // is why the column is `source_cid` and not `routine_cid`.
    assert.equal(N.bound('target_cid'), null);
});

test('★★ notify() names the notice source with the cid it was handed', async () => {
    // The producing half of the same contract. notify() is the ONLY builder of
    // the notice shape, so if the field it writes and the field _log reads ever
    // drift apart, this test and the one above go red together — which is what
    // makes them worth having as a pair rather than one end of the chain.
    const N = Object.create(Notification.prototype);
    let Seen_;
    N._dispatch = async (_action, Notice_) => { Seen_ = Notice_; };

    await N.notify({
        source_cid: 'Rout.4c6690c8-44cb-43c0-9e45-43a7af179330',
        name:       'Water leak',
        action:     { channel: 'app_notification' },
    });

    assert.equal(Seen_.source_cid, 'Rout.4c6690c8-44cb-43c0-9e45-43a7af179330');
    assert.equal(Seen_.name, 'Water leak');
    // ⚠ Not 0. A literal NOMINAL here is the bug migration 2035 deletes — the
    // quietest rung, silently failing the delivery floor on every routine.
    assert.ok(Seen_.level >= 2, 'a routine notice must not be given a quiet level');
});

test('a channel is required — notify refuses rather than dispatching nowhere', async () => {
    const N = Object.create(Notification.prototype);
    N._dispatch = async () => assert.fail('dispatched with no channel');
    await assert.rejects(() => N.notify({ source_cid: 'Rout.x', name: 'n', action: {} }),
        /requires a channel/);
});


// ── suppression asks ONE question ───────────────────────────────────────────
// ⚠ THE LEVEL LADDER NO LONGER PARTICIPATES, and the heading used to say it
// did ("suppression reads ONE ladder"). These tests once guarded a column:
// an alert carried BOTH `priority` and `is_emergency`, one row on the live
// database had drifted, and only one of the two was ever consulted — so the
// other was free to lie. Migration 2030 left one column; the EMERGENCY bypass
// that read it is now gone too, so what is left to guard is not a ladder but a
// switch.

// ★ ONE QUESTION IS LEFT HERE, and it is the one the user is actually asked:
// the on/off toggle in cardNotificationPrefs. Three tests that stood here pinned
// behaviour no user could reach. A `min_level` floor and a quiet-hours window
// went with migration 2035: min_level had no control in the client at all and
// the server wrote SERIOUS to it on every save, so it was a constant enforced
// against the person it claimed to serve; quiet hours was checked for email
// only, which makes no sound, while the annunciator it appeared to promise
// silence from is a house output with no per-user binding.
//
// The third was "an EMERGENCY alert is delivered through a switch that would
// stop it", and it is the reason this list is worth keeping. It passed, against
// a branch that could not run: notify() is the only place a notice is built and
// it stamps SERIOUS, so `level >= EMERGENCY` was never true for anything. The
// test fed it a hand-built `{ level: 3 }` no producer could ever emit and proved
// the branch worked — which is precisely how the branch survived being dead.

// ⚠ channel_type MUST match the channel under test. A stub holding only an
// `email` row proves nothing about audio: the lookup misses, the function
// returns false for the wrong reason, and the assertion passes whether or not
// the rule it names still exists. Break-testing caught exactly that here.
function suppressor({ is_active = null, channel_type = 'email' } = {}) {
    const N = Object.create(Notification.prototype);
    N.PREFS = new Map([['u1', is_active == null ? [] : [
        { event_type: 'system', channel_type, is_active },
    ]]]);
    return N;
}

test('a channel the user switched OFF is the one thing that withholds email', () => {
    const N = suppressor({ is_active: 0 });
    assert.equal(N._isSuppressed('email', 'u1', { event_type: 'system' }), true);
    // ...and a switch left on delivers.
    assert.equal(suppressor({ is_active: 1 })
        ._isSuppressed('email', 'u1', { event_type: 'system' }), false);
});

test('a user with no pref row at all is opted IN, never dark', () => {
    // Losing a value must make the system noisier, not darker — the same rule
    // DEFAULT_RESPONSE follows.
    const N = suppressor();
    assert.equal(N._isSuppressed('email', 'u1', { event_type: 'system' }), false);
});

test('★ audio is never withheld from a user preference', () => {
    // The annunciator is a HOUSE output. It has no per-user binding, so a
    // per-user switch has nothing to say about it — which is exactly why quiet
    // hours could not do what its name promised and why it is gone. The row is
    // an `audio` row that is switched OFF, so the only thing standing between
    // it and suppression is the rule this test names.
    const N = suppressor({ is_active: 0, channel_type: 'audio' });
    assert.equal(N._isSuppressed('audio', 'u1', { event_type: 'system' }), false);
});


// ── who an email actually reaches ───────────────────────────────────────────
// ⚠⚠ THE BUG THESE PIN WAS NOT IN THE RESOLVER — it was in there being TWO
// answers to "where does this person get mail". `user_account.email` is set when
// an account is created; `notification_channel` held a second copy written only
// by a settings row nobody but the first user ever visited. The editor built its
// picker from the accounts and the resolver read the channels, so "Who gets the
// email → Everyone" offered four people and mailed ONE, and a person picked BY
// NAME was dropped with no log line at all. Migration 2043 dropped the table.
//
// These test the resolver against the USERS map alone, which is the whole
// property: if an address is ever read from anywhere else again, the everyone
// test goes red because that source is not stubbed here.
function audience({ users } = {}) {
    const N = Object.create(Notification.prototype);
    N.App = {
        // The ladder lives in Authz — targeting 'admin' reaches 'dev' too.
        Authz: { roleAtLeast: (held, wanted) =>
            held === wanted || (wanted === 'admin' && held === 'dev') },
        config: {},
    };
    N.USERS = new Map(users.map(u => [u.user_id, u]));
    return N;
}

// The live database's own shape at the time of the bug: four accounts, one
// channel row. Three of these must be reachable and the agent must not be.
const HOUSE = [
    { user_id: 'u-larry',   email: 'larry@example.com',   role: 'dev'   },
    { user_id: 'u-cynthia', email: 'cynthia@example.com', role: 'admin' },
    { user_id: 'u-guest',   email: 'guest@example.com',   role: 'user'  },
    { user_id: 'u-agent',   email: 'ai-agent@local',      role: 'ai'    },
];

test('★★ "Everyone" means every account with an address, not the one who set up a channel', () => {
    // THE regression test. Before 2043 this resolved through a channel map that
    // account creation never wrote to, so the answer was however many people had
    // once opened a settings card — one.
    const ids = audience({ users: HOUSE })._resolveAudience(['all']);
    assert.deepEqual(ids.sort(), ['u-cynthia', 'u-guest', 'u-larry']);
});

test('★ an agent account is never a recipient, by any route', () => {
    // 'ai-agent@local' is a routable-looking string on a service identity, and
    // mailing the thing that edits the house is not an audience. Before 2043 the
    // server excluded it only by accident (it had no channel row); the editor
    // has always excluded the role deliberately. Both ends now agree on purpose.
    const N = audience({ users: HOUSE });
    assert.equal(N.emailAddressOf('u-agent'), null);
    assert.ok(!N._resolveAudience(['all']).includes('u-agent'));
    assert.ok(!N._resolveAudience(['user:u-agent']).includes('u-agent'));
    assert.ok(!N._resolveAudience(['role:ai']).includes('u-agent'));
});

test('★ naming a person reaches THAT person — the picker and the resolver see one list', () => {
    // The silent half of the bug: Cynthia was offered by the editor and dropped
    // by the resolver, with the routine logging an ordinary success.
    assert.deepEqual(audience({ users: HOUSE })._resolveAudience(['user:u-cynthia']),
        ['u-cynthia']);
});

test('roles and names UNION — naming somebody a role already covers narrows nothing', () => {
    // "the admins, and also the guest" is one audience. This is what the old
    // target_users enum could not express, and why the audience is one list.
    const ids = audience({ users: HOUSE })._resolveAudience(['role:admin', 'user:u-guest']);
    // admin reaches dev up the ladder, so Larry is in by role, Cynthia by role,
    // the guest by name — and each appears once.
    assert.deepEqual(ids.sort(), ['u-cynthia', 'u-guest', 'u-larry']);
});

// ⚠⚠ THE TESTS ABOVE STUB `USERS` AND THAT IS THEIR BLIND SPOT — it is the one
// this test exists to close, because the fix for the audience bug shipped with
// nobody receiving anything at all. `_loadUsers` projects a NARROW column list
// (`user_id, role, settings`), written when the address still lived in another
// table, and moving the address onto the account did not widen it. So
// `emailAddressOf` read `undefined` off every row and answered "not a recipient"
// for the whole house — with no error anywhere, because a column that was not
// selected is not a column that failed.
//
// Same family as the notification_log test above: a value has to arrive under
// the name its reader uses, and the two ends are in different files. The stub
// projects the row THROUGH the captured SELECT, exactly as SQLite would, so a
// column the query omits cannot reach the map here either.
function loaded(Row_) {
    const N = Object.create(Notification.prototype);
    N.USERS = new Map();
    N.App = {
        Authz:  { roleAtLeast: (held, wanted) => held === wanted },
        config: {},
        Database: { all: async (sql) => {
            const columns = sql.match(/SELECT\s+(.+?)\s+FROM/is)[1]
                .split(',').map(s => s.trim());
            return [Object.fromEntries(columns.map(c => [c, Row_[c]]))];
        } },
    };
    return N;
}

test('★★ the USERS map is loaded with the address the resolver reads off it', async () => {
    // A whole user_account row. Whether the person is reachable must depend on
    // the row having an address — never on the query having remembered to ask
    // for one.
    const N = loaded({
        user_id:       'u-cynthia',
        role:          'admin',
        email:         'cynthia@example.com',
        settings:      '{}',
        display_name:  'Cynthia',
        password_hash: '$2b$12$secret',
    });
    await N._loadUsers();

    assert.equal(N.emailAddressOf('u-cynthia'), 'cynthia@example.com',
        '_loadUsers must SELECT every column emailAddressOf reads');
    assert.deepEqual(N._resolveAudience(['all']), ['u-cynthia']);
});

test('★ and still carries no secret — the map stays narrow, it just stopped being too narrow', async () => {
    // The rule the projection was protecting is real and survives: a long-lived
    // in-memory map holds no password hash. Widening it for `email` is not
    // licence to select the row.
    const N = loaded({ user_id: 'u1', role: 'user', email: 'u1@example.com',
                       settings: '{}', password_hash: '$2b$12$secret' });
    await N._loadUsers();
    assert.equal(N.USERS.get('u1').password_hash, undefined);
});

test('an account with no address is not a recipient, however it was named', () => {
    // One predicate for all three arms. A user row with a blank email is the
    // shape an invite that was never completed leaves behind.
    const N = audience({ users: [
        { user_id: 'u-blank', email: '',   role: 'admin' },
        { user_id: 'u-null',  email: null, role: 'admin' },
    ] });
    assert.deepEqual(N._resolveAudience(['all']),            []);
    assert.deepEqual(N._resolveAudience(['role:admin']),     []);
    assert.deepEqual(N._resolveAudience(['user:u-blank']),   []);
});
