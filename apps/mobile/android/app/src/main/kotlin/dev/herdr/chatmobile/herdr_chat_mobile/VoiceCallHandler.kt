package dev.herdr.chatmobile.herdr_chat_mobile

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.AutomaticGainControl
import android.media.audiofx.NoiseSuppressor
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.Process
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
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.min
import kotlin.math.sqrt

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
    @Volatile
    private var muted = false
    @Volatile
    private var voiceFocus = true
    private var prevAudioMode = AudioManager.MODE_NORMAL
    private var audioFocusReq: AudioFocusRequest? = null

    private val liveRunning = AtomicBoolean(false)
    private val playbackEpoch = AtomicLong(0L)
    private val trackLock = Any()
    private var audioRecord: AudioRecord? = null
    private var audioTrack: AudioTrack? = null
    private var aec: AcousticEchoCanceler? = null
    private var ns: NoiseSuppressor? = null
    private var agc: AutomaticGainControl? = null
    private var captureThread: Thread? = null
    private var playbackExecutor: ExecutorService? = null
    private var liveOutputRate = 24000

    init {
        channel.setMethodCallHandler(this)
        VoiceCallForegroundService.onHangupRequested = {
            mainHandler.post {
                channel.invokeMethod("onHangupFromNotification", null)
            }
        }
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
                if (am.mode != AudioManager.MODE_IN_COMMUNICATION) {
                    prevAudioMode = am.mode
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    val attrs = AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build()
                    val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
                        .setAudioAttributes(attrs)
                        .setAcceptsDelayedFocusGain(false)
                        .build()
                    audioFocusReq = req
                    am.requestAudioFocus(req)
                }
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
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    audioFocusReq?.let { am.abandonAudioFocusRequest(it) }
                    audioFocusReq = null
                }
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
                    try { activity.window?.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) } catch (_: Exception) {}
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
                    if (muted && !liveRunning.get()) stopStt()
                    result.success(muted)
                }
            }
            "startLiveAudio" -> {
                val inputRate = call.argument<Int>("inputRate") ?: 16000
                val outputRate = call.argument<Int>("outputRate") ?: 24000
                val sessionLabel = call.argument<String>("sessionLabel") ?: ""
                voiceFocus = call.argument<Boolean>("voiceFocus") ?: voiceFocus
                mainHandler.post {
                    val ok = startLiveAudio(inputRate, outputRate)
                    if (ok) VoiceCallForegroundService.start(activity.applicationContext, sessionLabel)
                    result.success(ok)
                }
            }
            "setVoiceFocus" -> {
                voiceFocus = call.argument<Boolean>("enabled") ?: true
                mainHandler.post {
                    try { agc?.enabled = !voiceFocus } catch (_: Exception) {}
                    result.success(voiceFocus)
                }
            }
            "updateCallNotification" -> {
                val sessionLabel = call.argument<String>("sessionLabel") ?: ""
                mainHandler.post {
                    if (liveRunning.get()) VoiceCallForegroundService.updateLabel(activity.applicationContext, sessionLabel)
                    result.success(null)
                }
            }
            "showMicModePicker" -> {
                result.success(false)
            }
            "playPcmChunk" -> {
                val pcm = call.argument<ByteArray>("pcm")
                val sampleRate = call.argument<Int>("sampleRate") ?: liveOutputRate
                if (pcm == null || pcm.isEmpty()) {
                    result.success(false)
                } else {
                    result.success(playPcmChunk(pcm, sampleRate))
                }
            }
            "flushPlayback" -> {
                flushPlayback()
                result.success(null)
            }
            "stopLiveAudio" -> {
                mainHandler.post {
                    stopLiveAudio(leaveAudio = true)
                    VoiceCallForegroundService.stop(activity.applicationContext)
                    result.success(null)
                }
            }
            "endSession" -> {
                mainHandler.post {
                    stopLiveAudio(leaveAudio = false)
                    VoiceCallForegroundService.stop(activity.applicationContext)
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

    private fun startLiveAudio(inputRate: Int, outputRate: Int): Boolean {
        if (!hasAudioPermission()) return false
        stopStt()
        try { tts?.stop() } catch (_: Exception) {}
        stopLiveAudio(leaveAudio = false)
        enterCallAudio()

        val inRate = if (inputRate > 0) inputRate else 16000
        val outRate = if (outputRate > 0) outputRate else 24000
        liveOutputRate = outRate

        val minInBuf = AudioRecord.getMinBufferSize(
            inRate,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
        )
        if (minInBuf <= 0) return false
        val chunkBytes = maxOf(320, (inRate / 25) * 2)
        val inBufSize = maxOf(minInBuf * 2, chunkBytes * 4)

        @Suppress("MissingPermission")
        val rec = try {
            AudioRecord(
                MediaRecorder.AudioSource.VOICE_COMMUNICATION,
                inRate,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                inBufSize,
            )
        } catch (_: Exception) {
            return false
        }
        if (rec.state != AudioRecord.STATE_INITIALIZED) {
            try { rec.release() } catch (_: Exception) {}
            return false
        }

        val sessionId = rec.audioSessionId
        if (AcousticEchoCanceler.isAvailable()) {
            try {
                aec = AcousticEchoCanceler.create(sessionId)?.apply { enabled = true }
            } catch (_: Exception) {}
        }
        if (NoiseSuppressor.isAvailable()) {
            try {
                ns = NoiseSuppressor.create(sessionId)?.apply { enabled = true }
            } catch (_: Exception) {}
        }
        if (AutomaticGainControl.isAvailable()) {
            try {
                // Disable AGC during Voice Focus so distant TV/room voices aren't boosted.
                agc = AutomaticGainControl.create(sessionId)?.apply { enabled = !voiceFocus }
            } catch (_: Exception) {}
        }

        val minOutBuf = AudioTrack.getMinBufferSize(
            outRate,
            AudioFormat.CHANNEL_OUT_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
        )
        val outBufSize = maxOf(if (minOutBuf > 0) minOutBuf * 2 else 4096, 4800 * 2)
        val attrs = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build()
        val format = AudioFormat.Builder()
            .setSampleRate(outRate)
            .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
            .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
            .build()
        val track = try {
            AudioTrack(
                attrs,
                format,
                outBufSize,
                AudioTrack.MODE_STREAM,
                sessionId,
            )
        } catch (_: Exception) {
            releaseFx()
            try { rec.release() } catch (_: Exception) {}
            return false
        }
        if (track.state != AudioTrack.STATE_INITIALIZED) {
            try { track.release() } catch (_: Exception) {}
            releaseFx()
            try { rec.release() } catch (_: Exception) {}
            return false
        }

        audioRecord = rec
        synchronized(trackLock) {
            audioTrack = track
        }
        if (playbackExecutor == null || playbackExecutor?.isShutdown == true) {
            playbackExecutor = Executors.newSingleThreadExecutor { r ->
                Thread(r, "herdr-voice-play").apply { isDaemon = true }
            }
        }
        playbackEpoch.incrementAndGet()
        liveRunning.set(true)

        try {
            track.play()
            rec.startRecording()
        } catch (_: Exception) {
            stopLiveAudio(leaveAudio = true)
            return false
        }

        val worker = Thread({
            try {
                Process.setThreadPriority(Process.THREAD_PRIORITY_AUDIO)
            } catch (_: Exception) {}
            val buf = ByteArray(chunkBytes)
            while (liveRunning.get()) {
                val n = try {
                    rec.read(buf, 0, buf.size)
                } catch (_: Exception) {
                    -1
                }
                if (n < 0) break
                if (n == 0 || muted) continue

                val samples = n / 2
                var sumSq = 0.0
                var i = 0
                while (i + 1 < n) {
                    val lo = buf[i].toInt() and 0xFF
                    val hi = buf[i + 1].toInt()
                    val sample = ((hi shl 8) or lo).toShort().toDouble() / 32768.0
                    sumSq += sample * sample
                    i += 2
                }
                val rms = if (samples > 0) min(1.0, sqrt(sumSq / samples)) else 0.0
                val copy = buf.copyOf(n)
                mainHandler.post {
                    if (liveRunning.get() && !muted) {
                        channel.invokeMethod("onAudioChunk", mapOf("pcm" to copy, "rms" to rms))
                    }
                }
            }
        }, "herdr-voice-capture").apply {
            isDaemon = true
            start()
        }
        captureThread = worker
        return true
    }

    private fun playPcmChunk(pcm: ByteArray, sampleRate: Int): Boolean {
        if (!liveRunning.get()) return false
        val exec = playbackExecutor ?: return false
        val epoch = playbackEpoch.get()
        val copy = pcm.copyOf()
        try {
            exec.execute {
                if (!liveRunning.get() || playbackEpoch.get() != epoch) return@execute
                val track = synchronized(trackLock) { audioTrack } ?: return@execute
                try {
                    if (sampleRate > 0 && sampleRate != liveOutputRate) {
                        track.playbackRate = sampleRate
                        liveOutputRate = sampleRate
                    }
                    if (track.playState != AudioTrack.PLAYSTATE_PLAYING) {
                        track.play()
                    }
                    var offset = 0
                    while (offset < copy.size && liveRunning.get() && playbackEpoch.get() == epoch) {
                        val written = track.write(copy, offset, copy.size - offset)
                        if (written <= 0) break
                        offset += written
                    }
                } catch (_: Exception) {}
            }
            return true
        } catch (_: Exception) {
            return false
        }
    }

    private fun flushPlayback() {
        playbackEpoch.incrementAndGet()
        val track = synchronized(trackLock) { audioTrack } ?: return
        try {
            if (track.playState == AudioTrack.PLAYSTATE_PLAYING) {
                track.pause()
            }
            track.flush()
            if (liveRunning.get()) {
                track.play()
            }
        } catch (_: Exception) {}
    }

    private fun releaseFx() {
        try { aec?.enabled = false; aec?.release() } catch (_: Exception) {}
        aec = null
        try { ns?.enabled = false; ns?.release() } catch (_: Exception) {}
        ns = null
        try { agc?.enabled = false; agc?.release() } catch (_: Exception) {}
        agc = null
    }

    private fun stopLiveAudio(leaveAudio: Boolean) {
        liveRunning.set(false)
        playbackEpoch.incrementAndGet()

        val rec = audioRecord
        audioRecord = null
        try { rec?.stop() } catch (_: Exception) {}

        val thread = captureThread
        captureThread = null
        try { thread?.interrupt() } catch (_: Exception) {}
        try { thread?.join(150) } catch (_: Exception) {}

        try { rec?.release() } catch (_: Exception) {}
        releaseFx()

        val track = synchronized(trackLock) {
            val t = audioTrack
            audioTrack = null
            t
        }
        try {
            track?.pause()
            track?.flush()
            track?.stop()
            track?.release()
        } catch (_: Exception) {}

        if (leaveAudio) {
            leaveCallAudio()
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
        VoiceCallForegroundService.onHangupRequested = null
        VoiceCallForegroundService.stop(activity.applicationContext)
        stopLiveAudio(leaveAudio = false)
        try { playbackExecutor?.shutdownNow() } catch (_: Exception) {}
        playbackExecutor = null
        stopStt()
        leaveCallAudio()
        try { tts?.stop(); tts?.shutdown() } catch (_: Exception) {}
        tts = null
        ttsReady = false
    }
}
