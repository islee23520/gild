package dev.herdr.chatmobile.herdr_chat_mobile

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.view.WindowManager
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
    private val audioManager = activity.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
    private var recognizer: SpeechRecognizer? = null
    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private var pendingSpeak: Pair<String, String>? = null
    private var pendingPermResult: MethodChannel.Result? = null
    private var speakerOn = true
    private var muted = false
    private var prevAudioMode = AudioManager.MODE_NORMAL

    init {
        channel.setMethodCallHandler(this)
    }

    private fun hasAudioPermission(): Boolean =
        activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    fun onRequestPermissionsResult(requestCode: Int, grantResults: IntArray): Boolean {
        if (requestCode != REQ_AUDIO_PERM) return false
        val granted = grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED
        pendingPermResult?.success(granted)
        pendingPermResult = null
        return true
    }

    private fun enterCallAudio() {
        try {
            audioManager?.let { am ->
                prevAudioMode = am.mode
                am.mode = AudioManager.MODE_IN_COMMUNICATION
                @Suppress("DEPRECATION")
                am.isSpeakerphoneOn = speakerOn
            }
            activity.window?.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        } catch (_: Exception) {}
    }

    private fun leaveCallAudio() {
        try {
            audioManager?.let { am ->
                @Suppress("DEPRECATION")
                am.isSpeakerphoneOn = false
                am.mode = prevAudioMode
            }
            activity.window?.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        } catch (_: Exception) {}
    }

    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        when (call.method) {
            "requestPermission" -> {
                if (hasAudioPermission()) {
                    result.success(true)
                } else {
                    pendingPermResult?.success(false)
                    pendingPermResult = result
                    activity.requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQ_AUDIO_PERM)
                }
            }
            "startListening" -> {
                val locale = call.argument<String>("locale") ?: "ko-KR"
                mainHandler.post {
                    enterCallAudio()
                    result.success(if (muted) true else startStt(locale))
                }
            }
            "stopListening" -> {
                mainHandler.post { stopStt(); result.success(null) }
            }
            "speak" -> {
                val text = call.argument<String>("text") ?: ""
                val locale = call.argument<String>("locale") ?: "ko-KR"
                mainHandler.post {
                    stopStt()
                    enterCallAudio()
                    result.success(speakText(text, locale))
                }
            }
            "stopSpeaking" -> {
                mainHandler.post { tts?.stop(); result.success(null) }
            }
            "setSpeaker" -> {
                speakerOn = call.argument<Boolean>("enabled") ?: true
                mainHandler.post {
                    try {
                        @Suppress("DEPRECATION")
                        audioManager?.isSpeakerphoneOn = speakerOn
                    } catch (_: Exception) {}
                    result.success(speakerOn)
                }
            }
            "setMuted" -> {
                muted = call.argument<Boolean>("muted") ?: false
                mainHandler.post {
                    if (muted) stopStt()
                    result.success(muted)
                }
            }
            "endSession" -> {
                mainHandler.post {
                    stopStt()
                    tts?.stop()
                    muted = false
                    leaveCallAudio()
                    result.success(null)
                }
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
                val silentRetry = error == SpeechRecognizer.ERROR_NO_MATCH ||
                    error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT ||
                    error == SpeechRecognizer.ERROR_CLIENT
                val msg = when (error) {
                    SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "마이크 권한이 필요합니다"
                    SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "음성 인식 네트워크 재연결 중"
                    else -> "음성 인식 재시도 중 ($error)"
                }
                mainHandler.post {
                    if (silentRetry) channel.invokeMethod("onFinal", mapOf("text" to ""))
                    else channel.invokeMethod("onError", mapOf("message" to msg))
                }
            }
        })
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, locale)
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 1400L)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 1200L)
        }
        rec.startListening(intent)
        return true
    }

    private fun stopStt() {
        recognizer?.let { r ->
            try { r.cancel(); r.destroy() } catch (_: Exception) {}
        }
        recognizer = null
    }

    private fun speakText(text: String, locale: String): Boolean {
        if (text.isBlank()) return false
        if (tts == null) {
            pendingSpeak = text to locale
            tts = TextToSpeech(activity.applicationContext) { status ->
                ttsReady = status == TextToSpeech.SUCCESS
                if (ttsReady) {
                    tts?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                        override fun onStart(utteranceId: String?) {}
                        override fun onDone(utteranceId: String?) {
                            mainHandler.post { channel.invokeMethod("onSpeakDone", null) }
                        }
                        @Deprecated("Deprecated in Java")
                        override fun onError(utteranceId: String?) {
                            mainHandler.post { channel.invokeMethod("onSpeakDone", null) }
                        }
                    })
                    pendingSpeak?.let { (pText, pLoc) ->
                        pendingSpeak = null
                        doSpeak(pText, pLoc)
                    }
                } else {
                    mainHandler.post { channel.invokeMethod("onSpeakDone", null) }
                }
            }
            return true
        }
        if (!ttsReady) {
            pendingSpeak = text to locale
            return true
        }
        return doSpeak(text, locale)
    }

    private fun doSpeak(text: String, locale: String): Boolean {
        val engine = tts ?: return false
        val loc = Locale.forLanguageTag(locale)
        engine.language = loc
        engine.setSpeechRate(1.04f)
        val res = engine.speak(text, TextToSpeech.QUEUE_FLUSH, null, "gonow-${System.currentTimeMillis()}")
        return res == TextToSpeech.SUCCESS
    }

    fun dispose() {
        stopStt()
        leaveCallAudio()
        try { tts?.stop(); tts?.shutdown() } catch (_: Exception) {}
        tts = null
        ttsReady = false
    }
}
