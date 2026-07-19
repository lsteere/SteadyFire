// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// FAVORITE SERVICE
// ============================================================================
// Manages per-user favorites (devices and routines).
//
// The type is derived from the cid prefix:
//   Device.*  → device
//   Rout.*    → routine
// ============================================================================

import { log } from '../../../shared/Utils.js';

export class FavoriteService {
    constructor(app) {
        this.app = app;
    }

    /**
     * Return all favorited cids for a user, ordered by sort ASC NULLS LAST,
     * then created_at ASC so unsorted entries maintain stable order.
     * @param {string} user_id
     * @returns {Promise<string[]>} array of cid strings
     */
    async getAll(user_id) {
        const rows = await this.app.Database.all(
            `SELECT cid FROM user_favorites WHERE user_id = ? ORDER BY sort ASC NULLS LAST, created_at ASC`,
            [user_id]
        );
        return rows.map(r => r.cid);
    }

    /**
     * Persist user-defined sort order for favorites.
     * @param {string} user_id
     * @param {{ cid: string, sort: number }[]} orders
     */
    async saveOrder(user_id, orders) {
        for (const { cid, sort } of orders) {
            await this.app.Database.run(
                `UPDATE user_favorites SET sort = ? WHERE user_id = ? AND cid = ?`,
                [sort, user_id, cid]
            );
        }
        log(this.app, 'INFO', 'FavoriteService', `Sort order saved for user ${user_id}`);
    }

    /**
     * Add a favorite. Silently succeeds if already favorited (UNIQUE constraint).
     * @param {string} user_id
     * @param {string} cid
     */
    async add(user_id, cid) {
        await this.app.Database.run(
            `INSERT INTO user_favorites (user_id, cid) VALUES (?, ?)
             ON CONFLICT (user_id, cid) DO NOTHING`,
            [user_id, cid]
        );
        log(this.app, 'INFO', 'FavoriteService', `Favorite added: ${user_id} → ${cid}`);
    }

    /**
     * Remove a favorite. Silently succeeds if it does not exist.
     * @param {string} user_id
     * @param {string} cid
     */
    async remove(user_id, cid) {
        await this.app.Database.run(
            `DELETE FROM user_favorites WHERE user_id = ? AND cid = ?`,
            [user_id, cid]
        );
        log(this.app, 'INFO', 'FavoriteService', `Favorite removed: ${user_id} → ${cid}`);
    }
}
