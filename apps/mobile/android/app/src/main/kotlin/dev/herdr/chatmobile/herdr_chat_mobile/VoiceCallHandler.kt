package dev.herdr.chatmobile.herdr_chat_mobile

import android.Manifest
import android.app.Activity
import android.bluetooth.BluetoothHeadset
import android.bluetooth.BluetoothProfile
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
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
import android.os.PowerManager
import android.os.Process
import android.os.SystemClock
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
    private val powerManager = activity.getSystemService(Context.POWER_SERVICE) as? PowerManager
    private var proximityWakeLock: PowerManager.WakeLock? = null
    private var recognizer: SpeechRecognizer? = null
    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private var pendingSpeak: Pair<String, String>? = null
    private var pendingPermResult: MethodChannel.Result? = null
    private var speakerOn = false
    private var inCallAudio = false
    @Volatile
    private var muted = false
    @Volatile
    private var voiceFocus = true
    private var prevAudioMode = AudioManager.MODE_NORMAL
    private var audioFocusReq: AudioFocusRequest? = null
    private var btReceiverRegistered = false
    @Volatile
    private var btScoWasConnected = false
    @Volatile
    private var lastRouteChangeByAppMs = 0L

    private val audioFocusListener = AudioManager.OnAudioFocusChangeListener { focusChange ->
        if (focusChange == AudioManager.AUDIOFOCUS_LOSS && (inCallAudio || liveRunning.get())) {
            handleExternalHangup("audio_focus_loss")
        }
    }

    private val btCallReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (!inCallAudio && !liveRunning.get()) return
            when (intent?.action) {
                AudioManager.ACTION_SCO_AUDIO_STATE_UPDATED -> {
                    val state = intent.getIntExtra(
                        AudioManager.EXTRA_SCO_AUDIO_STATE,
                        AudioManager.SCO_AUDIO_STATE_ERROR,
                    )
                    if (state == AudioManager.SCO_AUDIO_STATE_CONNECTED) {
                        btScoWasConnected = true
                    } else if (state == AudioManager.SCO_AUDIO_STATE_DISCONNECTED && btScoWasConnected) {
                        btScoWasConnected = false
                        val elapsed = SystemClock.elapsedRealtime() - lastRouteChangeByAppMs
                        // If app did not just toggle speaker and BT SCO dropped mid-call while a BT device
                        // is still paired/connected, treat it as an external headset HFP hangup (AT+CHUP).
                        if (!speakerOn && elapsed > 2000L && isBluetoothCommunicationAvailable()) {
                            handleExternalHangup("bluetooth_sco_hangup")
                        }
                    }
                }
                BluetoothHeadset.ACTION_AUDIO_STATE_CHANGED -> {
                    val state = intent.getIntExtra(BluetoothProfile.EXTRA_STATE, -1)
                    if (state == BluetoothHeadset.STATE_AUDIO_CONNECTED) {
                        btScoWasConnected = true
                    } else if (state == BluetoothHeadset.STATE_AUDIO_DISCONNECTED && btScoWasConnected) {
                        btScoWasConnected = false
                        val elapsed = SystemClock.elapsedRealtime() - lastRouteChangeByAppMs
                        if (!speakerOn && elapsed > 2000L && isBluetoothCommunicationAvailable()) {
                            handleExternalHangup("bluetooth_hfp_hangup")
                        }
                    }
                }
            }
        }
    }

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
        VoiceCallForegroundService.onHangupRequested = { reason ->
            handleExternalHangup(reason)
        }
    }

    private fun isBluetoothCommunicationAvailable(): Boolean {
        val am = audioManager ?: return false
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                am.availableCommunicationDevices.any {
                    it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
                        it.type == AudioDeviceInfo.TYPE_BLE_HEADSET
                }
            } else {
                am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
                    .any { it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO }
            }
        } catch (_: Exception) {
            false
        }
    }

    private fun registerBtReceiver() {
        if (btReceiverRegistered) return
        try {
            val filter = IntentFilter().apply {
                addAction(AudioManager.ACTION_SCO_AUDIO_STATE_UPDATED)
                addAction(BluetoothHeadset.ACTION_AUDIO_STATE_CHANGED)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                activity.applicationContext.registerReceiver(btCallReceiver, filter, Context.RECEIVER_EXPORTED)
            } else {
                @Suppress("DEPRECATION")
                activity.applicationContext.registerReceiver(btCallReceiver, filter)
            }
            btReceiverRegistered = true
        } catch (_: Exception) {}
    }

    private fun unregisterBtReceiver() {
        if (!btReceiverRegistered) return
        try {
            activity.applicationContext.unregisterReceiver(btCallReceiver)
        } catch (_: Exception) {}
        btReceiverRegistered = false
        btScoWasConnected = false
    }

    private fun handleExternalHangup(reason: String) {
        mainHandler.post {
            val wasActive = inCallAudio || liveRunning.get()
            stopLiveAudio(leaveAudio = false)
            stopStt()
            try { tts?.stop() } catch (_: Exception) {}
            muted = false
            speakerOn = false
            leaveCallAudio()
            VoiceCallForegroundService.stop(activity.applicationContext)
            if (wasActive) {
                channel.invokeMethod("onHangupFromNotification", mapOf("reason" to reason))
            }
        }
    }

    private fun hasAudioPermission(): Boolean =
        activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    private fun hasNotificationPermission(): Boolean =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
            activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    fun onRequestPermissionsResult(requestCode: Int, grantResults: IntArray): Boolean {
        if (requestCode != REQ_AUDIO_PERM) return false
        pendingPermResult?.success(hasAudioPermission())
        pendingPermResult = null
        return true
    }

    private fun applyCallAudioRoute(am: AudioManager) {
        lastRouteChangeByAppMs = SystemClock.elapsedRealtime()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val devices = try { am.availableCommunicationDevices } catch (_: Exception) { emptyList() }
            val chosen: AudioDeviceInfo? = if (speakerOn) {
                devices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
            } else {
                // Real phone call routing: prefer BT/BLE/wired headset, otherwise built-in earpiece (수화기).
                devices.firstOrNull {
                    it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
                        it.type == AudioDeviceInfo.TYPE_BLE_HEADSET ||
                        it.type == AudioDeviceInfo.TYPE_WIRED_HEADSET ||
                        it.type == AudioDeviceInfo.TYPE_USB_HEADSET ||
                        it.type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES
                } ?: devices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE }
            }
            if (chosen != null) {
                try { am.setCommunicationDevice(chosen) } catch (_: Exception) {}
            } else if (!speakerOn) {
                try { am.clearCommunicationDevice() } catch (_: Exception) {}
            }
        } else {
            @Suppress("DEPRECATION")
            run {
                if (speakerOn) {
                    if (am.isBluetoothScoOn) {
                        am.stopBluetoothSco()
                        am.isBluetoothScoOn = false
                    }
                    am.isSpeakerphoneOn = true
                } else {
                    am.isSpeakerphoneOn = false
                    val hasBt = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
                        .any { it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO }
                    if (hasBt) {
                        try {
                            am.startBluetoothSco()
                            am.isBluetoothScoOn = true
                        } catch (_: Exception) {}
                    }
                }
            }
        }
    }

    private fun updateProximityLock(active: Boolean) {
        try {
            if (active && !speakerOn) {
                if (proximityWakeLock == null) {
                    val pm = powerManager ?: return
                    if (pm.isWakeLockLevelSupported(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK)) {
                        proximityWakeLock = pm.newWakeLock(
                            PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK,
                            "gild:voice_call_proximity",
                        ).apply { setReferenceCounted(false) }
                    }
                }
                if (proximityWakeLock?.isHeld != true) {
                    proximityWakeLock?.acquire(4 * 60 * 60 * 1000L)
                }
            } else {
                if (proximityWakeLock?.isHeld == true) {
                    proximityWakeLock?.release(PowerManager.RELEASE_FLAG_WAIT_FOR_NO_PROXIMITY)
                }
            }
        } catch (_: Exception) {}
    }

    private fun enterCallAudio() {
        try {
            inCallAudio = true
            registerBtReceiver()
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
                        .setOnAudioFocusChangeListener(audioFocusListener, mainHandler)
                        .setAcceptsDelayedFocusGain(false)
                        .build()
                    audioFocusReq = req
                    am.requestAudioFocus(req)
                }
                am.mode = AudioManager.MODE_IN_COMMUNICATION
                applyCallAudioRoute(am)
            }
            activity.volumeControlStream = AudioManager.STREAM_VOICE_CALL
            updateProximityLock(active = true)
            activity.window?.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        } catch (_: Exception) {}
    }

    private fun leaveCallAudio() {
        try {
            inCallAudio = false
            unregisterBtReceiver()
            updateProximityLock(active = false)
            audioManager?.let { am ->
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    audioFocusReq?.let { am.abandonAudioFocusRequest(it) }
                    audioFocusReq = null
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    try { am.clearCommunicationDevice() } catch (_: Exception) {}
                } else {
                    @Suppress("DEPRECATION")
                    run {
                        if (am.isBluetoothScoOn) {
                            am.stopBluetoothSco()
                            am.isBluetoothScoOn = false
                        }
                        am.isSpeakerphoneOn = false
                    }
                }
                am.mode = prevAudioMode
            }
            activity.volumeControlStream = AudioManager.USE_DEFAULT_STREAM_TYPE
            activity.window?.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        } catch (_: Exception) {}
    }

    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        when (call.method) {
            "requestPermission" -> {
                val needed = mutableListOf<String>()
                if (!hasAudioPermission()) needed.add(Manifest.permission.RECORD_AUDIO)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && !hasNotificationPermission()) {
                    needed.add(Manifest.permission.POST_NOTIFICATIONS)
                }
                if (needed.isEmpty()) {
                    result.success(true)
                } else {
                    pendingPermResult?.success(false)
                    pendingPermResult = result
                    activity.requestPermissions(needed.toTypedArray(), REQ_AUDIO_PERM)
                }
            }
            "startCallSession" -> {
                val sessionLabel = call.argument<String>("sessionLabel") ?: ""
                mainHandler.post {
                    enterCallAudio()
                    VoiceCallForegroundService.start(activity.applicationContext, sessionLabel)
                    result.success(true)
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
                speakerOn = call.argument<Boolean>("enabled") ?: false
                mainHandler.post {
                    try {
                        audioManager?.let { am ->
                            if (inCallAudio || liveRunning.get()) {
                                am.mode = AudioManager.MODE_IN_COMMUNICATION
                                applyCallAudioRoute(am)
                            }
                        }
                        updateProximityLock(active = inCallAudio || liveRunning.get())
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
                    if (liveRunning.get() || inCallAudio) {
                        VoiceCallForegroundService.updateLabel(activity.applicationContext, sessionLabel)
                    }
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
                    speakerOn = false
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
        val attrs = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build()
        engine.setAudioAttributes(attrs)
        val params = Bundle().apply {
            putInt(TextToSpeech.Engine.KEY_PARAM_STREAM, AudioManager.STREAM_VOICE_CALL)
        }
        val res = engine.speak(text, TextToSpeech.QUEUE_FLUSH, params, "gonow-${System.currentTimeMillis()}")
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
