// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// FAVORITE SERVICE
// ============================================================================
// Manages per-user favorites (services, groups, kits, routines and organizer entries).
//
// The type is derived from the cid prefix, e.g.:
//   Rout.*    → routine
//   Entry.*   → organizer entry (an entry's entry_id is its cid)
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
     * Move every user's favourite of one cid onto another, keeping its place
     * in their order — a service absorbed into a kit takes its star with it,
     * so nothing silently leaves anybody's Home. A user who already has the
     * target just loses the old one.
     *
     * @param {string} from_cid
     * @param {string} to_cid
     * @returns {Promise<number>} how many favourites moved or merged
     */
    async transfer(from_cid, to_cid) {
        const rows = await this.app.Database.all(
            `SELECT user_id FROM user_favorites WHERE cid = ?`, [from_cid]);
        await this.app.Database.transaction(async (tx) => {
            for (const { user_id } of rows) {
                const has = await tx.get(
                    `SELECT 1 FROM user_favorites WHERE user_id = ? AND cid = ?`, [user_id, to_cid]);
                if (has) {
                    await tx.run(`DELETE FROM user_favorites WHERE user_id = ? AND cid = ?`, [user_id, from_cid]);
                } else {
                    await tx.run(`UPDATE user_favorites SET cid = ? WHERE user_id = ? AND cid = ?`,
                                 [to_cid, user_id, from_cid]);
                }
            }
        });
        if (rows.length) {
            log(this.app, 'INFO', 'FavoriteService', `${rows.length} favourite(s) moved: ${from_cid} → ${to_cid}`);
        }
        return rows.length;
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
