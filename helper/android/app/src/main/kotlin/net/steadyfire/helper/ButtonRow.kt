// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

package net.steadyfire.helper

import android.annotation.SuppressLint
import android.content.Context
import android.widget.Button
import android.widget.LinearLayout

/** The buttons a row or the screen has. Made again only when they are different ones. */
@SuppressLint("ViewConstructor")
class ButtonRow(context: Context, private val onPress: (Screen.Press) -> Unit) : LinearLayout(context) {
    private var made = emptyList<String>()
    private var shown = emptyList<Screen.Press>()

    fun show(wanted: List<Screen.Press>) {
        shown = wanted
        val ids = wanted.map { it.id + "\n" + it.label }
        if (ids != made) {
            made = ids
            removeAllViews()
            wanted.forEachIndexed { i, press ->
                addView(Button(context).apply {
                    text = press.label
                    isAllCaps = false
                    setOnClickListener { shown.getOrNull(i)?.takeIf { it.enabled }?.let(onPress) }
                })
            }
        }
        wanted.forEachIndexed { i, press -> getChildAt(i).isEnabled = press.enabled }
    }
}
