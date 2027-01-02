package dev.gild.app.data

import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.resume

sealed interface BiometricAuthResult {
    data object Authenticated : BiometricAuthResult
    data class Unavailable(val reason: String) : BiometricAuthResult
    data class Failed(val reason: String) : BiometricAuthResult
}

interface BiometricAuthenticator {
    fun canAuthenticate(): Boolean
    fun statusLabel(): String
    fun unavailabilityReason(): String?
    suspend fun authenticate(title: String, subtitle: String): BiometricAuthResult
}

object UnavailableBiometricAuthenticator : BiometricAuthenticator {
    private const val REASON = "생체인증을 사용할 수 없습니다."

    override fun canAuthenticate(): Boolean = false

    override fun statusLabel(): String = REASON

    override fun unavailabilityReason(): String = REASON

    override suspend fun authenticate(title: String, subtitle: String): BiometricAuthResult {
        return BiometricAuthResult.Unavailable(REASON)
    }
}

class AndroidBiometricAuthenticator(
    private val activity: FragmentActivity,
) : BiometricAuthenticator {

    override fun canAuthenticate(): Boolean {
        return queryAvailability() == BiometricManager.BIOMETRIC_SUCCESS
    }

    override fun statusLabel(): String {
        return when (queryAvailability()) {
            BiometricManager.BIOMETRIC_SUCCESS -> "사용 가능 (Strong / Weak 생체인증)"
            BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE -> "생체인증 하드웨어 없음"
            BiometricManager.BIOMETRIC_ERROR_HW_UNAVAILABLE -> "생체인증 일시 사용 불가"
            BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED -> "등록된 생체정보 없음"
            BiometricManager.BIOMETRIC_ERROR_SECURITY_UPDATE_REQUIRED -> "보안 업데이트 필요"
            BiometricManager.BIOMETRIC_ERROR_UNSUPPORTED -> "지원되지 않는 생체인증 구성"
            else -> "생체인증 상태 확인 불가"
        }
    }

    override fun unavailabilityReason(): String? {
        return if (canAuthenticate()) null else statusLabel()
    }

    override suspend fun authenticate(title: String, subtitle: String): BiometricAuthResult {
        return withContext(Dispatchers.Main.immediate) {
            unavailabilityReason()?.let { reason ->
                return@withContext BiometricAuthResult.Unavailable(reason)
            }
            if (activity.isFinishing || activity.isDestroyed) {
                return@withContext BiometricAuthResult.Unavailable("화면을 사용할 수 없어 생체인증을 실행할 수 없습니다.")
            }

            suspendCancellableCoroutine<BiometricAuthResult> { cont ->
                val resumed = AtomicBoolean(false)
                fun finish(result: BiometricAuthResult) {
                    if (resumed.compareAndSet(false, true) && cont.isActive) {
                        cont.resume(result)
                    }
                }

                val callback = object : BiometricPrompt.AuthenticationCallback() {
                    override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                        finish(BiometricAuthResult.Authenticated)
                    }

                    override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                        val message = errString.toString().ifBlank { "생체인증이 취소되거나 실패했습니다." }
                        finish(BiometricAuthResult.Failed(message))
                    }

                    override fun onAuthenticationFailed() {
                        // BiometricPrompt stays open for retry until success, cancel, or lockout.
                    }
                }

                val prompt = BiometricPrompt(
                    activity,
                    ContextCompat.getMainExecutor(activity),
                    callback,
                )
                val promptInfo = BiometricPrompt.PromptInfo.Builder()
                    .setTitle(title)
                    .setSubtitle(subtitle)
                    .setNegativeButtonText("취소")
                    .setAllowedAuthenticators(ALLOWED_AUTHENTICATORS)
                    .build()

                cont.invokeOnCancellation {
                    runCatching { prompt.cancelAuthentication() }
                }

                runCatching {
                    prompt.authenticate(promptInfo)
                }.onFailure { err ->
                    finish(BiometricAuthResult.Failed(err.message ?: "생체인증을 시작할 수 없습니다."))
                }
            }
        }
    }

    private fun queryAvailability(): Int {
        return BiometricManager.from(activity).canAuthenticate(ALLOWED_AUTHENTICATORS)
    }

    companion object {
        const val ALLOWED_AUTHENTICATORS: Int =
            BiometricManager.Authenticators.BIOMETRIC_STRONG or
                BiometricManager.Authenticators.BIOMETRIC_WEAK
    }
}
