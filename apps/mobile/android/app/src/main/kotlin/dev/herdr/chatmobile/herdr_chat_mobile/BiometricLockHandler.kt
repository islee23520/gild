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
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.Base64
import android.view.WindowManager
import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.util.Locale
import java.util.UUID

class BiometricLockHandler(
    private val activity: Activity,
    messenger: BinaryMessenger,
) : MethodChannel.MethodCallHandler {
    companion object {
        const val CHANNEL = "herdr_chat_mobile/biometric_lock"
        const val REQ_DEVICE_CREDENTIAL = 10049
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        private const val APPROVAL_PLATFORM = "android_keystore"
        private val CRED_ID_REGEX = Regex("^[A-Za-z0-9._-]{1,128}$")
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private val channel = MethodChannel(messenger, CHANNEL)
    private var pendingAuthResult: MethodChannel.Result? = null
    private var activeCancel: CancellationSignal? = null
    private var pendingSignResult: MethodChannel.Result? = null
    private var activeSignCancel: CancellationSignal? = null
    private var pendingEnrollResult: MethodChannel.Result? = null
    private var activeEnrollCancel: CancellationSignal? = null

    init {
        channel.setMethodCallHandler(this)
    }

    private fun isValidCredentialId(raw: String): Boolean =
        raw.isNotEmpty() && raw != "." && raw != ".." && CRED_ID_REGEX.matches(raw)

    private fun encodeSpkiPem(derBytes: ByteArray): String {
        val b64 = Base64.encodeToString(derBytes, Base64.NO_WRAP)
        val wrapped = b64.chunked(64).joinToString("\n")
        return "-----BEGIN PUBLIC KEY-----\n$wrapped\n-----END PUBLIC KEY-----\n"
    }

    private fun encodeCertPem(derBytes: ByteArray): String {
        val b64 = Base64.encodeToString(derBytes, Base64.NO_WRAP)
        val wrapped = b64.chunked(64).joinToString("\n")
        return "-----BEGIN CERTIFICATE-----\n$wrapped\n-----END CERTIFICATE-----\n"
    }

    private fun jsonEscapeString(value: String): String {
        val sb = StringBuilder(value.length + 2)
        sb.append('"')
        for (ch in value) {
            when (ch) {
                '"' -> sb.append("\\\"")
                '\\' -> sb.append("\\\\")
                '\b' -> sb.append("\\b")
                '\u000C' -> sb.append("\\f")
                '\n' -> sb.append("\\n")
                '\r' -> sb.append("\\r")
                '\t' -> sb.append("\\t")
                else -> {
                    if (ch.code < 0x20) {
                        sb.append(String.format(Locale.US, "\\u%04x", ch.code))
                    } else {
                        sb.append(ch)
                    }
                }
            }
        }
        sb.append('"')
        return sb.toString()
    }

    private fun buildCanonicalEnrollPayload(
        challenge: String,
        credentialId: String,
        platform: String,
        principalId: String,
    ): String =
        "{" +
            "\"challenge\":${jsonEscapeString(challenge)}," +
            "\"credentialId\":${jsonEscapeString(credentialId)}," +
            "\"platform\":${jsonEscapeString(platform)}," +
            "\"principalId\":${jsonEscapeString(principalId)}," +
            "\"schema\":\"gild-enroll-v1\"" +
            "}"

    private fun deleteKeySilently(alias: String) {
        try {
            val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
            if (ks.containsAlias(alias)) {
                ks.deleteEntry(alias)
            }
        } catch (_: Exception) {}
    }

    private fun finishApprovalEnroll(
        ok: Boolean,
        credentialId: String,
        publicKeySpkiPem: String = "",
        enrollmentSignature: String = "",
        attestation: Map<String, Any>? = null,
        error: String = "",
    ) {
        mainHandler.post {
            activeEnrollCancel = null
            val cb = pendingEnrollResult
            pendingEnrollResult = null
            if (ok && publicKeySpkiPem.isNotEmpty() && enrollmentSignature.isNotEmpty()) {
                val resp = mutableMapOf<String, Any>(
                    "ok" to true,
                    "credentialId" to credentialId,
                    "platform" to APPROVAL_PLATFORM,
                    "biometryAttested" to true,
                    "publicKeySpkiPem" to publicKeySpkiPem,
                    "enrollmentSignature" to enrollmentSignature,
                )
                if (attestation != null) {
                    resp["attestation"] = attestation
                }
                cb?.success(resp)
            } else {
                cb?.success(
                    mapOf(
                        "ok" to false,
                        "credentialId" to credentialId,
                        "platform" to APPROVAL_PLATFORM,
                        "error" to error.ifEmpty { "하드웨어 등록 챌린지 서명에 실패했습니다." },
                    ),
                )
            }
        }
    }

    private fun finishApprovalSign(
        ok: Boolean,
        credentialId: String,
        signatureB64: String = "",
        error: String = "",
    ) {
        mainHandler.post {
            activeSignCancel = null
            val cb = pendingSignResult
            pendingSignResult = null
            if (ok && signatureB64.isNotEmpty()) {
                cb?.success(
                    mapOf(
                        "ok" to true,
                        "credentialId" to credentialId,
                        "platform" to APPROVAL_PLATFORM,
                        "signatureB64" to signatureB64,
                    ),
                )
            } else {
                cb?.success(
                    mapOf(
                        "ok" to false,
                        "credentialId" to credentialId,
                        "platform" to APPROVAL_PLATFORM,
                        "error" to error.ifEmpty { "하드웨어 생체 서명에 실패했습니다." },
                    ),
                )
            }
        }
    }

    private fun enrollApprovalKey(
        rawTag: String?,
        rawChallenge: String?,
        rawPrincipalId: String?,
        reason: String,
        result: MethodChannel.Result,
    ) {
        val cleanChallenge = rawChallenge?.trim().orEmpty()
        if (cleanChallenge.isEmpty()) {
            result.success(
                mapOf(
                    "ok" to false,
                    "code" to "MISSING_CHALLENGE",
                    "error" to "enrollment challenge is required",
                ),
            )
            return
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) {
            result.success(
                mapOf(
                    "ok" to false,
                    "error" to "Android 9(API 28) 이상에서만 하드웨어 생체 승인 키를 지원합니다.",
                ),
            )
            return
        }
        val cleanPrincipalId = rawPrincipalId?.trim().orEmpty()
        if (pendingEnrollResult != null || pendingSignResult != null || pendingAuthResult != null) {
            result.success(
                mapOf(
                    "ok" to false,
                    "platform" to APPROVAL_PLATFORM,
                    "error" to "이미 생체 인증이 진행 중입니다.",
                ),
            )
            return
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val bm = activity.getSystemService(BiometricManager::class.java)
            if (bm?.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG) !=
                BiometricManager.BIOMETRIC_SUCCESS
            ) {
                result.success(
                    mapOf(
                        "ok" to false,
                        "error" to "강력한 생체 인증(BIOMETRIC_STRONG)이 등록되어 있지 않습니다.",
                    ),
                )
                return
            }
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val bm = activity.getSystemService(BiometricManager::class.java)
            @Suppress("DEPRECATION")
            if (bm?.canAuthenticate() != BiometricManager.BIOMETRIC_SUCCESS) {
                result.success(
                    mapOf(
                        "ok" to false,
                        "error" to "이 기기에서 생체 인증을 사용할 수 없습니다.",
                    ),
                )
                return
            }
        }

        val cleanTag = rawTag?.trim().orEmpty()
        val alias = if (cleanTag.isEmpty()) {
            "gild-ak-${UUID.randomUUID().toString().lowercase()}"
        } else if (isValidCredentialId(cleanTag)) {
            cleanTag
        } else {
            result.success(mapOf("ok" to false, "error" to "유효하지 않은 credentialId 형식입니다."))
            return
        }

        fun buildSpec(withAttestation: Boolean): KeyGenParameterSpec {
            val specBuilder = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
                .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                .setDigests(KeyProperties.DIGEST_SHA256)
                .setUserAuthenticationRequired(true)
                .setInvalidatedByBiometricEnrollment(true)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                specBuilder.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
            } else {
                @Suppress("DEPRECATION")
                specBuilder.setUserAuthenticationValidityDurationSeconds(-1)
            }
            if (withAttestation && Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                specBuilder.setAttestationChallenge(cleanChallenge.toByteArray(Charsets.UTF_8))
            }
            return specBuilder.build()
        }

        val kp: KeyPair
        var attestedKeyGen = false
        try {
            val kpg = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, ANDROID_KEYSTORE)
            kp = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                try {
                    kpg.initialize(buildSpec(withAttestation = true))
                    val generated = kpg.generateKeyPair()
                    attestedKeyGen = true
                    generated
                } catch (_: Exception) {
                    // Fallback when OEM keystore does not support hardware key attestation.
                    deleteKeySilently(alias)
                    val fallbackKpg = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, ANDROID_KEYSTORE)
                    fallbackKpg.initialize(buildSpec(withAttestation = false))
                    fallbackKpg.generateKeyPair()
                }
            } else {
                kpg.initialize(buildSpec(withAttestation = false))
                kpg.generateKeyPair()
            }
        } catch (err: Exception) {
            result.success(
                mapOf(
                    "ok" to false,
                    "error" to (err.message ?: "Android Keystore 승인 키 생성에 실패했습니다."),
                ),
            )
            return
        }

        val spkiBytes = kp.public?.encoded
        if (spkiBytes == null || spkiBytes.isEmpty()) {
            deleteKeySilently(alias)
            result.success(mapOf("ok" to false, "error" to "공개키 직렬화에 실패했습니다."))
            return
        }
        val pem = encodeSpkiPem(spkiBytes)

        val keyStore: KeyStore
        val signature: Signature
        val attestation: Map<String, Any>?
        try {
            keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
            attestation = if (attestedKeyGen) {
                try {
                    val chain = keyStore.getCertificateChain(alias)
                    val certPems = chain?.mapNotNull { cert ->
                        val encoded = cert?.encoded
                        if (encoded != null && encoded.isNotEmpty()) encodeCertPem(encoded) else null
                    }.orEmpty()
                    if (certPems.isNotEmpty()) mapOf("certChainPem" to certPems) else null
                } catch (_: Exception) {
                    null
                }
            } else {
                null
            }
            val privateKey = (keyStore.getKey(alias, null) as? PrivateKey) ?: kp.private
            signature = Signature.getInstance("SHA256withECDSA")
            signature.initSign(privateKey)
        } catch (err: Exception) {
            deleteKeySilently(alias)
            result.success(
                mapOf(
                    "ok" to false,
                    "credentialId" to alias,
                    "platform" to APPROVAL_PLATFORM,
                    "error" to (err.message ?: "등록 챌린지 서명 초기화에 실패했습니다."),
                ),
            )
            return
        }

        val payloadBytes = buildCanonicalEnrollPayload(
            challenge = cleanChallenge,
            credentialId = alias,
            platform = APPROVAL_PLATFORM,
            principalId = cleanPrincipalId,
        ).toByteArray(Charsets.UTF_8)

        pendingEnrollResult = result
        mainHandler.post {
            try {
                val builder = BiometricPrompt.Builder(activity)
                    .setTitle("Gild 승인 키 생체 등록")
                    .setSubtitle(reason)
                    .setNegativeButton("취소", activity.mainExecutor) { _, _ ->
                        deleteKeySilently(alias)
                        finishApprovalEnroll(false, alias, error = "생체 승인 키 등록이 취소되었습니다.")
                    }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    builder.setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
                }
                val prompt = builder.build()
                val cancel = CancellationSignal()
                activeEnrollCancel = cancel
                prompt.authenticate(
                    BiometricPrompt.CryptoObject(signature),
                    cancel,
                    activity.mainExecutor,
                    object : BiometricPrompt.AuthenticationCallback() {
                        override fun onAuthenticationSucceeded(res: BiometricPrompt.AuthenticationResult?) {
                            try {
                                val authedSig = res?.cryptoObject?.signature
                                if (authedSig == null) {
                                    deleteKeySilently(alias)
                                    finishApprovalEnroll(false, alias, error = "CryptoObject 서명 객체를 확인할 수 없습니다.")
                                    return
                                }
                                authedSig.update(payloadBytes)
                                val derSig = authedSig.sign()
                                if (derSig == null || derSig.isEmpty()) {
                                    deleteKeySilently(alias)
                                    finishApprovalEnroll(false, alias, error = "하드웨어 등록 서명 값이 비어 있습니다.")
                                    return
                                }
                                val sigB64 = Base64.encodeToString(derSig, Base64.NO_WRAP)
                                finishApprovalEnroll(
                                    ok = true,
                                    credentialId = alias,
                                    publicKeySpkiPem = pem,
                                    enrollmentSignature = sigB64,
                                    attestation = attestation,
                                )
                            } catch (err: Exception) {
                                deleteKeySilently(alias)
                                finishApprovalEnroll(
                                    false,
                                    alias,
                                    error = err.message ?: "하드웨어 등록 서명 중 오류가 발생했습니다.",
                                )
                            }
                        }

                        override fun onAuthenticationError(errorCode: Int, errString: CharSequence?) {
                            deleteKeySilently(alias)
                            finishApprovalEnroll(
                                false,
                                alias,
                                error = errString?.toString().orEmpty().ifEmpty { "생체 승인 키 등록 인증에 실패했습니다." },
                            )
                        }
                    },
                )
            } catch (err: Exception) {
                deleteKeySilently(alias)
                finishApprovalEnroll(
                    false,
                    alias,
                    error = err.message ?: "생체 승인 키 등록 프롬프트를 시작할 수 없습니다.",
                )
            }
        }
    }

    private fun signApprovalChallenge(
        rawCredentialId: String?,
        payloadCanonical: String?,
        reason: String,
        result: MethodChannel.Result,
    ) {
        val alias = rawCredentialId?.trim().orEmpty()
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) {
            result.success(
                mapOf(
                    "ok" to false,
                    "credentialId" to alias,
                    "platform" to APPROVAL_PLATFORM,
                    "error" to "Android 9(API 28) 이상에서만 하드웨어 생체 서명을 지원합니다.",
                ),
            )
            return
        }
        if (!isValidCredentialId(alias) || payloadCanonical.isNullOrBlank()) {
            result.success(
                mapOf(
                    "ok" to false,
                    "credentialId" to alias,
                    "platform" to APPROVAL_PLATFORM,
                    "error" to "credentialId and payloadCanonical are required",
                ),
            )
            return
        }
        if (pendingSignResult != null || pendingAuthResult != null || pendingEnrollResult != null) {
            result.success(
                mapOf(
                    "ok" to false,
                    "credentialId" to alias,
                    "platform" to APPROVAL_PLATFORM,
                    "error" to "이미 생체 인증이 진행 중입니다.",
                ),
            )
            return
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val bm = activity.getSystemService(BiometricManager::class.java)
            if (bm?.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG) !=
                BiometricManager.BIOMETRIC_SUCCESS
            ) {
                result.success(
                    mapOf(
                        "ok" to false,
                        "credentialId" to alias,
                        "platform" to APPROVAL_PLATFORM,
                        "error" to "강력한 생체 인증(BIOMETRIC_STRONG)이 등록되어 있지 않습니다.",
                    ),
                )
                return
            }
        }

        val signature: Signature
        try {
            val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
            val privateKey = keyStore.getKey(alias, null) as? PrivateKey
            if (privateKey == null) {
                result.success(
                    mapOf(
                        "ok" to false,
                        "credentialId" to alias,
                        "platform" to APPROVAL_PLATFORM,
                        "error" to "등록된 Android Keystore 승인 키를 찾을 수 없습니다.",
                    ),
                )
                return
            }
            signature = Signature.getInstance("SHA256withECDSA")
            signature.initSign(privateKey)
        } catch (_: KeyPermanentlyInvalidatedException) {
            result.success(
                mapOf(
                    "ok" to false,
                    "credentialId" to alias,
                    "platform" to APPROVAL_PLATFORM,
                    "error" to "생체 정보가 변경되어 승인 키가 영구 무효화되었습니다. 키를 다시 등록해 주세요.",
                ),
            )
            return
        } catch (err: Exception) {
            result.success(
                mapOf(
                    "ok" to false,
                    "credentialId" to alias,
                    "platform" to APPROVAL_PLATFORM,
                    "error" to (err.message ?: "서명 초기화에 실패했습니다."),
                ),
            )
            return
        }

        val payloadBytes = payloadCanonical.toByteArray(Charsets.UTF_8)
        pendingSignResult = result
        mainHandler.post {
            try {
                val builder = BiometricPrompt.Builder(activity)
                    .setTitle("Gild 워크플로 생체 승인")
                    .setSubtitle(reason)
                    .setNegativeButton("취소", activity.mainExecutor) { _, _ ->
                        finishApprovalSign(false, alias, error = "생체 승인 서명이 취소되었습니다.")
                    }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    builder.setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
                }
                val prompt = builder.build()
                val cancel = CancellationSignal()
                activeSignCancel = cancel
                prompt.authenticate(
                    BiometricPrompt.CryptoObject(signature),
                    cancel,
                    activity.mainExecutor,
                    object : BiometricPrompt.AuthenticationCallback() {
                        override fun onAuthenticationSucceeded(res: BiometricPrompt.AuthenticationResult?) {
                            try {
                                val authedSig = res?.cryptoObject?.signature
                                if (authedSig == null) {
                                    finishApprovalSign(false, alias, error = "CryptoObject 서명 객체를 확인할 수 없습니다.")
                                    return
                                }
                                authedSig.update(payloadBytes)
                                val derSig = authedSig.sign()
                                if (derSig == null || derSig.isEmpty()) {
                                    finishApprovalSign(false, alias, error = "하드웨어 서명 값이 비어 있습니다.")
                                    return
                                }
                                val sigB64 = Base64.encodeToString(derSig, Base64.NO_WRAP)
                                finishApprovalSign(true, alias, signatureB64 = sigB64)
                            } catch (err: Exception) {
                                finishApprovalSign(
                                    false,
                                    alias,
                                    error = err.message ?: "하드웨어 서명 중 오류가 발생했습니다.",
                                )
                            }
                        }

                        override fun onAuthenticationError(errorCode: Int, errString: CharSequence?) {
                            finishApprovalSign(
                                false,
                                alias,
                                error = errString?.toString().orEmpty().ifEmpty { "생체 승인 인증에 실패했습니다." },
                            )
                        }
                    },
                )
            } catch (err: Exception) {
                finishApprovalSign(
                    false,
                    alias,
                    error = err.message ?: "생체 승인 프롬프트를 시작할 수 없습니다.",
                )
            }
        }
    }

    private fun revokeApprovalKey(rawCredentialId: String?, result: MethodChannel.Result) {
        val alias = rawCredentialId?.trim().orEmpty()
        if (!isValidCredentialId(alias)) {
            result.success(mapOf("ok" to false, "error" to "유효하지 않은 credentialId 형식입니다."))
            return
        }
        try {
            val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
            if (keyStore.containsAlias(alias)) {
                keyStore.deleteEntry(alias)
            }
            result.success(mapOf("ok" to true, "error" to ""))
        } catch (err: Exception) {
            result.success(
                mapOf(
                    "ok" to false,
                    "error" to (err.message ?: "Android Keystore 승인 키 삭제에 실패했습니다."),
                ),
            )
        }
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
        if (pendingAuthResult != null || pendingSignResult != null || pendingEnrollResult != null) {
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
            "enrollApprovalKey" -> {
                val reason = call.argument<String>("reason")?.trim().orEmpty()
                    .ifEmpty { "고위험 워크플로 승인용 하드웨어 생체 서명 키를 등록합니다." }
                enrollApprovalKey(
                    rawTag = call.argument<String>("keyTag"),
                    rawChallenge = call.argument<String>("challenge"),
                    rawPrincipalId = call.argument<String>("principalId"),
                    reason = reason,
                    result = result,
                )
            }
            "signApprovalChallenge" -> {
                val reason = call.argument<String>("reason")?.trim().orEmpty()
                    .ifEmpty { "워크플로 승인 요청에 하드웨어 생체 서명합니다." }
                signApprovalChallenge(
                    call.argument<String>("credentialId"),
                    call.argument<String>("payloadCanonical"),
                    reason,
                    result,
                )
            }
            "revokeApprovalKey" -> revokeApprovalKey(call.argument<String>("credentialId"), result)
            else -> result.notImplemented()
        }
    }

    fun dispose() {
        try { activeCancel?.cancel() } catch (_: Exception) {}
        activeCancel = null
        pendingAuthResult?.success(mapOf("ok" to false, "error" to "cancelled"))
        pendingAuthResult = null
        try { activeSignCancel?.cancel() } catch (_: Exception) {}
        activeSignCancel = null
        pendingSignResult?.success(mapOf("ok" to false, "platform" to APPROVAL_PLATFORM, "error" to "cancelled"))
        pendingSignResult = null
        try { activeEnrollCancel?.cancel() } catch (_: Exception) {}
        activeEnrollCancel = null
        pendingEnrollResult?.success(mapOf("ok" to false, "platform" to APPROVAL_PLATFORM, "error" to "cancelled"))
        pendingEnrollResult = null
        channel.setMethodCallHandler(null)
    }
}
