// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { requireParams } from './_shared.js';
import { COMMANDS } from '../../../../shared/Shared.js';

// ============================================================================
// ACCESS CREDENTIAL HANDLERS — the codes a service admits people with
// ============================================================================
// Nothing here knows what a lock is. A service either declares that it holds
// credentials or it does not, and the adapter answers from what the DEVICE
// declared — so a second protocol that grows codes needs no change on this
// side, and a lock whose FeatureMap over-promises is caught by the same test.
//
// A PIN never travels back out. The protocols we support return credential
// indices rather than credential data, so a listing can say a slot is occupied
// and can never say what would open it.

export function credentialHandlers(app) {
    return {

        [COMMANDS.CREDENTIAL_LIST]: async (params, _user) => {
            requireParams(params, ['cluster_cid']);

            // ★ NOT SUPPORTED IS AN ANSWER, NOT AN ERROR. The card asks this of
            // whatever service the page is showing, so "this is a lamp" is the
            // ordinary case and must not raise. Answering it here also keeps the
            // capability in ONE place — copying a supports_credentials flag into
            // the device projection would be a second copy of what the adapter
            // already knows, drifting the moment a device re-declares itself.
            if (!app.DeviceService.credentialsSupported(params.cluster_cid)) {
                return { supported: false, codes: [] };
            }

            // The slot walk costs one device round-trip PER SLOT (~1s each on a
            // Thread lock), so the card asks for the limits alone when it only
            // needs to know the surface exists, and for the codes when a person
            // actually opened it.
            const include_codes = params.include_codes !== false;

            return {
                supported: true,
                ...await app.DeviceService.listCredentials(params.cluster_cid, include_codes),
            };
        },

    };
}
