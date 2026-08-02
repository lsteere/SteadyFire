// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// cid.test.js
// ============================================================================
// See RoutineParam.test.js for the convention.
//
// shared/cid.js is the bottom of the stack — every other module here parses,
// compares or mints cids through it, and none of them re-check its answers.
// Three rules it states in prose, each with a bug already spent on it:
//
//   • the ":<attribute_id>" seam, which once existed as eleven disagreeing
//     copies and silently flagged every group watch source as dangling;
//   • the two cid namespaces, told apart in exactly one function;
//   • node_id and fabric_id are OPAQUE STRINGS — parsing them as numbers bakes
//     a Matter-ism into a protocol-agnostic contract, and overflows a double.
// ============================================================================

import test   from 'node:test';
import assert from 'node:assert/strict';

import {
    ENTITY, RETIRED_ENTITY_PREFIXES, isProtocolCid,
    splitAttrSuffix, baseCid, attrSuffixOf, withAttrSuffix, isAttrSuffixOf,
    buildId, parseId, nodeCidOf,
} from '../shared/cid.js';

// A real Matter fabric id — deliberately larger than Number.MAX_SAFE_INTEGER.
const FABRIC    = '12870094331232977000';
const FAB_CID   = `Matter.${FABRIC}`;
const NODE_CID  = `${FAB_CID}.12345`;
const EP_CID    = `${NODE_CID}.1`;
const CLUS_CID  = `${EP_CID}.6`;
const ATTR_CID  = `${CLUS_CID}.0`;

const GROUP_CID = `${ENTITY.GROUP}.019f8c2e-0000-7000-8000-000000000001`;

// ============================================================================
// THE ":<attribute_id>" SEAM
// ============================================================================

test('a cid with NO suffix comes back byte-identical', () => {
    // The original copies disagreed here: slice(0, -1) on an unsuffixed cid
    // quietly chops its last character, and the truncated string then matches
    // nothing. Both halves of the split have to survive an absent colon.
    const { cid, attribute_id } = splitAttrSuffix(GROUP_CID);
    assert.equal(cid, GROUP_CID);
    assert.equal(attribute_id, null);
    assert.equal(baseCid(GROUP_CID),     GROUP_CID);
    assert.equal(attrSuffixOf(GROUP_CID), null);
});

test('an existence probe strips the suffix FIRST, or the group reads as deleted', () => {
    // This is the bug the seam was centralized to kill: cluster_group stores the
    // bare group cid, so probing "Group.<uuid>:6" asks for a key that authority
    // never stores — and every group-based watch source was flagged dangling
    // while the group sat there with all its members. A dangling flag retires a
    // watch, so getting this wrong turns a working watch off silently.
    const stored = withAttrSuffix(GROUP_CID, 6);
    assert.notEqual(stored, GROUP_CID);              // the suffixed form differs
    assert.equal(baseCid(stored), GROUP_CID);        // …and resolves back to it
});

test('the suffix round-trips, and the attribute_id comes back as TEXT', () => {
    // withAttrSuffix is the documented inverse of splitAttrSuffix. The id goes in
    // as a number and must come back as a string: it is compared as text against
    // values read from the wire and the DB, and 6 === '6' is false.
    const { cid, attribute_id } = splitAttrSuffix(withAttrSuffix(GROUP_CID, 6));
    assert.equal(cid, GROUP_CID);
    assert.equal(attribute_id, '6');
    assert.equal(typeof attribute_id, 'string');
});

test('a trailing colon yields NULL, not an empty attribute', () => {
    // '' and null are both falsy but compare differently, and this value is
    // handed straight to equality checks against a stored attribute_id.
    assert.equal(attrSuffixOf(`${GROUP_CID}:`), null);
    assert.equal(baseCid(`${GROUP_CID}:`), GROUP_CID);
});

test('isAttrSuffixOf accepts the suffixed AND the bare form of the same group', () => {
    // Watch sources written before the suffix existed are still bare; both
    // spellings name the same group and must match it.
    assert.equal(isAttrSuffixOf(withAttrSuffix(GROUP_CID, 6), GROUP_CID), true);
    assert.equal(isAttrSuffixOf(GROUP_CID,                    GROUP_CID), true);
    assert.equal(isAttrSuffixOf(`${ENTITY.GROUP}.other:6`,    GROUP_CID), false);
});

test('the splitter tolerates rubbish rather than throwing', () => {
    // It runs inside render paths and orphan audits, where a null cid is a data
    // problem to report, not an exception to crash on.
    for (const junk of [null, undefined, 42, {}]) {
        assert.deepEqual(splitAttrSuffix(junk), { cid: '', attribute_id: null });
    }
});

// ============================================================================
// THE TWO NAMESPACES
// ============================================================================

test('protocol cids and entity cids are told apart by their FIRST segment', () => {
    assert.equal(isProtocolCid(ATTR_CID),  true);
    assert.equal(isProtocolCid(FAB_CID),   true);
    assert.equal(isProtocolCid(GROUP_CID), false);
    for (const prefix of Object.values(ENTITY)) {
        assert.equal(isProtocolCid(`${prefix}.019f8c2e`), false, `${prefix} read as protocol`);
    }
});

test('a RETIRED prefix is still an ENTITY cid — just not a mintable one', () => {
    // Stated at the declaration and easy to lose. If a retired prefix read as
    // protocol-rooted, nodeCidOf would parse a uuid's dashes as fabric/node
    // segments and hand back a node cid for a record that has no node at all.
    for (const dead of RETIRED_ENTITY_PREFIXES) {
        assert.equal(isProtocolCid(`${dead}.019f8c2e`), false, `${dead} read as protocol`);
        assert.equal(nodeCidOf(`${dead}.019f8c2e`),     null,  `${dead} resolved a node`);
    }
});

test('a string with no dot is not a cid of either kind', () => {
    assert.equal(isProtocolCid('Matter'), false);
    assert.equal(isProtocolCid(''),       false);
    for (const junk of [null, undefined, 42, {}]) assert.equal(isProtocolCid(junk), false);
});

// ============================================================================
// PARSING
// ============================================================================

test('node_id and fabric_id stay OPAQUE STRINGS', () => {
    // A protocol-agnostic contract cannot assume numeric ids: YoLink device ids
    // are hex. And this fabric id exceeds Number.MAX_SAFE_INTEGER, so parsing it
    // as a number silently returns a DIFFERENT id that still looks plausible.
    const matter = parseId(NODE_CID);
    assert.equal(matter.fabric_id, FABRIC);
    assert.equal(matter.node_id,   '12345');
    assert.equal(typeof matter.node_id,   'string');
    assert.equal(typeof matter.fabric_id, 'string');
    assert.equal(matter.fabric_id, FABRIC, 'fabric_id lost precision');

    const yolink = parseId('YoLink.home.d88b4c0100a1b2c3');
    assert.equal(yolink.node_id, 'd88b4c0100a1b2c3');
});

test('endpoint, cluster and attribute ids ARE numbers — they are dictionary keys', () => {
    // They are compared against spec IDs loaded from the dictionaries, which are
    // numeric; a string here fails every one of those lookups.
    const p = parseId(ATTR_CID);
    assert.equal(p.endpoint_id,  1);
    assert.equal(p.cluster_id,   6);
    assert.equal(p.attribute_id, 0);
    assert.equal(typeof p.endpoint_id, 'number');
});

test('depth decides which ancestor cids exist', () => {
    assert.equal(parseId(FAB_CID).depth,  2);
    assert.equal(parseId(ATTR_CID).depth, 6);

    // A fabric cid has nothing above it to orphan.
    assert.equal(parseId(FAB_CID).parent_id,     null);
    assert.equal(parseId(FAB_CID).node_cid,      undefined);
    assert.equal(parseId(FAB_CID).endpoint_cid,  undefined);

    const p = parseId(ATTR_CID);
    assert.equal(p.fabric_cid,     FAB_CID);
    assert.equal(p.node_cid,       NODE_CID);
    assert.equal(p.endpoint_cid,   EP_CID);
    assert.equal(p.cluster_cid,    CLUS_CID);
    assert.equal(p.attribute_cid,  ATTR_CID);
    assert.equal(p.parent_id,      CLUS_CID);
    assert.equal(p.grandparent_id, EP_CID);
});

test('buildId and parseId are inverses at every depth', () => {
    const parts = ['Matter', FABRIC, '12345', '1', '6', '0'];
    for (let n = 2; n <= parts.length; n++) {
        const cid = buildId(...parts.slice(0, n));
        assert.equal(cid, parts.slice(0, n).join('.'));
        assert.equal(parseId(cid).depth, n);
    }
});

test('nodeCidOf answers only for cids that HAVE a node', () => {
    // Both sides answer "is what this record points at reachable?" by resolving
    // to a node and reading its status. A group or routine has no node, and must
    // say so rather than returning a fragment of its own uuid.
    //
    // What actually produces null for an entity cid today is DEPTH, not the
    // namespace check: an entity cid is "Prefix.uuidv7" and a uuid is
    // hyphen-separated, so it never reaches the 3 dotted segments a node needs.
    // The isProtocolCid guard inside nodeCidOf is therefore belt-and-braces —
    // unreachable by any cid the system can currently mint, and deliberately
    // kept for the day that stops being true. No assertion can pin it until
    // then; this one pins the behaviour callers actually depend on.
    assert.equal(nodeCidOf(ATTR_CID),  NODE_CID);
    assert.equal(nodeCidOf(EP_CID),    NODE_CID);
    assert.equal(nodeCidOf(NODE_CID),  NODE_CID);
    assert.equal(nodeCidOf(FAB_CID),   null);      // depth 2 — no node segment
    assert.equal(nodeCidOf(GROUP_CID), null);
    assert.equal(nodeCidOf(null),      null);
    assert.equal(nodeCidOf(''),        null);
});
