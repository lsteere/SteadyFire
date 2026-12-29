// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

package net.steadyfire.helper

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.drawable.GradientDrawable
import android.text.Editable
import android.text.InputFilter
import android.text.InputType
import android.text.TextWatcher
import android.view.View
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView

/**
 * One row of the server's screen. Changed in place, so a field keeps its focus and
 * what has been typed while the rest of the row changes around it.
 */
@SuppressLint("ViewConstructor")
class RowView(
    context: Context,
    private val onPress: (Screen.Press) -> Unit,
    private val onType: (String) -> Unit,
) : LinearLayout(context) {
    private val density = resources.displayMetrics.density
    private val titleView = TextView(context).apply { textSize = TITLE_SP }
    private val textView = TextView(context)
    private val buttons = ButtonRow(context, onPress)
    private val field = EditText(context).apply {
        isSaveEnabled = false
        importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO
    }
    private val bar = ProgressBar(context, null, android.R.attr.progressBarStyleHorizontal).apply { max = BAR_MAX }
    private val captionView = TextView(context).apply { accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }

    /** Set here rather than typed. */
    private var filling = false

    init {
        orientation = VERTICAL
        val gap = (GAP_DP * density).toInt()
        setPadding(gap, gap, gap, gap)
        background = GradientDrawable().apply {
            cornerRadius = CORNER_DP * density
            setStroke((STROKE_DP * density).toInt().coerceAtLeast(1), titleView.currentTextColor and FAINT)
        }
        val words = LinearLayout(context).apply {
            orientation = VERTICAL
            addView(titleView)
            addView(textView)
        }
        // Side by side, or one under the other where the text is large.
        val narrow = resources.configuration.fontScale > LARGE_TEXT
        addView(LinearLayout(context).apply {
            orientation = if (narrow) VERTICAL else HORIZONTAL
            addView(words, if (narrow) LayoutParams(MATCH, WRAP) else LayoutParams(0, WRAP, 1f))
            addView(buttons, LayoutParams(WRAP, WRAP))
        })
        for (view in listOf(field, bar, captionView)) addView(view, LayoutParams(MATCH, WRAP))
        field.visibility = View.GONE
        bar.visibility = View.GONE
        field.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
            override fun afterTextChanged(s: Editable?) {
                if (!filling) onType(s?.toString().orEmpty())
            }
        })
    }

    fun show(row: Screen.Row) {
        titleView.say(row.title)
        textView.say(row.text)
        captionView.say(row.caption)
        buttons.show(row.buttons)
        showField(row.field)
        bar.visibility = if (row.progress == null) View.GONE else View.VISIBLE
        row.progress?.let { bar.setProgress((it * BAR_MAX).toInt(), true) }
    }

    private fun showField(wanted: Screen.Field?) {
        val was = field.visibility == View.VISIBLE
        if (wanted == null) {
            if (was) {
                keyboard { it.hideSoftInputFromWindow(field.windowToken, 0) }
                field.visibility = View.GONE
            }
            return
        }
        field.hint = wanted.placeholder
        if (was) return
        // From here, not only around the text: setting the type or the filters
        // reports the field as changed too, still empty, and the server took that
        // for a person clearing the code it had just filled in.
        filling = true
        field.inputType = if (wanted.numeric) InputType.TYPE_CLASS_PHONE
        else InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
        field.imeOptions = EditorInfo.IME_ACTION_DONE or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
        field.filters = arrayOf(InputFilter.LengthFilter(wanted.max))
        field.setText(wanted.value)
        filling = false
        field.setSelection(field.text.length)
        field.visibility = View.VISIBLE
        // One already filled in is ready to be used; the keyboard would hide the rest.
        if (wanted.value.isEmpty() && field.requestFocus()) {
            field.post { keyboard { it.showSoftInput(field, InputMethodManager.SHOW_IMPLICIT) } }
        }
    }

    private fun keyboard(use: (InputMethodManager) -> Unit) {
        context.getSystemService(InputMethodManager::class.java)?.let(use)
    }

    private companion object {
        const val MATCH = LinearLayout.LayoutParams.MATCH_PARENT
        const val WRAP = LinearLayout.LayoutParams.WRAP_CONTENT
        const val TITLE_SP = 18f
        const val GAP_DP = 12
        const val CORNER_DP = 8f
        const val STROKE_DP = 1f
        const val LARGE_TEXT = 1.3f
        const val BAR_MAX = 1000
        const val FAINT = 0x55FFFFFF
    }
}

/** The text, or nothing at all where there is none. Set only when it changes, or it is read out again. */
fun TextView.say(words: String) {
    if (text.toString() != words) text = words
    visibility = if (words.isEmpty()) View.GONE else View.VISIBLE
}
