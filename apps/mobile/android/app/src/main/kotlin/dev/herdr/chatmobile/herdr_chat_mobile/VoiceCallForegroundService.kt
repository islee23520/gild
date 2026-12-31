package dev.herdr.chatmobile.herdr_chat_mobile

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Person
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.view.KeyEvent
import java.util.concurrent.atomic.AtomicBoolean

class VoiceCallForegroundService : Service() {
    companion object {
        // v2 channel guarantees IMPORTANCE_DEFAULT (visible status bar & call chip) on existing installs.
        const val CHANNEL_ID = "gild_voice_call_ongoing_v2"
        const val NOTIF_ID = 4189
        const val ACTION_START = "dev.herdr.chatmobile.VOICE_CALL_START"
        const val ACTION_UPDATE = "dev.herdr.chatmobile.VOICE_CALL_UPDATE"
        const val ACTION_STOP = "dev.herdr.chatmobile.VOICE_CALL_STOP"
        const val ACTION_HANGUP = "dev.herdr.chatmobile.VOICE_CALL_HANGUP"
        const val EXTRA_LABEL = "session_label"

        @Volatile
        var onHangupRequested: ((String) -> Unit)? = null

        @Volatile
        private var runningInstance: VoiceCallForegroundService? = null

        private val hangupDispatched = AtomicBoolean(false)

        fun triggerExternalHangup(reason: String) {
            if (!hangupDispatched.compareAndSet(false, true)) return
            val svc = runningInstance
            try {
                onHangupRequested?.invoke(reason)
            } catch (_: Exception) {}
            if (svc != null) {
                svc.teardownSelf()
            }
        }

        fun start(context: Context, label: String = "") {
            hangupDispatched.set(false)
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
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                VoiceCallConnectionService.endCallFromApp()
            }
            try {
                context.stopService(Intent(context, VoiceCallForegroundService::class.java))
            } catch (_: Exception) {}
        }
    }

    private var wakeLock: PowerManager.WakeLock? = null
    private var mediaSession: MediaSession? = null
    private var callStartedAtMs: Long = 0L

    override fun onBind(intent: Intent?): IBinder? = null

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        if (nm.getNotificationChannel(CHANNEL_ID) != null) return
        val ch = NotificationChannel(
            CHANNEL_ID,
            "Gild 진행 중인 음성 통화",
            NotificationManager.IMPORTANCE_DEFAULT,
        ).apply {
            description = "백그라운드에서도 Gild 실시간 음성 통화 상태를 상태바와 잠금화면에 표시합니다."
            setSound(null, null)
            enableVibration(false)
            setShowBadge(true)
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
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

    private fun startMediaSession() {
        if (mediaSession != null) return
        try {
            val session = MediaSession(this, "GildVoiceCallSession")
            @Suppress("DEPRECATION")
            session.setFlags(
                MediaSession.FLAG_HANDLES_MEDIA_BUTTONS or MediaSession.FLAG_HANDLES_TRANSPORT_CONTROLS,
            )
            session.setCallback(object : MediaSession.Callback() {
                override fun onMediaButtonEvent(mediaButtonIntent: Intent): Boolean {
                    val ev: KeyEvent? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                        mediaButtonIntent.getParcelableExtra(Intent.EXTRA_KEY_EVENT, KeyEvent::class.java)
                    } else {
                        @Suppress("DEPRECATION")
                        mediaButtonIntent.getParcelableExtra(Intent.EXTRA_KEY_EVENT)
                    }
                    if (ev != null && ev.action == KeyEvent.ACTION_DOWN) {
                        when (ev.keyCode) {
                            KeyEvent.KEYCODE_ENDCALL,
                            KeyEvent.KEYCODE_HEADSETHOOK,
                            KeyEvent.KEYCODE_MEDIA_STOP,
                            KeyEvent.KEYCODE_MEDIA_PAUSE,
                            -> {
                                triggerExternalHangup("bluetooth_media_button")
                                return true
                            }
                        }
                    }
                    return super.onMediaButtonEvent(mediaButtonIntent)
                }

                override fun onStop() {
                    triggerExternalHangup("media_session_stop")
                }

                override fun onPause() {
                    triggerExternalHangup("media_session_pause")
                }
            })
            val state = PlaybackState.Builder()
                .setActions(
                    PlaybackState.ACTION_STOP or
                        PlaybackState.ACTION_PAUSE or
                        PlaybackState.ACTION_PLAY_PAUSE,
                )
                .setState(PlaybackState.STATE_PLAYING, PlaybackState.PLAYBACK_POSITION_UNKNOWN, 1.0f)
                .build()
            session.setPlaybackState(state)
            session.isActive = true
            mediaSession = session
        } catch (_: Exception) {}
    }

    private fun stopMediaSession() {
        try {
            mediaSession?.isActive = false
            mediaSession?.release()
        } catch (_: Exception) {}
        mediaSession = null
    }

    private fun buildNotification(label: String): Notification {
        ensureChannel()
        if (callStartedAtMs <= 0L) callStartedAtMs = System.currentTimeMillis()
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

        val cleanLabel = label.trim()
        val title = if (cleanLabel.isNotEmpty()) "Gild 통화 중 · $cleanLabel" else "Gild 음성 통화 중"

        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }

        builder
            .setSmallIcon(applicationInfo.icon)
            .setCategory(Notification.CATEGORY_CALL)
            .setOngoing(true)
            .setAutoCancel(false)
            .setWhen(callStartedAtMs)
            .setShowWhen(true)
            .setUsesChronometer(true)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setColor(0xFF16A34A.toInt())
            .setContentIntent(contentPi)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            builder.setColorized(true)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
            try {
                val caller = Person.Builder()
                    .setName(if (cleanLabel.isNotEmpty()) "Gild · $cleanLabel" else "Gild")
                    .setImportant(true)
                    .build()
                builder.setStyle(Notification.CallStyle.forOngoingCall(caller, hangupPi))
                return builder.build()
            } catch (_: Exception) {
                // Fall through to standard ongoing call notification if OEM rejects CallStyle.
            }
        }

        val hangupAction = Notification.Action.Builder(null, "통화 종료", hangupPi).build()
        return builder
            .setContentTitle(title)
            .setContentText("탭하여 통화 화면으로 돌아가기")
            .addAction(hangupAction)
            .build()
    }

    private fun teardownSelf() {
        runningInstance = null
        callStartedAtMs = 0L
        stopMediaSession()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            VoiceCallConnectionService.endCallFromApp()
        }
        releaseWakeLock()
        try {
            stopForeground(STOP_FOREGROUND_REMOVE)
        } catch (_: Exception) {}
        try {
            stopSelf()
        } catch (_: Exception) {}
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        runningInstance = this
        when (intent?.action) {
            ACTION_STOP -> {
                teardownSelf()
                return START_NOT_STICKY
            }
            ACTION_HANGUP -> {
                triggerExternalHangup("notification_hangup")
                return START_NOT_STICKY
            }
            ACTION_UPDATE -> {
                val label = intent.getStringExtra(EXTRA_LABEL).orEmpty()
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    VoiceCallConnectionService.updateLabel(label)
                }
                val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                nm?.notify(NOTIF_ID, buildNotification(label))
                return START_STICKY
            }
            else -> {
                val label = intent?.getStringExtra(EXTRA_LABEL).orEmpty()
                if (callStartedAtMs <= 0L) callStartedAtMs = System.currentTimeMillis()
                acquireWakeLock()
                startMediaSession()
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    VoiceCallConnectionService.placeCall(applicationContext, label)
                }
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
        runningInstance = null
        callStartedAtMs = 0L
        stopMediaSession()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            VoiceCallConnectionService.endCallFromApp()
        }
        releaseWakeLock()
        super.onDestroy()
    }
}
