// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

package net.steadyfire.helper

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager

/**
 * Holds one visit, so it goes on while the person looks at another app or locks
 * the phone. Ends with the visit.
 */
class PairingService : Service() {
    private val main = Handler(Looper.getMainLooper())
    private var client: RelayClient? = null
    private var awake: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_CANCEL -> client?.cancel() ?: stopSelf()
            else -> {
                val link = Link.parse(intent?.getStringExtra(EXTRA_LINK))
                // Android wants the notification whatever happens next.
                foreground(Status(Status.Kind.CONNECTING))
                if (link == null) finish() else begin(link)
            }
        }
        return START_NOT_STICKY
    }

    private fun begin(link: Link) {
        val before = client
        val worker = Worker()
        var next: RelayClient? = null
        val started = RelayClient(link, BuildConfig.VERSION_NAME, BleCentral(this, worker), worker) { status ->
            // An older pairing's last words arrive after its replacement began.
            main.post { if (client === next) onStatus(status) }
        }
        next = started
        client = started
        // Only one at a time, and the newest is the one the person just asked for.
        before?.cancel()
        Pairing.tell = started::tell
        stayAwake()
        started.start()
    }

    private fun onStatus(status: Status) {
        Pairing.show(status)
        // A visit can add several devices, each with a time of its own.
        if (status.screen?.rows?.any { it.progress != null } == true) stayAwake()
        if (status.over) {
            finish()
        } else {
            getSystemService(NotificationManager::class.java).notify(NOTIFICATION, notification(status))
        }
    }

    private fun finish() {
        client = null
        Pairing.tell = null
        letSleep()
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        client?.cancel()
        client = null
        letSleep()
        super.onDestroy()
    }

    private fun stayAwake() {
        val lock = awake ?: getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "SteadyFireHelper:pairing")
            .apply { setReferenceCounted(false) }
        awake = lock
        lock.acquire(LONGEST_MS)
    }

    private fun letSleep() {
        awake?.takeIf { it.isHeld }?.release()
        awake = null
    }

    private fun foreground(status: Status) {
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, getString(R.string.channel), NotificationManager.IMPORTANCE_LOW),
        )
        val notification = notification(status)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
        } else {
            startForeground(NOTIFICATION, notification)
        }
    }

    private fun notification(status: Status): Notification {
        val words = Words(this, status)
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE,
        )
        val cancel = PendingIntent.getService(
            this, 0, Intent(this, PairingService::class.java).setAction(ACTION_CANCEL), PendingIntent.FLAG_IMMUTABLE,
        )
        return Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_notify)
            .setContentTitle(words.title)
            .setContentText(words.text)
            .setContentIntent(open)
            .setOngoing(true)
            .addAction(Notification.Action.Builder(null, getString(R.string.cancel), cancel).build())
            .build()
    }

    companion object {
        private const val ACTION_CANCEL = "cancel"
        private const val EXTRA_LINK = "link"
        private const val CHANNEL = "pairing"
        private const val NOTIFICATION = 1

        // The server's own limit on a pairing is 15 minutes.
        private const val LONGEST_MS = 16 * 60 * 1000L

        fun start(context: Context, link: String) {
            context.startForegroundService(
                Intent(context, PairingService::class.java).putExtra(EXTRA_LINK, link),
            )
        }

        fun cancel(context: Context) {
            context.startService(Intent(context, PairingService::class.java).setAction(ACTION_CANCEL))
        }
    }
}
