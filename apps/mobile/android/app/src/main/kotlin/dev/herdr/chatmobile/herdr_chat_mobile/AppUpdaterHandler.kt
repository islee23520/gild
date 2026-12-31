package dev.herdr.chatmobile.herdr_chat_mobile

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import androidx.core.content.FileProvider
import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

class AppUpdaterHandler(
    private val activity: Activity,
    messenger: BinaryMessenger,
    private val onExternalAction: (() -> Unit)? = null,
) : MethodChannel.MethodCallHandler {
    companion object {
        const val CHANNEL = "herdr_chat_mobile/app_updater"
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private val channel = MethodChannel(messenger, CHANNEL)
    private val executor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "gild-app-updater").apply { isDaemon = true }
    }
    private val busy = AtomicBoolean(false)
    @Volatile
    private var pendingApk: File? = null

    init {
        channel.setMethodCallHandler(this)
    }

    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        when (call.method) {
            "canInstallPackages" -> {
                val ok = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    activity.packageManager.canRequestPackageInstalls()
                } else {
                    true
                }
                result.success(ok)
            }
            "installPendingUpdate" -> {
                val file = pendingApk
                if (file == null || !file.isFile || file.length() < 1024) {
                    pendingApk = null
                    result.success(mapOf("ok" to false, "status" to "no_pending"))
                    return
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
                    !activity.packageManager.canRequestPackageInstalls()
                ) {
                    result.success(mapOf("ok" to false, "status" to "needs_permission"))
                    return
                }
                val launched = launchApkInstaller(file)
                if (launched) pendingApk = null
                result.success(mapOf("ok" to launched, "status" to if (launched) "installing" else "launch_failed"))
            }
            "downloadAndInstall" -> {
                val url = call.argument<String>("url")?.trim().orEmpty()
                val expectedSha = call.argument<String>("expectedSha256")?.trim()?.lowercase().orEmpty()
                if (url.isEmpty() || (!url.startsWith("http://") && !url.startsWith("https://"))) {
                    result.success(mapOf("ok" to false, "status" to "invalid_url", "error" to "잘못된 다운로드 주소입니다."))
                    return
                }
                if (!busy.compareAndSet(false, true)) {
                    result.success(mapOf("ok" to false, "status" to "busy", "error" to "이미 업데이트를 다운로드 중입니다."))
                    return
                }
                executor.execute {
                    try {
                        val out = downloadApk(url, expectedSha)
                        mainHandler.post {
                            busy.set(false)
                            result.success(out)
                        }
                    } catch (e: Exception) {
                        mainHandler.post {
                            busy.set(false)
                            result.success(
                                mapOf(
                                    "ok" to false,
                                    "status" to "error",
                                    "error" to (e.message ?: "업데이트 다운로드 실패"),
                                )
                            )
                        }
                    }
                }
            }
            else -> result.notImplemented()
        }
    }

    private fun emitProgress(percent: Int, received: Long, total: Long, phase: String) {
        mainHandler.post {
            try {
                channel.invokeMethod(
                    "onUpdateProgress",
                    mapOf(
                        "percent" to percent,
                        "receivedBytes" to received,
                        "totalBytes" to total,
                        "phase" to phase,
                    ),
                )
            } catch (_: Exception) {}
        }
    }

    private fun openConnectionFollowingRedirects(rawUrl: String): HttpURLConnection {
        var current = rawUrl
        for (hop in 0 until 5) {
            val conn = (URL(current).openConnection() as HttpURLConnection).apply {
                instanceFollowRedirects = false
                connectTimeout = 20000
                readTimeout = 45000
                setRequestProperty("Cache-Control", "no-cache")
            }
            val code = conn.responseCode
            if (code in 301..308) {
                val loc = conn.getHeaderField("Location")?.trim().orEmpty()
                conn.disconnect()
                if (loc.isEmpty()) throw IllegalStateException("Redirect location missing")
                current = URL(URL(current), loc).toString()
                continue
            }
            return conn
        }
        throw IllegalStateException("Too many redirects")
    }

    private fun downloadApk(url: String, expectedSha: String): Map<String, Any> {
        emitProgress(0, 0L, -1L, "downloading")
        val dir = File(activity.cacheDir, "updates").apply { mkdirs() }
        val part = File(dir, "gild-update.apk.part")
        val dest = File(dir, "gild-update.apk")
        if (part.exists()) part.delete()

        val conn = openConnectionFollowingRedirects(url)
        try {
            val code = conn.responseCode
            if (code !in 200..299) {
                return mapOf("ok" to false, "status" to "http_error", "error" to "다운로드 서버 응답 오류 (HTTP $code)")
            }
            val total = conn.contentLengthLong
            val headerSha = conn.getHeaderField("X-Content-Sha256")?.trim()?.lowercase().orEmpty()
            val wantSha = if (expectedSha.length == 64) expectedSha else if (headerSha.length == 64) headerSha else ""
            val digest = MessageDigest.getInstance("SHA-256")
            var received = 0L
            var lastEmitAt = 0L
            val buf = ByteArray(32768)
            var magicChecked = false

            conn.inputStream.use { input ->
                FileOutputStream(part).use { out ->
                    while (true) {
                        val n = input.read(buf)
                        if (n <= 0) break
                        if (!magicChecked) {
                            magicChecked = true
                            if (n < 4 || buf[0] != 0x50.toByte() || buf[1] != 0x4B.toByte()) {
                                throw IllegalStateException("올바른 APK 파일이 아닙니다.")
                            }
                        }
                        out.write(buf, 0, n)
                        digest.update(buf, 0, n)
                        received += n
                        val now = System.currentTimeMillis()
                        if (now - lastEmitAt >= 120L) {
                            lastEmitAt = now
                            val pct = if (total > 0) ((received * 100L) / total).toInt().coerceIn(0, 99) else 0
                            emitProgress(pct, received, total, "downloading")
                        }
                    }
                    out.flush()
                }
            }
            emitProgress(100, received, total, "verifying")
            val gotSha = digest.digest().joinToString("") { "%02x".format(it) }
            if (wantSha.isNotEmpty() && gotSha != wantSha) {
                part.delete()
                return mapOf("ok" to false, "status" to "checksum_mismatch", "error" to "APK 무결성 검증(SHA-256)에 실패했습니다.")
            }
            if (dest.exists()) dest.delete()
            if (!part.renameTo(dest)) {
                part.copyTo(dest, overwrite = true)
                part.delete()
            }
        } finally {
            conn.disconnect()
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            !activity.packageManager.canRequestPackageInstalls()
        ) {
            pendingApk = dest
            mainHandler.post {
                try {
                    onExternalAction?.invoke()
                    val permIntent = Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:${activity.packageName}"),
                    ).apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
                    activity.startActivity(permIntent)
                } catch (_: Exception) {}
            }
            return mapOf(
                "ok" to true,
                "status" to "needs_permission",
                "message" to "설정에서 '이 출처 허용'을 켜고 돌아오면 자동으로 설치됩니다.",
            )
        }

        var launched = false
        val latch = java.util.concurrent.CountDownLatch(1)
        mainHandler.post {
            launched = launchApkInstaller(dest)
            latch.countDown()
        }
        latch.await()
        return if (launched) {
            mapOf("ok" to true, "status" to "installing")
        } else {
            mapOf("ok" to false, "status" to "launch_failed", "error" to "Android 설치 화면을 열지 못했습니다.")
        }
    }

    private fun launchApkInstaller(apkFile: File): Boolean {
        return try {
            onExternalAction?.invoke()
            val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", apkFile)
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            activity.startActivity(intent)
            true
        } catch (_: Exception) {
            false
        }
    }

    fun dispose() {
        channel.setMethodCallHandler(null)
        try { executor.shutdownNow() } catch (_: Exception) {}
    }
}
