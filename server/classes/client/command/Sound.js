// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

import { requireParams } from './_shared.js';
import { COMMANDS } from '../../../../shared/Shared.js';

// ============================================================================
// SOUND HANDLERS — the server's own sounds (the Sounds page)
// ============================================================================
// Listing and sampling ride with the speakers (notification.sound.list,
// notification.sound.sample). These three change the library, and only its
// house half: a shipped sound is refused by App.Sound itself.

export function soundHandlers(app) {
    return {
        // The browser sends a mono 16-bit .wav it made itself (soundPrep.js),
        // as base64 — one message, well under the socket's 8 MB at 30 seconds.
        [COMMANDS.SOUND_ADD]: async (params) => {
            requireParams(params, ['name', 'heading', 'wav_base64']);
            const sound = await app.Sound.add(params);
            return { sound };
        },

        [COMMANDS.SOUND_UPDATE]: async (params) => {
            requireParams(params, ['sound_cid']);
            const sound = await app.Sound.update(params.sound_cid, { name: params.name, heading: params.heading });
            return { sound };
        },

        // force:false is the probe useDeleteConfirm sends first: it refuses
        // exactly as the delete would, naming what plays the sound.
        [COMMANDS.SOUND_DELETE]: async (params) => {
            requireParams(params, ['sound_cid']);
            return await app.Sound.remove(params.sound_cid, { force: params.force ?? true });
        },
    };
}
