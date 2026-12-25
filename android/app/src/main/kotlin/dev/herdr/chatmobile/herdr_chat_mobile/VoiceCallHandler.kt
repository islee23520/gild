package dev.herdr.chatmobile.herdr_chat_mobile

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import java.util.Locale

class VoiceCallHandler(
    private val activity: Activity,
    messenger: BinaryMessenger,
) : MethodChannel.MethodCallHandler {
    companion object {
        const val CHANNEL = "herdr_chat_mobile/voice_call"
        const val REQ_AUDIO_PERM = 10042
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private val channel = MethodChannel(messenger, CHANNEL)
    private var recognizer: SpeechRecognizer? = null
    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private var pendingSpeak: Pair<String, String>? = null

    init {
        channel.setMethodCallHandler(this)
    }

    private fun hasAudioPermission(): Boolean =
        activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        when (call.method) {
            "requestPermission" -> {
                if (hasAudioPermission()) {
                    result.success(true)
                } else {
                    activity.requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQ_AUDIO_PERM)
                    result.success(false)
                }
            }
            "startListening" -> {
                val locale = call.argument<String>("locale") ?: "ko-KR"
                mainHandler.post { result.success(startStt(locale)) }
            }
            "stopListening" -> {
                mainHandler.post { stopStt(); result.success(null) }
            }
            "speak" -> {
                val text = call.argument<String>("text") ?: ""
                val locale = call.argument<String>("locale") ?: "ko-KR"
                mainHandler.post { result.success(speakText(text, locale)) }
            }
            "stopSpeaking" -> {
                mainHandler.post { tts?.stop(); result.success(null) }
            }
            else -> result.notImplemented()
        }
    }

    private fun startStt(locale: String): Boolean {
        if (!hasAudioPermission() || !SpeechRecognizer.isRecognitionAvailable(activity)) return false
        stopStt()
        val rec = SpeechRecognizer.createSpeechRecognizer(activity)
        recognizer = rec
        rec.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) {}
            override fun onBeginningOfSpeech() {}
            override fun onRmsChanged(rmsdB: Float) {}
            override fun onBufferReceived(buffer: ByteArray?) {}
            override fun onEndOfSpeech() {}
            override fun onEvent(eventType: Int, params: Bundle?) {}
            override fun onPartialResults(partialResults: Bundle?) {
                val txt = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
                if (txt.isNotBlank()) mainHandler.post { channel.invokeMethod("onPartial", mapOf("text" to txt)) }
            }
            override fun onResults(results: Bundle?) {
                val txt = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
                mainHandler.post { channel.invokeMethod("onFinal", mapOf("text" to txt)) }
            }
            override fun onError(error: Int) {
                val msg = when (error) {
                    SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> ""
                    SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "마이크 권한이 필요합니다"
                    else -> "음성 인식 재시도 중 ($error)"
                }
                mainHandler.post {
                    if (msg.isEmpty()) channel.invokeMethod("onFinal", mapOf("text" to ""))
                    else channel.invokeMethod("onError", mapOf("message" to msg))
                }
            }
        })
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, locale)
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
        }
        rec.startListening(intent)
        return true
    }

    private fun stopStt() {
        try { recognizer?.stopListening(); recognizer?.destroy() } catch (_: Exception) {}
        recognizer = null
    }

    private fun speakText(text: String, locale: String): Boolean {
        if (text.isBlank()) return false
        if (tts == null) {
            pendingSpeak = text to locale
            tts = TextToSpeech(activity) { status ->
                ttsReady = status == TextToSpeech.SUCCESS
                if (ttsReady) {
                    tts?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                        override fun onStart(utteranceId: String?) {}
                        override fun onDone(utteranceId: String?) { mainHandler.post { channel.invokeMethod("onSpeakDone", null) } }
                        @Deprecated("Deprecated in Java")
                        override fun onError(utteranceId: String?) { mainHandler.post { channel.invokeMethod("onSpeakDone", null) } }
                    })
                    pendingSpeak?.let { (t, l) -> pendingSpeak = null; speakNow(t, l) }
                }
            }
            return true
        }
        if (!ttsReady) { pendingSpeak = text to locale; return true }
        return speakNow(text, locale)
    }

    private fun speakNow(text: String, locale: String): Boolean {
        val engine = tts ?: return false
        engine.language = Locale.forLanguageTag(locale)
        return engine.speak(text, TextToSpeech.QUEUE_FLUSH, null, "gonow_voice_${System.currentTimeMillis()}") == TextToSpeech.SUCCESS
    }

    fun dispose() {
        stopStt()
        try { tts?.stop(); tts?.shutdown() } catch (_: Exception) {}
        tts = null
    }
}
