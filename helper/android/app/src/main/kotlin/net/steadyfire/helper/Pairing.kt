// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

package net.steadyfire.helper

import org.json.JSONObject

/** The visit this phone is helping with, for whoever is showing it. One at a time. Main thread only. */
object Pairing {
    /** Tells the server what the person did on its screen: (event, data). */
    var tell: ((String, JSONObject) -> Unit)? = null

    private val watchers = LinkedHashSet<(Status) -> Unit>()

    /** Null until there is one; the last one's ending stays until the next. */
    var status: Status? = null
        private set

    fun show(next: Status) {
        status = next
        watchers.toList().forEach { it(next) }
    }

    fun forget() {
        status = null
    }

    fun watch(watcher: (Status) -> Unit) {
        watchers += watcher
    }

    fun unwatch(watcher: (Status) -> Unit) {
        watchers -= watcher
    }
}
