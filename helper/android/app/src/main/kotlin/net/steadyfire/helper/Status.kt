// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

package net.steadyfire.helper

/** What the screen and the notification say. */
data class Status(
    val kind: Kind,
    val title: String = "",
    val text: String = "",
    val busy: Boolean = false,
    /** The pairing is over, so far as this app is concerned. */
    val over: Boolean = false,
) {
    enum class Kind {
        CONNECTING,

        /** The server's own words, in `title` and `text`. */
        WORDS,

        EXPIRED,
        UNREACHABLE,
        LOST,

        /** `text` is the server's, when it sent any. */
        TOO_OLD,
        REFUSED,
        CANCELLED,
    }
}
