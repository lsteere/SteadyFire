// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

package net.steadyfire.helper

import android.content.Context

/**
 * The servers the person agreed to help. The one thing this app stores.
 *
 * Without it, any web page could open the helper on a server of its own, which
 * would then drive this phone's Bluetooth.
 */
class Approved(context: Context) {
    private val store = context.getSharedPreferences("approved", Context.MODE_PRIVATE)

    fun has(origin: String): Boolean = store.getStringSet(KEY, emptySet()).orEmpty().contains(origin)

    fun add(origin: String) {
        val all = store.getStringSet(KEY, emptySet()).orEmpty() + origin
        store.edit().putStringSet(KEY, all).apply()
    }

    private companion object {
        const val KEY = "servers"
    }
}
