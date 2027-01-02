package dev.gild.app.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import dev.gild.app.ui.state.ConnectionSettings
import uniffi.gild_client_core.GildKeypair
import java.net.URI
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

interface SettingsStore {
    fun load(): ConnectionSettings
    fun save(settings: ConnectionSettings): Result<Unit>
}

class InMemorySettingsStore(
    initial: ConnectionSettings = ConnectionSettings(),
) : SettingsStore {
    private var current: ConnectionSettings = initial

    override fun load(): ConnectionSettings = current

    override fun save(settings: ConnectionSettings): Result<Unit> {
        current = settings
        return Result.success(Unit)
    }
}

internal fun isValidHostCoreId(raw: String): Boolean {
    return raw.isNotEmpty() && raw.all { ch -> ch.code in 0x21..0x7E && ch != '|' }
}

private fun parseIpv4Tail(part: String): Pair<Int, Int>? {
    val octets = part.split('.')
    if (octets.size != 4) return null
    val nums = IntArray(4)
    for (i in 0..3) {
        val s = octets[i]
        if (s.isEmpty() || s.length > 3 || !s.all { it in '0'..'9' }) return null
        if (s.length > 1 && s[0] == '0') return null
        val v = s.toIntOrNull() ?: return null
        if (v !in 0..255) return null
        nums[i] = v
    }
    return ((nums[0] shl 8) or nums[1]) to ((nums[2] shl 8) or nums[3])
}

private fun parseIpv6Half(half: String, allowIpv4Tail: Boolean): List<Int>? {
    if (half.isEmpty()) return emptyList()
    val tokens = half.split(':')
    val out = ArrayList<Int>(8)
    for ((idx, tok) in tokens.withIndex()) {
        if (tok.isEmpty()) return null
        if (allowIpv4Tail && idx == tokens.lastIndex && '.' in tok) {
            val pair = parseIpv4Tail(tok) ?: return null
            out.add(pair.first)
            out.add(pair.second)
        } else {
            if (tok.length > 4 || !tok.all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }) return null
            val v = tok.toIntOrNull(16) ?: return null
            out.add(v)
        }
    }
    return out
}

internal fun canonicalizeIpv6Literal(literal: String): String? {
    if (literal.isEmpty() || '%' in literal || literal.any { it.isWhitespace() || it.isISOControl() }) return null
    val doubleColon = literal.indexOf("::")
    val groups = IntArray(8)
    if (doubleColon >= 0) {
        if (literal.indexOf("::", doubleColon + 2) >= 0) return null
        val leftStr = literal.substring(0, doubleColon)
        val rightStr = literal.substring(doubleColon + 2)
        val left = parseIpv6Half(leftStr, allowIpv4Tail = false) ?: return null
        val right = parseIpv6Half(rightStr, allowIpv4Tail = true) ?: return null
        if (left.size + right.size >= 8) return null
        for (i in left.indices) groups[i] = left[i]
        val rightStart = 8 - right.size
        for (i in right.indices) groups[rightStart + i] = right[i]
    } else {
        val all = parseIpv6Half(literal, allowIpv4Tail = true) ?: return null
        if (all.size != 8) return null
        for (i in 0..7) groups[i] = all[i]
    }
    // RFC 5952 IPv4-mapped IPv6 (::ffff:a.b.c.d)
    if (groups[0] == 0 && groups[1] == 0 && groups[2] == 0 && groups[3] == 0 && groups[4] == 0 && groups[5] == 0xffff) {
        val a = (groups[6] ushr 8) and 0xff
        val b = groups[6] and 0xff
        val c = (groups[7] ushr 8) and 0xff
        val d = groups[7] and 0xff
        return "::ffff:$a.$b.$c.$d"
    }
    var bestStart = -1
    var bestLen = 0
    var curStart = -1
    var curLen = 0
    for (i in 0..7) {
        if (groups[i] == 0) {
            if (curStart < 0) curStart = i
            curLen++
            if (curLen > bestLen) {
                bestStart = curStart
                bestLen = curLen
            }
        } else {
            curStart = -1
            curLen = 0
        }
    }
    if (bestLen < 2) {
        bestStart = -1
        bestLen = 0
    }
    val sb = StringBuilder()
    var i = 0
    while (i < 8) {
        if (i == bestStart) {
            sb.append("::")
            i += bestLen
            continue
        }
        if (sb.isNotEmpty() && !sb.endsWith(":")) sb.append(':')
        sb.append(groups[i].toString(16))
        i++
    }
    return sb.toString()
}

private fun validateNonIpv6Host(host: String): String? {
    if (host.isEmpty() || host.length > 253) return null
    val labels = host.split('.')
    if (labels.any { it.isEmpty() }) return null
    val last = labels.last()
    val endsInNumber = last.all { it in '0'..'9' } ||
        (last.startsWith("0x") && last.drop(2).all { it in '0'..'9' || it in 'a'..'f' })
    if (endsInNumber) {
        if (labels.size != 4) return null
        for (label in labels) {
            if (label.length > 3 || !label.all { it in '0'..'9' }) return null
            if (label.length > 1 && label[0] == '0') return null
            val v = label.toIntOrNull() ?: return null
            if (v !in 0..255) return null
        }
        return host
    }
    for (label in labels) {
        if (label.length > 63) return null
        if (label.first() == '-' || label.last() == '-') return null
        if (!label.all { it in 'a'..'z' || it in '0'..'9' || it == '-' }) return null
    }
    return host
}

internal fun extractServerOrigin(rawUrl: String): String? {
    if (rawUrl.isEmpty() || rawUrl.any { it.isWhitespace() || it.isISOControl() }) return null
    val schemeSep = rawUrl.indexOf("://")
    if (schemeSep <= 0) return null
    val rawScheme = rawUrl.substring(0, schemeSep).lowercase()
    if (rawScheme != "http" && rawScheme != "https") return null
    val rest = rawUrl.substring(schemeSep + 3)
    val authEnd = rest.indexOfFirst { it == '/' || it == '?' || it == '#' }.let { if (it < 0) rest.length else it }
    val rawAuthority = rest.substring(0, authEnd)
    if (rawAuthority.isEmpty() || !rawAuthority.all { it.code in 0x21..0x7E && it != '@' && it != '%' }) {
        return null
    }
    var canonicalIpv6Host: String? = null
    var rawNonIpv6Host: String? = null
    val explicitPortStr: String? = if (rawAuthority.startsWith("[")) {
        val closeIdx = rawAuthority.indexOf(']')
        if (closeIdx <= 1) return null
        val ipv6Literal = rawAuthority.substring(1, closeIdx)
        canonicalIpv6Host = canonicalizeIpv6Literal(ipv6Literal) ?: return null
        val after = rawAuthority.substring(closeIdx + 1)
        when {
            after.isEmpty() -> null
            after.startsWith(":") -> after.substring(1)
            else -> return null
        }
    } else {
        val colonIdx = rawAuthority.indexOf(':')
        if (colonIdx < 0) {
            rawNonIpv6Host = rawAuthority
            null
        } else {
            if (rawAuthority.indexOf(':', colonIdx + 1) >= 0) return null
            rawNonIpv6Host = rawAuthority.substring(0, colonIdx)
            rawAuthority.substring(colonIdx + 1)
        }
    }
    val parsedExplicitPort: Int? = if (explicitPortStr != null) {
        if (explicitPortStr.isEmpty() || explicitPortStr.length > 5 || !explicitPortStr.all { it in '0'..'9' }) {
            return null
        }
        val parsedPort = explicitPortStr.toIntOrNull() ?: return null
        if (parsedPort !in 1..65535) return null
        parsedPort
    } else {
        null
    }
    val uri = runCatching { URI(rawUrl) }.getOrNull() ?: return null
    if (uri.rawAuthority == null || uri.rawUserInfo != null) return null
    val scheme = uri.scheme?.lowercase() ?: return null
    if (scheme != rawScheme) return null
    val port = parsedExplicitPort ?: if (scheme == "http") 80 else 443
    if (uri.port != -1 && uri.port != port) return null
    val formattedHost = if (canonicalIpv6Host != null) {
        "[$canonicalIpv6Host]"
    } else {
        val validatedHost = validateNonIpv6Host(rawNonIpv6Host?.lowercase().orEmpty()) ?: return null
        validatedHost
    }
    return "$scheme://$formattedHost:$port"
}

internal fun encodeOriginBoundBearerPayload(origin: String, token: String): String {
    require(extractServerOrigin(origin) == origin) { "Bearer token origin must be canonical" }
    return """{"origin":${encodeJsonString(origin)},"token":${encodeJsonString(token)}}"""
}

internal fun decodeOriginBoundBearerPayload(
    payload: String?,
    expectedOrigin: String?,
): String {
    if (payload.isNullOrBlank() || expectedOrigin.isNullOrBlank()) return ""
    if (extractServerOrigin(expectedOrigin) != expectedOrigin) return ""
    val fields = parseStrictJsonStringObject(payload) ?: return ""
    val origin = fields["origin"] ?: return ""
    if (origin != expectedOrigin) return ""
    return fields["token"].orEmpty()
}

internal fun encodePinnedHostKeysPayload(pinnedHostKeys: Map<String, String>): String {
    val sb = StringBuilder()
    sb.append('{')
    var first = true
    for ((rawKey, rawValue) in pinnedHostKeys) {
        val key = rawKey.trim()
        val value = rawValue.trim()
        val parts = key.split('|')
        require(key.isNotEmpty() && rawKey == key && parts.size == 2) { "Pinned host key identifier must be <origin>|<coreId>" }
        require(extractServerOrigin(parts[0]) == parts[0]) { "Pinned host origin must be canonical http(s) origin" }
        require(isValidHostCoreId(parts[1])) { "Pinned host coreId is invalid" }
        require(value.isNotEmpty() && rawValue == value) { "Pinned host public key must not be blank" }
        if (!first) sb.append(',')
        first = false
        sb.append(encodeJsonString(key))
        sb.append(':')
        sb.append(encodeJsonString(value))
    }
    sb.append('}')
    return sb.toString()
}

internal fun decodePinnedHostKeysPayload(payload: String?): Map<String, String>? {
    if (payload.isNullOrBlank()) return null
    val parsed = parseStrictJsonStringObject(payload) ?: return null
    val sanitized = LinkedHashMap<String, String>(parsed.size)
    for ((rawKey, rawValue) in parsed) {
        val key = rawKey.trim()
        val value = rawValue.trim()
        if (key.isEmpty() || value.isEmpty() || rawKey != key || rawValue != value) return null
        val parts = key.split('|')
        if (parts.size != 2) return null
        val originPart = parts[0]
        val coreIdPart = parts[1]
        if (extractServerOrigin(originPart) != originPart) return null
        if (!isValidHostCoreId(coreIdPart)) return null
        sanitized[key] = value
    }
    return sanitized
}

private fun encodeJsonString(value: String): String {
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
            else -> if (ch.code < 0x20) {
                sb.append("\\u")
                sb.append(ch.code.toString(16).padStart(4, '0'))
            } else {
                sb.append(ch)
            }
        }
    }
    sb.append('"')
    return sb.toString()
}

private fun parseStrictJsonStringObject(raw: String): Map<String, String>? {
    var i = 0
    val n = raw.length

    fun skipWs() {
        while (i < n && (raw[i] == ' ' || raw[i] == '\t' || raw[i] == '\r' || raw[i] == '\n')) {
            i++
        }
    }

    fun readString(): String? {
        if (i >= n || raw[i] != '"') return null
        i++
        val sb = StringBuilder()
        while (i < n) {
            val ch = raw[i++]
            when {
                ch == '"' -> return sb.toString()
                ch == '\\' -> {
                    if (i >= n) return null
                    when (val esc = raw[i++]) {
                        '"', '\\', '/' -> sb.append(esc)
                        'b' -> sb.append('\b')
                        'f' -> sb.append('\u000C')
                        'n' -> sb.append('\n')
                        'r' -> sb.append('\r')
                        't' -> sb.append('\t')
                        'u' -> {
                            if (i + 4 > n) return null
                            val hex = raw.substring(i, i + 4)
                            val code = hex.toIntOrNull(16) ?: return null
                            if (!hex.all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }) return null
                            sb.append(code.toChar())
                            i += 4
                        }
                        else -> return null
                    }
                }
                ch.code < 0x20 -> return null
                else -> sb.append(ch)
            }
        }
        return null
    }

    skipWs()
    if (i >= n || raw[i] != '{') return null
    i++
    skipWs()
    val result = LinkedHashMap<String, String>()
    if (i < n && raw[i] == '}') {
        i++
        skipWs()
        return if (i == n) result else null
    }
    while (true) {
        skipWs()
        val key = readString() ?: return null
        if (result.containsKey(key)) return null
        skipWs()
        if (i >= n || raw[i] != ':') return null
        i++
        skipWs()
        val value = readString() ?: return null
        result[key] = value
        skipWs()
        if (i >= n) return null
        when (raw[i++]) {
            ',' -> continue
            '}' -> {
                skipWs()
                return if (i == n) result else null
            }
            else -> return null
        }
    }
}

/**
 * Persists non-secret connection metadata in private SharedPreferences and seals
 * origin-bound bearer tokens and E2EE secret keys using an Android Keystore AES-256-GCM key.
 */
class AndroidSettingsStore(context: Context) : SettingsStore {
    private val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    override fun load(): ConnectionSettings {
        val serverUrl = prefs.getString(KEY_SERVER_URL, "").orEmpty()
        val currentOrigin = extractServerOrigin(serverUrl)
        val biometricHotl = prefs.getBoolean(KEY_BIOMETRIC_HOTL, false)
        val deviceId = prefs.getString(KEY_DEVICE_ID, "").orEmpty()

        val rawBearerPayload = unsealSecret(prefs.getString(KEY_BEARER_SEALED, null))
        val bearerToken = decodeOriginBoundBearerPayload(rawBearerPayload, currentOrigin)

        val suite = prefs.getString(KEY_E2EE_SUITE, null)
        val pub = prefs.getString(KEY_E2EE_PUB, null)
        val safety = prefs.getString(KEY_E2EE_SAFETY, null)
        val sec = unsealSecret(prefs.getString(KEY_E2EE_SEC_SEALED, null))
        val keypair = if (!suite.isNullOrBlank() && !pub.isNullOrBlank() && !safety.isNullOrBlank() && !sec.isNullOrBlank()) {
            GildKeypair(
                suite = suite,
                publicKeyB64url = pub,
                secretKeyB64url = sec,
                safetyCode = safety,
            )
        } else {
            null
        }
        val hasSealedPins = prefs.contains(KEY_PINNED_HOSTS_SEALED)
        val pinnedHostKeys: Map<String, String>
        val pinnedHostKeysCorrupted: Boolean
        if (!hasSealedPins) {
            pinnedHostKeys = emptyMap()
            pinnedHostKeysCorrupted = false
        } else {
            val rawSealedPins = runCatching { prefs.getString(KEY_PINNED_HOSTS_SEALED, null) }.getOrNull()
            val rawPins = unsealSecret(rawSealedPins)
            val decodedPins = rawPins?.let { decodePinnedHostKeysPayload(it) }
            if (decodedPins == null) {
                pinnedHostKeys = emptyMap()
                pinnedHostKeysCorrupted = true
            } else {
                pinnedHostKeys = decodedPins
                pinnedHostKeysCorrupted = false
            }
        }
        return ConnectionSettings(
            serverUrl = serverUrl,
            bearerToken = bearerToken,
            biometricHotlEnabled = biometricHotl,
            e2eeKeypair = keypair,
            deviceId = deviceId,
            pinnedHostKeys = pinnedHostKeys,
            pinnedHostKeysCorrupted = pinnedHostKeysCorrupted,
        )
    }

    override fun save(settings: ConnectionSettings): Result<Unit> = runCatching {
        val nextOrigin = extractServerOrigin(settings.serverUrl)

        // Seal all secrets before touching SharedPreferences so Keystore failures never leave partial state.
        val sealedBearer = if (settings.bearerToken.isBlank()) {
            null
        } else {
            val canonicalOrigin = requireNotNull(nextOrigin) {
                "Bearer token requires a valid server URL origin"
            }
            sealSecret(encodeOriginBoundBearerPayload(canonicalOrigin, settings.bearerToken)).getOrThrow()
        }

        val kp = settings.e2eeKeypair
        val sealedE2eeSecret = if (kp == null) {
            null
        } else {
            require(kp.secretKeyB64url.isNotBlank()) { "E2EE secret key must not be blank" }
            sealSecret(kp.secretKeyB64url).getOrThrow()
        }

        val sealedPinnedHosts = if (settings.pinnedHostKeysCorrupted || settings.pinnedHostKeys.isEmpty()) {
            null
        } else {
            sealSecret(encodePinnedHostKeysPayload(settings.pinnedHostKeys)).getOrThrow()
        }

        val editor = prefs.edit()
            .putString(KEY_SERVER_URL, settings.serverUrl)
            .putBoolean(KEY_BIOMETRIC_HOTL, settings.biometricHotlEnabled)
            .remove(LEGACY_KEY_BEARER_ORIGIN)

        if (sealedBearer == null) {
            editor.remove(KEY_BEARER_SEALED)
        } else {
            editor.putString(KEY_BEARER_SEALED, sealedBearer)
        }

        val trimmedDeviceId = settings.deviceId.trim()
        if (trimmedDeviceId.isEmpty()) {
            editor.remove(KEY_DEVICE_ID)
        } else {
            editor.putString(KEY_DEVICE_ID, trimmedDeviceId)
        }

        if (kp == null || sealedE2eeSecret == null) {
            editor.remove(KEY_E2EE_SUITE)
                .remove(KEY_E2EE_PUB)
                .remove(KEY_E2EE_SAFETY)
                .remove(KEY_E2EE_SEC_SEALED)
        } else {
            editor.putString(KEY_E2EE_SUITE, kp.suite)
                .putString(KEY_E2EE_PUB, kp.publicKeyB64url)
                .putString(KEY_E2EE_SAFETY, kp.safetyCode)
                .putString(KEY_E2EE_SEC_SEALED, sealedE2eeSecret)
        }

        // Preserve a corrupted sealed pin blob rather than silently wiping it back to TOFU.
        if (!settings.pinnedHostKeysCorrupted) {
            if (sealedPinnedHosts == null) {
                editor.remove(KEY_PINNED_HOSTS_SEALED)
            } else {
                editor.putString(KEY_PINNED_HOSTS_SEALED, sealedPinnedHosts)
            }
        }

        check(editor.commit()) { "설정을 저장소에 기록하지 못했습니다." }
    }

    private fun getOrCreateKey(): SecretKey {
        val store = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
        val existing = store.getKey(KEY_ALIAS, null) as? SecretKey
        if (existing != null) return existing
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER)
        val spec = KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        generator.init(spec)
        return generator.generateKey()
    }

    private fun sealSecret(plain: String): Result<String> = runCatching {
        val key = getOrCreateKey()
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key)
        val iv = Base64.encodeToString(cipher.iv, Base64.NO_WRAP)
        val body = Base64.encodeToString(cipher.doFinal(plain.toByteArray(Charsets.UTF_8)), Base64.NO_WRAP)
        "$iv:$body"
    }

    private fun unsealSecret(sealed: String?): String? {
        if (sealed.isNullOrBlank()) return null
        val parts = sealed.split(':', limit = 2)
        if (parts.size != 2) return null
        return runCatching {
            val key = getOrCreateKey()
            val iv = Base64.decode(parts[0], Base64.NO_WRAP)
            val body = Base64.decode(parts[1], Base64.NO_WRAP)
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG_BITS, iv))
            String(cipher.doFinal(body), Charsets.UTF_8)
        }.getOrNull()
    }

    private companion object {
        const val PREFS_NAME = "gild_settings"
        const val KEYSTORE_PROVIDER = "AndroidKeyStore"
        const val KEY_ALIAS = "gild_local_secrets_v1"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val GCM_TAG_BITS = 128

        const val KEY_SERVER_URL = "server_url"
        const val KEY_BEARER_SEALED = "bearer_sealed"
        const val LEGACY_KEY_BEARER_ORIGIN = "bearer_origin"
        const val KEY_BIOMETRIC_HOTL = "biometric_hotl"
        const val KEY_DEVICE_ID = "device_id"
        const val KEY_E2EE_SUITE = "e2ee_suite"
        const val KEY_E2EE_PUB = "e2ee_pub"
        const val KEY_E2EE_SAFETY = "e2ee_safety"
        const val KEY_E2EE_SEC_SEALED = "e2ee_sec_sealed"
        const val KEY_PINNED_HOSTS_SEALED = "pinned_hosts_sealed"
    }
}
