// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// GLOBAL ATTRIBUTES — the attribute ids every cluster carries
// ============================================================================
// Matter numbers five attributes that every cluster has. Their ids are part of
// the app's shared vocabulary, not Matter's alone: another adapter that wants a
// cluster to say which features it has or which commands it accepts publishes
// the same id (YoLink synthesizes a FeatureMap on its switches). So the numbers
// are named once, here, and read by name everywhere, server and client alike.
//
// The catalog stores their dictionary rows once, under the sentinel cluster 0,
// and Dictionaries fans them out into every cluster at load.
// ============================================================================

export const GLOBAL_ATTRIBUTE = Object.freeze({
    GENERATED_COMMAND_LIST: 65528,  // command ids this cluster sends
    ACCEPTED_COMMAND_LIST:  65529,  // command ids this device accepts on it
    ATTRIBUTE_LIST:         65531,  // ids of every attribute the cluster has
    FEATURE_MAP:            65532,  // a bitmap of the features it supports
    CLUSTER_REVISION:       65533,  // the cluster's revision
});
