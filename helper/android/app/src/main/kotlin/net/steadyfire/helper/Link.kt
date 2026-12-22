// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

package net.steadyfire.helper

import android.net.Uri
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.net.URI
import java.net.URISyntaxException

/**
 * What opened the helper: which server, and the pass that stands for the pairing.
 *
 * `steadyfire-helper://pair?server=<origin>&name=<server name>&pass=<pass>`
 *
 * Any page or app can write one, so everything in it is checked, and the server
 * is used only once the person has agreed to it (Approved).
 */
class Link private constructor(val origin: String, val name: String, val pass: String) {

    /** Can the address prove which server answers at it? Only https can. */
    val proves: Boolean
        get() = origin.startsWith("https://")

    /** The server's socket, on the address the link names. */
    val socket: String
        get() = origin.replaceFirst("http", "ws") + "/"

    companion object {
        private const val NAME_MAX = 60
        private val PASS = Regex("[A-Za-z0-9_-]{16,64}")

        // Nothing that is not seen: among these are the characters that turn the
        // direction of text, which could reorder the question the name is shown in.
        private val UNSEEN = setOf(
            CharCategory.CONTROL, CharCategory.FORMAT,
            CharCategory.LINE_SEPARATOR, CharCategory.PARAGRAPH_SEPARATOR,
        )

        fun parse(text: String?): Link? {
            val uri = text?.let { Uri.parse(it) } ?: return null
            if (!uri.isHierarchical || uri.scheme != "steadyfire-helper" || uri.host != "pair") return null
            val origin = originOf(uri.getQueryParameter("server")) ?: return null
            val pass = uri.getQueryParameter("pass")?.takeIf { PASS.matches(it) } ?: return null
            val name = uri.getQueryParameter("name").orEmpty()
                .filterNot { it.category in UNSEEN }.trim().take(NAME_MAX)
            return Link(origin, name, pass)
        }

        /** A bare http or https origin, or nothing: no path, user name or query to hide in. */
        private fun originOf(text: String?): String? {
            val uri = try {
                URI(text ?: return null)
            } catch (_: URISyntaxException) {
                return null
            }
            val scheme = uri.scheme?.lowercase()
            if (scheme != "http" && scheme != "https") return null
            val host = uri.host?.lowercase() ?: return null
            if (uri.rawUserInfo != null || uri.rawQuery != null || uri.rawFragment != null) return null
            if (!uri.rawPath.isNullOrEmpty() && uri.rawPath != "/") return null
            val origin = scheme + "://" + host + if (uri.port >= 0) ":${uri.port}" else ""
            // What the connection will be made with must take it too (a port above
            // 65535, say), or it throws where nothing can answer for it.
            return origin.takeIf { it.toHttpUrlOrNull() != null }
        }
    }
}
