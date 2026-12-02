// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

package net.steadyfire.helper

import android.content.Context

/** A status in words: the server's own, or the few built in for before it is reached. */
class Words(context: Context, status: Status) {
    val title: String
    val text: String

    init {
        val (builtInTitle, builtInText) = when (status.kind) {
            Status.Kind.CONNECTING -> R.string.connecting_title to 0
            Status.Kind.WORDS -> 0 to 0
            Status.Kind.EXPIRED -> R.string.expired_title to R.string.expired_text
            Status.Kind.UNREACHABLE -> R.string.unreachable_title to R.string.unreachable_text
            Status.Kind.LOST -> R.string.lost_title to R.string.lost_text
            Status.Kind.TOO_OLD -> R.string.too_old_title to R.string.too_old_text
            Status.Kind.REFUSED -> R.string.refused_title to R.string.refused_text
            Status.Kind.CANCELLED -> R.string.cancelled_title to R.string.cancelled_text
        }
        title = status.title.ifEmpty { if (builtInTitle == 0) "" else context.getString(builtInTitle) }
        text = status.text.ifEmpty { if (builtInText == 0) "" else context.getString(builtInText) }
    }
}
