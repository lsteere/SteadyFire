// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

package net.steadyfire.helper

import android.content.Context

/**
 * Whether the person accepted this app's disclaimer. Nothing is done before that.
 *
 * Its own acceptance, not the server's: the app can be installed and opened by
 * somebody who never signed in to a server.
 */
class Disclaimer(context: Context) {
    private val store = context.getSharedPreferences("disclaimer", Context.MODE_PRIVATE)

    val accepted: Boolean
        get() = store.getInt(KEY, 0) == VERSION

    fun accept() {
        store.edit().putInt(KEY, VERSION).apply()
    }

    private companion object {
        const val KEY = "accepted"

        // Goes up only when what it says changes materially: everyone is then asked again.
        // 2: the full text on the accept screen, in plainer words (it was a summary).
        const val VERSION = 2
    }
}
