// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

package net.steadyfire.helper

import android.content.Context

/**
 * The servers the person agreed to help from now on.
 *
 * Without it, any web page could open the helper on a server of its own, which
 * would then drive this phone's Bluetooth.
 *
 * Only an https address is remembered. A plain one is whoever answers there on the
 * Wi-Fi the phone is on now, so agreeing to it is for one visit (MainActivity);
 * one an older version remembered is no longer looked at.
 */
class Approved(context: Context) {
    private val store = context.getSharedPreferences("approved", Context.MODE_PRIVATE)

    fun has(link: Link): Boolean =
        link.proves && store.getStringSet(KEY, emptySet()).orEmpty().contains(link.origin)

    fun add(link: Link) {
        if (!link.proves) return
        val all = store.getStringSet(KEY, emptySet()).orEmpty() + link.origin
        store.edit().putStringSet(KEY, all).apply()
    }

    private companion object {
        const val KEY = "servers"
    }
}
