package dev.herdr.chatmobile.herdr_chat_mobile

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

class SecureStoreHandler(
    private val context: Context,
    messenger: BinaryMessenger,
) : MethodChannel.MethodCallHandler {
    companion object {
        private const val TAG = "HerdrSecureStore"
        const val CHANNEL = "herdr_chat_mobile/secure_store"
        private const val KEY_ALIAS = "gonow_token_aes_v1"
        private const val PREFS_NAME = "gonow_secure_vault"
        private const val FALLBACK_FILE = "gonow_auth_vault_v1.json"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
    }

    private val channel = MethodChannel(messenger, CHANNEL)

    init {
        channel.setMethodCallHandler(this)
    }

    private fun prefs() = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    private fun fallbackFile(): File = File(context.noBackupFilesDir, FALLBACK_FILE)

    private fun readFallbackMap(): JSONObject {
        return try {
            val f = fallbackFile()
            if (!f.isFile) JSONObject() else JSONObject(f.readText(Charsets.UTF_8))
        } catch (err: Exception) {
            Log.w(TAG, "fallback read error: ${err.javaClass.simpleName}")
            JSONObject()
        }
    }

    private fun writeFallbackEntry(key: String, value: String?): Boolean {
        return try {
            val f = fallbackFile()
            f.parentFile?.mkdirs()
            val obj = readFallbackMap()
            if (value.isNullOrEmpty()) obj.remove(key) else obj.put(key, value)
            val tmp = File(f.parentFile, "$FALLBACK_FILE.tmp")
            tmp.writeText(obj.toString(), Charsets.UTF_8)
            tmp.setReadable(false, false)
            tmp.setReadable(true, true)
            tmp.setWritable(false, false)
            tmp.setWritable(true, true)
            if (!tmp.renameTo(f)) {
                f.writeText(obj.toString(), Charsets.UTF_8)
                tmp.delete()
            }
            true
        } catch (err: Exception) {
            Log.w(TAG, "fallback write error: ${err.javaClass.simpleName}")
            false
        }
    }

    private fun getOrCreateKey(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val existing = try {
            (ks.getKey(KEY_ALIAS, null) as? SecretKey)
                ?: (ks.getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry)?.secretKey
        } catch (_: Exception) {
            null
        }
        if (existing != null) return existing
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        val spec = KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        gen.init(spec)
        return gen.generateKey()
    }

    private fun deleteKeyIfPresent() {
        try {
            val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            if (ks.containsAlias(KEY_ALIAS)) ks.deleteEntry(KEY_ALIAS)
        } catch (_: Exception) {
        }
    }

    private fun encrypt(plain: String): String {
        return try {
            encryptWithKey(plain, getOrCreateKey())
        } catch (_: Exception) {
            deleteKeyIfPresent()
            encryptWithKey(plain, getOrCreateKey())
        }
    }

    private fun encryptWithKey(plain: String, key: SecretKey): String {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key)
        val iv = cipher.iv
        val ct = cipher.doFinal(plain.toByteArray(Charsets.UTF_8))
        val combined = ByteArray(iv.size + ct.size)
        System.arraycopy(iv, 0, combined, 0, iv.size)
        System.arraycopy(ct, 0, combined, iv.size, ct.size)
        return Base64.encodeToString(combined, Base64.NO_WRAP)
    }

    private fun decrypt(encoded: String): String? {
        return try {
            val combined = Base64.decode(encoded, Base64.NO_WRAP)
            if (combined.size <= 12) return null
            val iv = combined.copyOfRange(0, 12)
            val ct = combined.copyOfRange(12, combined.size)
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(128, iv))
            String(cipher.doFinal(ct), Charsets.UTF_8)
        } catch (err: Exception) {
            Log.w(TAG, "keystore decrypt failed: ${err.javaClass.simpleName}")
            null
        }
    }

    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        val key = call.argument<String>("key")?.trim().orEmpty()
        if (key.isEmpty()) {
            result.success(null)
            return
        }
        when (call.method) {
            "read" -> {
                val enc = prefs().getString(key, null)
                val fromKeystore = if (enc != null) decrypt(enc) else null
                if (!fromKeystore.isNullOrEmpty()) {
                    val fb = readFallbackMap()
                    if (!fb.has(key)) writeFallbackEntry(key, fromKeystore)
                    Log.i(TAG, "read hit=keystore")
                    result.success(fromKeystore)
                    return
                }
                val fromFallback = readFallbackMap().optString(key, "")
                if (fromFallback.isNotEmpty()) {
                    Log.w(TAG, "read hit=fallback (recovering keystore)")
                    try {
                        prefs().edit().putString(key, encrypt(fromFallback)).commit()
                    } catch (_: Exception) {
                    }
                    result.success(fromFallback)
                    return
                }
                Log.i(TAG, "read hit=miss")
                result.success(null)
            }
            "write" -> {
                val value = call.argument<String>("value") ?: ""
                val fbOk = writeFallbackEntry(key, value)
                val ksOk = try {
                    if (value.isEmpty()) prefs().edit().remove(key).commit()
                    else prefs().edit().putString(key, encrypt(value)).commit()
                } catch (err: Exception) {
                    Log.w(TAG, "keystore write failed: ${err.javaClass.simpleName}")
                    false
                }
                Log.i(TAG, "write ksOk=$ksOk fbOk=$fbOk")
                result.success(ksOk || fbOk)
            }
            "delete" -> {
                val fbOk = writeFallbackEntry(key, null)
                val ksOk = prefs().edit().remove(key).commit()
                result.success(ksOk || fbOk)
            }
            else -> result.notImplemented()
        }
    }
}
