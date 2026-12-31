package dev.herdr.chatmobile.herdr_chat_mobile

import android.Manifest
import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.Log
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.io.ByteArrayOutputStream

class MainActivity : FlutterActivity() {
    companion object {
        private const val TAG = "HerdrMainActivity"
        private const val LAUNCHER_CHANNEL = "herdr_chat_mobile/launcher"
        private const val ICON_CHANNEL = "herdr_chat_mobile/app_icon"
        private const val NOTIF_CHANNEL = "herdr_chat_mobile/notifications"
        private const val VOICE_TRIGGER_CHANNEL = "herdr_chat_mobile/voice_trigger"
        private const val ACTION_START_VOICE_CALL = "dev.herdr.chatmobile.ACTION_START_VOICE_CALL"
        private const val ALERT_CHANNEL_ID = "gonow_agent_alerts"
        private const val REQ_NOTIF_PERM = 4178
        private const val REQ_PICK_AVATAR = 4179
        private const val PREFS_NAME = "herdr_app_icon_prefs"
        private const val KEY_PENDING_PRESET = "pending_preset"
        private const val DEFAULT_PRESET = "default"
        private val PRESET_ALIASES = linkedMapOf(
            "default" to ".MainActivityDefault",
            "agy" to ".MainActivityAgy",
            "codex" to ".MainActivityCodex",
            "claude" to ".MainActivityClaude",
            "omo" to ".MainActivityOmo",
        )
    }

    private var pendingPreset: String? = null
    private var deferIconSwitchForExternalUrl: Boolean = false
    private var pendingAvatarResult: MethodChannel.Result? = null
    private var voiceCallHandler: VoiceCallHandler? = null
    private var secureStoreHandler: SecureStoreHandler? = null
    private var biometricLockHandler: BiometricLockHandler? = null
    private var appUpdaterHandler: AppUpdaterHandler? = null
    private var voiceTriggerChannel: MethodChannel? = null
    private var pendingVoiceTrigger: Map<String, Any>? = null

    private fun extractVoiceTrigger(intent: Intent?): Map<String, Any>? {
        if (intent == null) return null
        val act = intent.action.orEmpty()
        val data = intent.data
        if (act == ACTION_START_VOICE_CALL) {
            val sess = intent.getStringExtra("session")?.trim().orEmpty()
            return buildMap {
                put("action", "start_voice_call")
                put("source", "assistant")
                if (sess.isNotEmpty()) put("session", sess)
            }
        }
        if (data != null && data.scheme.equals("gild", ignoreCase = true)) {
            val host = data.host.orEmpty().lowercase()
            if (host == "call" || host == "voice-call" || host == "voice") {
                val sess = data.getQueryParameter("session")?.trim().orEmpty()
                return buildMap {
                    put("action", "start_voice_call")
                    put("source", "bixby_or_link")
                    if (sess.isNotEmpty()) put("session", sess)
                }
            }
        }
        return null
    }

    private fun dispatchVoiceTrigger(payload: Map<String, Any>) {
        val ch = voiceTriggerChannel
        if (ch != null) {
            ch.invokeMethod("onVoiceCallTrigger", payload)
        } else {
            pendingVoiceTrigger = payload
        }
    }

    private fun iconPrefs() = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    private fun componentForAlias(aliasSuffix: String): ComponentName {
        val ns = MainActivity::class.java.`package`?.name ?: "dev.herdr.chatmobile.herdr_chat_mobile"
        return ComponentName(packageName, "$ns$aliasSuffix")
    }

    private fun isAliasEffectivelyEnabled(preset: String, state: Int): Boolean =
        state == PackageManager.COMPONENT_ENABLED_STATE_ENABLED ||
            (preset == DEFAULT_PRESET && state == PackageManager.COMPONENT_ENABLED_STATE_DEFAULT)

    private fun detectActivePreset(): String {
        val pm = packageManager
        for ((preset, alias) in PRESET_ALIASES) {
            if (pm.getComponentEnabledSetting(componentForAlias(alias)) == PackageManager.COMPONENT_ENABLED_STATE_ENABLED) {
                return preset
            }
        }
        return DEFAULT_PRESET
    }

    private fun isSoleActivePreset(targetPreset: String): Boolean {
        val pm = packageManager
        for ((preset, alias) in PRESET_ALIASES) {
            val enabled = isAliasEffectivelyEnabled(preset, pm.getComponentEnabledSetting(componentForAlias(alias)))
            if (preset == targetPreset && !enabled) return false
            if (preset != targetPreset && enabled) return false
        }
        return true
    }

    private fun clearPendingPreset() {
        pendingPreset = null
        iconPrefs().edit().remove(KEY_PENDING_PRESET).apply()
    }

    private fun queuePresetSwitch(rawPreset: String?): Map<String, Any> {
        val preset = rawPreset?.trim()?.lowercase().orEmpty()
        if (!PRESET_ALIASES.containsKey(preset)) {
            return mapOf(
                "ok" to false,
                "supported" to true,
                "applied" to false,
                "deferred" to false,
                "preset" to DEFAULT_PRESET,
                "error" to "invalid_preset",
            )
        }
        if (isSoleActivePreset(preset)) {
            clearPendingPreset()
            return mapOf(
                "ok" to true,
                "supported" to true,
                "applied" to true,
                "deferred" to false,
                "preset" to preset,
            )
        }
        pendingPreset = preset
        iconPrefs().edit().putString(KEY_PENDING_PRESET, preset).apply()
        return mapOf(
            "ok" to true,
            "supported" to true,
            "applied" to false,
            "deferred" to true,
            "preset" to preset,
        )
    }

    private fun applyPendingAppIconIfNeeded() {
        val targetPreset = pendingPreset ?: iconPrefs().getString(KEY_PENDING_PRESET, null)
        if (targetPreset.isNullOrBlank()) return
        val targetAlias = PRESET_ALIASES[targetPreset]
        if (targetAlias == null || isSoleActivePreset(targetPreset)) {
            clearPendingPreset()
            return
        }
        try {
            val pm = packageManager
            pm.setComponentEnabledSetting(
                componentForAlias(targetAlias),
                PackageManager.COMPONENT_ENABLED_STATE_ENABLED,
                PackageManager.DONT_KILL_APP,
            )
            for ((preset, alias) in PRESET_ALIASES) {
                if (preset == targetPreset) continue
                val comp = componentForAlias(alias)
                if (isAliasEffectivelyEnabled(preset, pm.getComponentEnabledSetting(comp))) {
                    pm.setComponentEnabledSetting(
                        comp,
                        PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
                        PackageManager.DONT_KILL_APP,
                    )
                }
            }
            clearPendingPreset()
        } catch (err: IllegalArgumentException) {
            Log.w(TAG, "Invalid launcher alias component for preset=$targetPreset", err)
            clearPendingPreset()
        } catch (err: Exception) {
            Log.w(TAG, "Failed to switch launcher icon preset=$targetPreset", err)
        }
    }

    private fun applyDeviceOrientationPolicy(config: Configuration = resources.configuration) {
        val sw = config.smallestScreenWidthDp
        val desired = if (sw > 0 && sw < 600) {
            ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
        } else {
            ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        }
        if (requestedOrientation != desired) {
            try {
                requestedOrientation = desired
            } catch (err: Exception) {
                Log.w(TAG, "Unable to set requestedOrientation=$desired", err)
            }
        }
    }

    private fun publishVoiceCallShortcut() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N_MR1) return
        try {
            val sm = getSystemService(ShortcutManager::class.java) ?: return
            val callIntent = Intent(Intent.ACTION_VIEW, Uri.parse("gild://call"), this, MainActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            }
            val shortcut = ShortcutInfo.Builder(this, "gild_voice_call_live")
                .setShortLabel(getString(R.string.shortcut_voice_call_short))
                .setLongLabel(getString(R.string.shortcut_voice_call_long))
                .setIcon(Icon.createWithResource(this, applicationInfo.icon))
                .setIntent(callIntent)
                .build()
            sm.dynamicShortcuts = listOf(shortcut)
        } catch (_: Exception) {}
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        applyDeviceOrientationPolicy()
        publishVoiceCallShortcut()
        extractVoiceTrigger(intent)?.let { pendingVoiceTrigger = it }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        extractVoiceTrigger(intent)?.let { dispatchVoiceTrigger(it) }
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        applyDeviceOrientationPolicy(newConfig)
    }

    override fun onResume() {
        super.onResume()
        deferIconSwitchForExternalUrl = false
        applyDeviceOrientationPolicy()
    }

    override fun onStop() {
        super.onStop()
        if (deferIconSwitchForExternalUrl) {
            deferIconSwitchForExternalUrl = false
            return
        }
        if (!isChangingConfigurations) {
            applyPendingAppIconIfNeeded()
        }
    }

    private fun ensureAlertChannel(nm: NotificationManager) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        if (nm.getNotificationChannel(ALERT_CHANNEL_ID) != null) return
        val ch = NotificationChannel(ALERT_CHANNEL_ID, "에이전트 알림", NotificationManager.IMPORTANCE_HIGH)
        ch.enableVibration(true)
        nm.createNotificationChannel(ch)
    }

    private fun hasNotifPermission(): Boolean =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    private fun showAgentAlert(id: Int, title: String, body: String): Boolean {
        if (!hasNotifPermission()) return false
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return false
        ensureAlertChannel(nm)
        val launch = packageManager.getLaunchIntentForPackage(packageName) ?: Intent(this, MainActivity::class.java)
        launch.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0
        val pi = PendingIntent.getActivity(this, id, launch, flags)
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) Notification.Builder(this, ALERT_CHANNEL_ID) else Notification.Builder(this)
        val notif = builder.setSmallIcon(applicationInfo.icon).setContentTitle(title).setContentText(body).setAutoCancel(true).setContentIntent(pi).build()
        nm.notify(id, notif)
        return true
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (biometricLockHandler?.onActivityResult(requestCode, resultCode, data) == true) return
        if (requestCode == REQ_PICK_AVATAR) {
            val cb = pendingAvatarResult
            pendingAvatarResult = null
            if (resultCode != Activity.RESULT_OK || data?.data == null) {
                cb?.success(null)
                return
            }
            try {
                val raw = contentResolver.openInputStream(data.data!!)?.use { it.readBytes() }
                val bmp = if (raw != null) BitmapFactory.decodeByteArray(raw, 0, raw.size) else null
                if (bmp == null) {
                    cb?.success(null)
                    return
                }
                val maxDim = 512
                val scaled = if (bmp.width > maxDim || bmp.height > maxDim) {
                    val ratio = maxDim.toFloat() / maxOf(bmp.width, bmp.height).toFloat()
                    Bitmap.createScaledBitmap(bmp, (bmp.width * ratio).toInt().coerceAtLeast(1), (bmp.height * ratio).toInt().coerceAtLeast(1), true)
                } else bmp
                val baos = ByteArrayOutputStream()
                scaled.compress(Bitmap.CompressFormat.PNG, 92, baos)
                cb?.success(mapOf("bytes" to baos.toByteArray(), "mime" to "image/png"))
            } catch (_: Exception) {
                cb?.success(null)
            }
            return
        }
        super.onActivityResult(requestCode, resultCode, data)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        if (voiceCallHandler?.onRequestPermissionsResult(requestCode, grantResults) == true) return
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
    }

    override fun onDestroy() {
        voiceCallHandler?.dispose()
        voiceCallHandler = null
        biometricLockHandler?.dispose()
        biometricLockHandler = null
        appUpdaterHandler?.dispose()
        appUpdaterHandler = null
        secureStoreHandler = null
        super.onDestroy()
    }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        pendingPreset = iconPrefs().getString(KEY_PENDING_PRESET, null)
        val messenger = flutterEngine.dartExecutor.binaryMessenger
        voiceCallHandler?.dispose()
        voiceCallHandler = VoiceCallHandler(this, messenger)
        biometricLockHandler?.dispose()
        biometricLockHandler = BiometricLockHandler(this, messenger)
        appUpdaterHandler?.dispose()
        appUpdaterHandler = AppUpdaterHandler(this, messenger) { deferIconSwitchForExternalUrl = true }
        secureStoreHandler = SecureStoreHandler(applicationContext, messenger)
        voiceTriggerChannel = MethodChannel(messenger, VOICE_TRIGGER_CHANNEL).apply {
            setMethodCallHandler { call, result ->
                if (call.method == "consumePendingTrigger") {
                    val payload = pendingVoiceTrigger
                    pendingVoiceTrigger = null
                    result.success(payload)
                } else {
                    result.notImplemented()
                }
            }
        }
        Log.i(TAG, "SecureStoreHandler registered")

        MethodChannel(messenger, LAUNCHER_CHANNEL)
            .setMethodCallHandler { call, result ->
                if (call.method == "openUrl") {
                    val url = call.argument<String>("url")
                    if (url.isNullOrBlank()) {
                        result.success(false)
                    } else {
                        try {
                            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
                            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                            deferIconSwitchForExternalUrl = true
                            startActivity(intent)
                            result.success(true)
                        } catch (_: Exception) {
                            deferIconSwitchForExternalUrl = false
                            result.success(false)
                        }
                    }
                } else {
                    result.notImplemented()
                }
            }

        MethodChannel(messenger, ICON_CHANNEL)
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    "isSupported" -> result.success(true)
                    "getCurrentIcon" -> result.success(pendingPreset ?: detectActivePreset())
                    "setIcon" -> result.success(queuePresetSwitch(call.argument<String>("preset")))
                    "pickAvatarImage" -> {
                        pendingAvatarResult?.success(null)
                        pendingAvatarResult = result
                        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                            addCategory(Intent.CATEGORY_OPENABLE)
                            type = "image/*"
                        }
                        deferIconSwitchForExternalUrl = true
                        @Suppress("DEPRECATION")
                        startActivityForResult(intent, REQ_PICK_AVATAR)
                    }
                    else -> result.notImplemented()
                }
            }

        MethodChannel(messenger, NOTIF_CHANNEL)
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    "requestPermission" -> {
                        if (hasNotifPermission()) {
                            result.success(true)
                        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQ_NOTIF_PERM)
                            result.success(false)
                        } else {
                            result.success(true)
                        }
                    }
                    "notify" -> result.success(
                        showAgentAlert(
                            call.argument<Int>("id") ?: 1,
                            call.argument<String>("title") ?: "Gild",
                            call.argument<String>("body") ?: "",
                        )
                    )
                    else -> result.notImplemented()
                }
            }
    }
}
