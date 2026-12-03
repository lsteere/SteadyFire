// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

package net.steadyfire.helper

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothManager
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.location.LocationManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView

/**
 * The one screen. Asks for the disclaimer once, checks what a pairing needs — a
 * server the person agreed to, the permissions, Bluetooth on — and then shows what
 * the server says.
 */
class MainActivity : Activity() {
    private lateinit var titleView: TextView
    private lateinit var textView: TextView
    private lateinit var spinner: ProgressBar
    private lateinit var scroll: ScrollView
    private lateinit var firstButton: Button
    private lateinit var secondButton: Button
    private lateinit var thirdButton: Button

    private val main = Handler(Looper.getMainLooper())
    private val watcher: (Status) -> Unit = { show(it) }
    private val leave = Runnable { finishAndRemoveTask() }

    /** A link still being checked; null once its pairing has started. */
    private var pending: String? = null

    /** The permission dialog is asked for once per link; after that, by the person. */
    private var asked = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(build())
        if (savedInstanceState != null) {
            pending = savedInstanceState.getString(STATE_PENDING)
            asked = savedInstanceState.getBoolean(STATE_ASKED)
        } else if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0) {
            take(intent)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        take(intent)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString(STATE_PENDING, pending)
        outState.putBoolean(STATE_ASKED, asked)
    }

    private fun take(intent: Intent) {
        if (intent.action != Intent.ACTION_VIEW) {
            // Opened by its own icon: the last pairing's ending is old news.
            if (Pairing.status?.over == true) Pairing.forget()
            return
        }
        pending = intent.dataString
        asked = false
    }

    override fun onStart() {
        super.onStart()
        Pairing.watch(watcher)
    }

    override fun onStop() {
        Pairing.unwatch(watcher)
        main.removeCallbacks(leave)
        super.onStop()
    }

    // Reached on the first showing, and on coming back from a permission dialog
    // or the phone's settings, which is when to look again.
    override fun onResume() {
        super.onResume()
        proceed()
    }

    // ---- What a pairing needs, one at a time --------------------------------

    private fun proceed() {
        if (!Disclaimer(this).accepted) {
            askDisclaimer()
            return
        }
        val raw = pending
        if (raw == null) {
            val status = Pairing.status
            if (status != null) show(status) else idle()
            return
        }
        val link = Link.parse(raw)
        if (link == null) {
            pending = null
            say(R.string.link_broken_title, getString(R.string.link_broken_text))
            buttons(close())
            return
        }
        val approved = Approved(this)
        if (!approved.has(link.origin)) {
            say(
                R.string.approve_title,
                if (link.name.isEmpty()) getString(R.string.approve_text_unnamed, link.origin)
                else getString(R.string.approve_text, link.name, link.origin),
            )
            buttons(
                R.string.agree to {
                    approved.add(link.origin)
                    proceed()
                },
                R.string.refuse to {
                    pending = null
                    finishAndRemoveTask()
                },
            )
            return
        }
        if (!permitted()) {
            askPermission()
            return
        }
        val adapter = getSystemService(BluetoothManager::class.java)?.adapter
        if (adapter == null) {
            pending = null
            say(R.string.no_bluetooth_title, getString(R.string.no_bluetooth_text))
            buttons(close())
            return
        }
        if (!adapter.isEnabled) {
            say(R.string.bluetooth_off_title, getString(R.string.bluetooth_off_text))
            buttons(R.string.turn_on to { turnOn() }, close())
            return
        }
        if (!locationReady()) {
            say(R.string.location_off_title, getString(R.string.location_off_text))
            buttons(
                R.string.open_settings to { open(Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS)) },
                close(),
            )
            return
        }
        pending = null
        Pairing.forget()
        show(Status(Status.Kind.CONNECTING, busy = true))
        PairingService.start(this, raw)
    }

    private fun askDisclaimer() {
        say(R.string.disclaimer_title, getString(R.string.disclaimer_text))
        buttons(
            R.string.disclaimer_full to { fullDisclaimer() },
            R.string.accept to {
                Disclaimer(this).accept()
                proceed()
            },
            R.string.decline to {
                pending = null
                finishAndRemoveTask()
            },
        )
        scroll.scrollTo(0, 0)
    }

    private fun fullDisclaimer() {
        // Too long to be read out by itself.
        say(getString(R.string.disclaimer_title), disclaimerText(), View.ACCESSIBILITY_LIVE_REGION_NONE)
        buttons(R.string.back to { askDisclaimer() })
        scroll.scrollTo(0, 0)
    }

    private fun disclaimerText(): String =
        resources.openRawResource(R.raw.disclaimer).bufferedReader().use { it.readText() }

    private val permissions: Array<String>
        get() = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            arrayOf(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT)
        } else {
            arrayOf(Manifest.permission.ACCESS_FINE_LOCATION)
        }

    private fun permitted(): Boolean =
        permissions.all { checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }

    private fun askPermission() {
        val why = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) R.string.permission_text
        else R.string.permission_text_location
        say(R.string.permission_title, getString(why))
        buttons(
            R.string.try_again to { requestPermissions(permissions, REQUEST_PERMISSION) },
            R.string.open_settings to {
                open(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))
            },
        )
        if (!asked) {
            asked = true
            requestPermissions(permissions, REQUEST_PERMISSION)
        }
    }

    // Android 8 to 11 find nothing with Location switched off, and say nothing.
    private fun locationReady(): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) return true
        val manager = getSystemService(LocationManager::class.java) ?: return true
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            manager.isLocationEnabled
        } else {
            manager.isProviderEnabled(LocationManager.GPS_PROVIDER) ||
                manager.isProviderEnabled(LocationManager.NETWORK_PROVIDER)
        }
    }

    // Reached only once the permission it needs is granted.
    @SuppressLint("MissingPermission")
    private fun turnOn() = open(Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE))

    private fun open(intent: Intent) {
        try {
            startActivity(intent)
        } catch (_: ActivityNotFoundException) {
            // Nothing on this phone answers it: the words on the screen still say what to do.
        }
    }

    // ---- The screen ---------------------------------------------------------

    private fun show(status: Status) {
        if (pending != null) return
        val words = Words(this, status)
        say(words.title, words.text)
        spinner.visibility = if (status.busy) View.VISIBLE else View.GONE
        keepOn(!status.over)
        main.removeCallbacks(leave)
        if (status.over) {
            buttons(close())
            // The server had its say: back to the browser by itself.
            if (status.kind == Status.Kind.WORDS) main.postDelayed(leave, LEAVE_MS)
        } else {
            buttons(R.string.cancel to { PairingService.cancel(this) })
        }
    }

    private fun idle() {
        say(R.string.idle_title, getString(R.string.idle_text))
        buttons(close(), R.string.licenses to { licenses() })
    }

    /** Whose this app is, on what terms, and what others' work is in it (assets/). */
    private fun licenses() {
        val texts = listOf(disclaimerText()) +
            NOTICES.map { name -> assets.open(name).bufferedReader().use { it.readText() } }
        // Too long to be read out by itself.
        say(getString(R.string.licenses), texts.joinToString("\n\n\n"), View.ACCESSIBILITY_LIVE_REGION_NONE)
        buttons(R.string.back to { idle() })
        scroll.scrollTo(0, 0)
    }

    private fun close(): Pair<Int, () -> Unit> = R.string.close to {
        pending = null
        finishAndRemoveTask()
    }

    private fun say(heading: Int, body: String) = say(getString(heading), body)

    private fun say(heading: String, body: String, read: Int = View.ACCESSIBILITY_LIVE_REGION_POLITE) {
        textView.accessibilityLiveRegion = read
        titleView.text = heading
        textView.text = body
        spinner.visibility = View.GONE
        keepOn(false)
    }

    private fun buttons(vararg actions: Pair<Int, () -> Unit>) {
        listOf(firstButton, secondButton, thirdButton).forEachIndexed { i, button ->
            val action = actions.getOrNull(i)
            button.visibility = if (action == null) View.GONE else View.VISIBLE
            if (action != null) {
                button.setText(action.first)
                button.setOnClickListener { action.second() }
            }
        }
    }

    private fun keepOn(on: Boolean) {
        if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }

    private fun build(): View {
        val gap = (resources.displayMetrics.density * GAP_DP).toInt()
        titleView = TextView(this).apply {
            textSize = TITLE_SP
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }
        textView = TextView(this).apply {
            textSize = TEXT_SP
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }
        spinner = ProgressBar(this)
        firstButton = Button(this)
        secondButton = Button(this)
        thirdButton = Button(this)
        val version = TextView(this).apply {
            text = getString(R.string.version, BuildConfig.VERSION_NAME) + "\n" + getString(R.string.legal)
            gravity = Gravity.CENTER_HORIZONTAL
        }

        fun below() = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT,
        ).apply { topMargin = gap }

        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(gap, gap, gap, gap)
            for (view in listOf(titleView, textView, spinner, firstButton, secondButton, thirdButton, version)) {
                addView(view, below())
            }
        }
        scroll = ScrollView(this).apply {
            // Clear of the status and navigation bars, which the window is drawn under.
            fitsSystemWindows = true
            addView(column)
        }
        return scroll
    }

    private companion object {
        const val STATE_PENDING = "pending"
        const val STATE_ASKED = "asked"
        const val REQUEST_PERMISSION = 1
        const val LEAVE_MS = 4_000L
        const val GAP_DP = 20
        const val TITLE_SP = 26f
        const val TEXT_SP = 18f
        val NOTICES = listOf("notices.txt", "AGPL-3.0.txt", "Apache-2.0.txt")
    }
}
