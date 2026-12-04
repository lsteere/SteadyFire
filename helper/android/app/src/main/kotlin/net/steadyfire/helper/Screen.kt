// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

package net.steadyfire.helper

import org.json.JSONArray
import org.json.JSONObject

/**
 * A whole screen as the server sends it, words and all. This app draws it and
 * reports what was pressed and typed; what any of it is for, only the server knows.
 * Anything missing or not understood is drawn as nothing.
 */
class Screen(json: JSONObject) {
    val title: String = json.text("title")
    val rows: List<Row> = json.list("rows").map { Row(it) }.distinctBy { it.id }
    val note: String = json.optJSONObject("note")?.text("text").orEmpty()
    val busy: Boolean = json.optJSONObject("note")?.optBoolean("busy") ?: false
    val buttons: List<Press> = json.list("buttons").map { Press(it) }

    class Row(json: JSONObject) {
        val id: String = json.text("id")
        val title: String = json.text("title")
        val text: String = json.text("text")
        val field: Field? = json.optJSONObject("field")?.let { Field(it) }

        /** 0 to 1, or null for no status bar. */
        val progress: Double? = json.optDouble("progress").takeIf { it.isFinite() }?.coerceIn(0.0, 1.0)

        /** Under the field or the status bar. */
        val caption: String = json.text("caption")
        val buttons: List<Press> = json.list("buttons").map { Press(it) }
    }

    class Field(json: JSONObject) {
        /** What it starts with; what the person types is theirs from then on. */
        val value: String = json.text("value")
        val placeholder: String = json.text("placeholder")
        val numeric: Boolean = json.text("keyboard") == "number"
        val max: Int = json.optInt("max", FIELD_MAX).coerceIn(1, FIELD_MAX)
    }

    class Press(json: JSONObject) {
        val id: String = json.text("id")
        val label: String = json.text("label")
        val enabled: Boolean = json.optBoolean("enabled", true)

        /** Pressing it ends the visit, here as well as there. */
        val closes: Boolean = json.optBoolean("closes")
        val confirm: Confirm? = json.optJSONObject("confirm")?.let { Confirm(it) }
    }

    class Confirm(json: JSONObject) {
        val text: String = json.text("text")
        val yes: String = json.text("yes")
        val no: String = json.text("no")
    }

    private companion object {
        const val FIELD_MAX = 200
        const val TEXT_MAX = 1_000
        const val LIST_MAX = 100

        fun JSONObject.text(name: String): String =
            if (isNull(name)) "" else optString(name).take(TEXT_MAX)

        fun JSONObject.list(name: String): List<JSONObject> {
            val array = optJSONArray(name) ?: JSONArray()
            return (0 until minOf(array.length(), LIST_MAX)).mapNotNull { array.optJSONObject(it) }
        }
    }
}
