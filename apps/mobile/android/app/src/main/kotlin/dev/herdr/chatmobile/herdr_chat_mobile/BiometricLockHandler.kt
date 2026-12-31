package dev.herdr.chatmobile.herdr_chat_mobile

import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import android.view.WindowManager
import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel

class BiometricLockHandler(
    private val activity: Activity,
    messenger: BinaryMessenger,
) : MethodChannel.MethodCallHandler {
    companion object {
        const val CHANNEL = "herdr_chat_mobile/biometric_lock"
        const val REQ_DEVICE_CREDENTIAL = 10049
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private val channel = MethodChannel(messenger, CHANNEL)
    private var pendingAuthResult: MethodChannel.Result? = null
    private var activeCancel: CancellationSignal? = null

    init {
        channel.setMethodCallHandler(this)
    }

    private fun checkAvailability(): Map<String, Any> {
        val km = activity.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
        val deviceSecure = km?.isDeviceSecure == true
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val bm = activity.getSystemService(BiometricManager::class.java)
            val bioOk = bm?.canAuthenticate(
                BiometricManager.Authenticators.BIOMETRIC_STRONG or
                    BiometricManager.Authenticators.BIOMETRIC_WEAK,
            ) == BiometricManager.BIOMETRIC_SUCCESS
            val credOk = bm?.canAuthenticate(
                BiometricManager.Authenticators.BIOMETRIC_STRONG or
                    BiometricManager.Authenticators.BIOMETRIC_WEAK or
                    BiometricManager.Authenticators.DEVICE_CREDENTIAL,
            ) == BiometricManager.BIOMETRIC_SUCCESS
            return mapOf(
                "available" to (bioOk || credOk || deviceSecure),
                "biometric" to bioOk,
                "type" to if (bioOk) "biometric" else if (credOk || deviceSecure) "deviceCredential" else "none",
            )
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val bm = activity.getSystemService(BiometricManager::class.java)
            @Suppress("DEPRECATION")
            val bioOk = bm?.canAuthenticate() == BiometricManager.BIOMETRIC_SUCCESS
            return mapOf(
                "available" to (bioOk || deviceSecure),
                "biometric" to bioOk,
                "type" to if (bioOk) "biometric" else if (deviceSecure) "deviceCredential" else "none",
            )
        }
        return mapOf(
            "available" to deviceSecure,
            "biometric" to false,
            "type" to if (deviceSecure) "deviceCredential" else "none",
        )
    }

    private fun finishAuth(ok: Boolean, error: String = "") {
        mainHandler.post {
            activeCancel = null
            val cb = pendingAuthResult
            pendingAuthResult = null
            cb?.success(mapOf("ok" to ok, "error" to error))
        }
    }

    private fun launchLegacyCredentialPrompt(reason: String) {
        val km = activity.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
        @Suppress("DEPRECATION")
        val intent = km?.createConfirmDeviceCredentialIntent("Gild 보안 잠금", reason)
        if (intent == null) {
            finishAuth(false, "기기에 생체 인증 또는 화면 잠금이 설정되어 있지 않습니다.")
            return
        }
        try {
            @Suppress("DEPRECATION")
            activity.startActivityForResult(intent, REQ_DEVICE_CREDENTIAL)
        } catch (err: Exception) {
            finishAuth(false, err.message ?: "기기 잠금 인증을 시작할 수 없습니다.")
        }
    }

    private fun authenticate(reason: String, result: MethodChannel.Result) {
        if (pendingAuthResult != null) {
            result.success(mapOf("ok" to false, "error" to "이미 생체 인증이 진행 중입니다."))
            return
        }
        pendingAuthResult = result
        mainHandler.post {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                try {
                    val builder = BiometricPrompt.Builder(activity)
                        .setTitle("Gild 생체 인증")
                        .setSubtitle(reason)
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                        builder.setAllowedAuthenticators(
                            BiometricManager.Authenticators.BIOMETRIC_STRONG or
                                BiometricManager.Authenticators.BIOMETRIC_WEAK or
                                BiometricManager.Authenticators.DEVICE_CREDENTIAL,
                        )
                    } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        @Suppress("DEPRECATION")
                        builder.setDeviceCredentialAllowed(true)
                    } else {
                        builder.setNegativeButton("취소", activity.mainExecutor) { _, _ ->
                            finishAuth(false, "생체 인증이 취소되었습니다.")
                        }
                    }
                    val prompt = builder.build()
                    val cancel = CancellationSignal()
                    activeCancel = cancel
                    prompt.authenticate(
                        cancel,
                        activity.mainExecutor,
                        object : BiometricPrompt.AuthenticationCallback() {
                            override fun onAuthenticationSucceeded(res: BiometricPrompt.AuthenticationResult?) {
                                finishAuth(true)
                            }

                            override fun onAuthenticationError(errorCode: Int, errString: CharSequence?) {
                                finishAuth(false, errString?.toString().orEmpty())
                            }
                        },
                    )
                    return@post
                } catch (_: Exception) {
                    // Fallback to device credential prompt if OEM BiometricPrompt fails.
                }
            }
            launchLegacyCredentialPrompt(reason)
        }
    }

    fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?): Boolean {
        if (requestCode != REQ_DEVICE_CREDENTIAL) return false
        finishAuth(resultCode == Activity.RESULT_OK, if (resultCode == Activity.RESULT_OK) "" else "인증이 취소되었습니다.")
        return true
    }

    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        when (call.method) {
            "isAvailable" -> result.success(checkAvailability())
            "authenticate" -> {
                val reason = call.argument<String>("reason")?.trim().orEmpty()
                    .ifEmpty { "대화 내용과 세션 정보를 보려면 본인 인증이 필요합니다." }
                authenticate(reason, result)
            }
            "setSecureScreen" -> {
                val enabled = call.argument<Boolean>("enabled") ?: false
                mainHandler.post {
                    try {
                        if (enabled) {
                            activity.window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
                        } else {
                            activity.window?.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
                        }
                    } catch (_: Exception) {}
                    result.success(true)
                }
            }
            else -> result.notImplemented()
        }
    }

    fun dispose() {
        try { activeCancel?.cancel() } catch (_: Exception) {}
        activeCancel = null
        pendingAuthResult?.success(mapOf("ok" to false, "error" to "cancelled"))
        pendingAuthResult = null
        channel.setMethodCallHandler(null)
    }
}
