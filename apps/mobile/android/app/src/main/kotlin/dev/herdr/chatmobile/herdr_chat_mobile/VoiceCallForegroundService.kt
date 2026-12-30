package dev.herdr.chatmobile.herdr_chat_mobile

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager

class VoiceCallForegroundService : Service() {
    companion object {
        const val CHANNEL_ID = "gild_voice_call_live"
        const val NOTIF_ID = 4189
        const val ACTION_START = "dev.herdr.chatmobile.VOICE_CALL_START"
        const val ACTION_UPDATE = "dev.herdr.chatmobile.VOICE_CALL_UPDATE"
        const val ACTION_STOP = "dev.herdr.chatmobile.VOICE_CALL_STOP"
        const val ACTION_HANGUP = "dev.herdr.chatmobile.VOICE_CALL_HANGUP"
        const val EXTRA_LABEL = "session_label"

        @Volatile
        var onHangupRequested: (() -> Unit)? = null

        fun start(context: Context, label: String = "") {
            val intent = Intent(context, VoiceCallForegroundService::class.java).apply {
                action = ACTION_START
                putExtra(EXTRA_LABEL, label)
            }
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(intent)
                } else {
                    context.startService(intent)
                }
            } catch (_: Exception) {}
        }

        fun updateLabel(context: Context, label: String) {
            val intent = Intent(context, VoiceCallForegroundService::class.java).apply {
                action = ACTION_UPDATE
                putExtra(EXTRA_LABEL, label)
            }
            try {
                context.startService(intent)
            } catch (_: Exception) {}
        }

        fun stop(context: Context) {
            try {
                context.stopService(Intent(context, VoiceCallForegroundService::class.java))
            } catch (_: Exception) {}
        }
    }

    private var wakeLock: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        if (nm.getNotificationChannel(CHANNEL_ID) != null) return
        val ch = NotificationChannel(
            CHANNEL_ID,
            "Gild 음성 통화",
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = "백그라운드에서도 Gild 실시간 음성 통화를 유지합니다."
            setShowBadge(false)
        }
        nm.createNotificationChannel(ch)
    }

    private fun acquireWakeLock() {
        if (wakeLock?.isHeld == true) return
        try {
            val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "gild:voice_call").apply {
                setReferenceCounted(false)
                acquire(4 * 60 * 60 * 1000L)
            }
        } catch (_: Exception) {}
    }

    private fun releaseWakeLock() {
        try {
            if (wakeLock?.isHeld == true) wakeLock?.release()
        } catch (_: Exception) {}
        wakeLock = null
    }

    private fun buildNotification(label: String): Notification {
        ensureChannel()
        val piFlags = PendingIntent.FLAG_UPDATE_CURRENT or
            (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0)
        val openIntent = packageManager.getLaunchIntentForPackage(packageName)
            ?: Intent(this, MainActivity::class.java)
        openIntent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        val contentPi = PendingIntent.getActivity(this, 101, openIntent, piFlags)

        val hangupIntent = Intent(this, VoiceCallForegroundService::class.java).apply {
            action = ACTION_HANGUP
        }
        val hangupPi = PendingIntent.getService(this, 102, hangupIntent, piFlags)

        val title = if (label.isNotBlank()) "Gild 음성 통화 중 · $label" else "Gild 음성 통화 중"
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }
        val hangupAction = Notification.Action.Builder(null, "통화 종료", hangupPi).build()
        return builder
            .setSmallIcon(applicationInfo.icon)
            .setContentTitle(title)
            .setContentText("백그라운드에서 실시간 음성 연결이 유지되고 있습니다")
            .setOngoing(true)
            .setContentIntent(contentPi)
            .addAction(hangupAction)
            .build()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                releaseWakeLock()
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_HANGUP -> {
                onHangupRequested?.invoke()
                releaseWakeLock()
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_UPDATE -> {
                val label = intent.getStringExtra(EXTRA_LABEL).orEmpty()
                val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                nm?.notify(NOTIF_ID, buildNotification(label))
                return START_STICKY
            }
            else -> {
                val label = intent?.getStringExtra(EXTRA_LABEL).orEmpty()
                acquireWakeLock()
                val notif = buildNotification(label)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
                } else {
                    startForeground(NOTIF_ID, notif)
                }
                return START_STICKY
            }
        }
    }

    override fun onDestroy() {
        releaseWakeLock()
        super.onDestroy()
    }
}
