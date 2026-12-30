import AVFoundation
import Flutter
import Foundation
import Speech
import UIKit

final class VoiceCallHandler: NSObject, AVSpeechSynthesizerDelegate {
  static let channelName = "herdr_chat_mobile/voice_call"
  private let channel: FlutterMethodChannel
  private let audioEngine = AVAudioEngine()
  private let synthesizer = AVSpeechSynthesizer()
  private var recognizer: SFSpeechRecognizer?
  private var recognitionRequest: SFSpeechAudioBufferRecognitionRequest?
  private var recognitionTask: SFSpeechRecognitionTask?
  private var silenceTimer: Timer?
  private var latestTranscript = ""
  private var speakerOn = true
  private var muted = false
  private var voiceFocus = true
  private var bgTaskId: UIBackgroundTaskIdentifier = .invalid

  private var liveEngine: AVAudioEngine?
  private var playerNode: AVAudioPlayerNode?
  private var livePlayFormat: AVAudioFormat?
  private var liveOutputRate: Int = 24000
  private var liveActive = false
  private var livePcmAccum = Data()
  private let liveAccumLock = NSLock()

  init(messenger: FlutterBinaryMessenger) {
    self.channel = FlutterMethodChannel(name: Self.channelName, binaryMessenger: messenger)
    super.init()
    self.synthesizer.delegate = self
    self.channel.setMethodCallHandler { [weak self] call, result in
      self?.handle(call, result: result)
    }
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(handleAudioInterruption(_:)),
      name: AVAudioSession.interruptionNotification,
      object: nil
    )
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(handleAudioRouteChange(_:)),
      name: AVAudioSession.routeChangeNotification,
      object: nil
    )
  }

  deinit {
    NotificationCenter.default.removeObserver(self)
    endBackgroundTaskIfNeeded()
  }

  private func beginBackgroundTaskIfNeeded() {
    if bgTaskId != .invalid { return }
    bgTaskId = UIApplication.shared.beginBackgroundTask(withName: "GildVoiceCall") { [weak self] in
      self?.endBackgroundTaskIfNeeded()
    }
  }

  private func endBackgroundTaskIfNeeded() {
    if bgTaskId != .invalid {
      UIApplication.shared.endBackgroundTask(bgTaskId)
      bgTaskId = .invalid
    }
  }

  @objc private func handleAudioInterruption(_ note: Notification) {
    guard liveActive,
          let info = note.userInfo,
          let rawType = info[AVAudioSessionInterruptionTypeKey] as? UInt,
          let type = AVAudioSession.InterruptionType(rawValue: rawType) else {
      return
    }
    if type == .ended {
      DispatchQueue.main.async { [weak self] in
        guard let self = self, self.liveActive else { return }
        self.configureAudioSession(preferredSampleRate: Double(self.liveOutputRate))
        if let engine = self.liveEngine, !engine.isRunning {
          try? engine.start()
          self.playerNode?.play()
        }
      }
    }
  }

  @objc private func handleAudioRouteChange(_ note: Notification) {
    guard liveActive else { return }
    DispatchQueue.main.async { [weak self] in
      guard let self = self, self.liveActive else { return }
      if let engine = self.liveEngine, !engine.isRunning {
        self.configureAudioSession(preferredSampleRate: Double(self.liveOutputRate))
        try? engine.start()
        self.playerNode?.play()
      }
    }
  }

  private func handle(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
    let args = call.arguments as? [String: Any]
    switch call.method {
    case "requestPermission":
      let micOnly = (args?["micOnly"] as? Bool) ?? false
      requestPermissions(micOnly: micOnly, result: result)
    case "startListening":
      let locale = (args?["locale"] as? String) ?? "ko-KR"
      DispatchQueue.main.async { [weak self] in
        guard let self = self else { result(false); return }
        if self.muted { result(true); return }
        result(self.startListening(locale: locale))
      }
    case "stopListening":
      DispatchQueue.main.async { [weak self] in
        self?.stopListening()
        result(nil)
      }
    case "speak":
      let text = (args?["text"] as? String) ?? ""
      let locale = (args?["locale"] as? String) ?? "ko-KR"
      DispatchQueue.main.async { [weak self] in
        guard let self = self else { result(false); return }
        result(self.speak(text: text, locale: locale))
      }
    case "stopSpeaking":
      DispatchQueue.main.async { [weak self] in
        self?.synthesizer.stopSpeaking(at: .immediate)
        result(nil)
      }
    case "setSpeaker":
      let enabled = (args?["enabled"] as? Bool) ?? true
      DispatchQueue.main.async { [weak self] in
        self?.speakerOn = enabled
        self?.configureAudioSession()
        result(enabled)
      }
    case "setMuted":
      let next = (args?["muted"] as? Bool) ?? false
      DispatchQueue.main.async { [weak self] in
        guard let self = self else { result(next); return }
        self.muted = next
        if self.liveActive {
          if next {
            self.liveAccumLock.lock()
            self.livePcmAccum.removeAll(keepingCapacity: true)
            self.liveAccumLock.unlock()
          }
        } else if next {
          self.stopListening()
        }
        result(next)
      }
    case "startLiveAudio":
      let inputRate = (args?["inputRate"] as? Int) ?? 16000
      let outputRate = (args?["outputRate"] as? Int) ?? 24000
      if let vf = args?["voiceFocus"] as? Bool { self.voiceFocus = vf }
      DispatchQueue.main.async { [weak self] in
        guard let self = self else { result(false); return }
        result(self.startLiveAudio(inputRate: inputRate, outputRate: outputRate))
      }
    case "setVoiceFocus":
      let enabled = (args?["enabled"] as? Bool) ?? true
      DispatchQueue.main.async { [weak self] in
        self?.voiceFocus = enabled
        result(enabled)
      }
    case "updateCallNotification":
      result(nil)
    case "showMicModePicker":
      DispatchQueue.main.async {
        if #available(iOS 15.0, *) {
          AVCaptureDevice.showSystemUserInterface(.microphoneModes)
          result(true)
        } else {
          result(false)
        }
      }
    case "playPcmChunk":
      let pcm = args?["pcm"] as? FlutterStandardTypedData
      let sampleRate = (args?["sampleRate"] as? Int) ?? 24000
      DispatchQueue.main.async { [weak self] in
        guard let self = self, let pcm = pcm else { result(false); return }
        result(self.playPcmChunk(pcm: pcm, sampleRate: sampleRate))
      }
    case "flushPlayback":
      DispatchQueue.main.async { [weak self] in
        self?.flushPlayback()
        result(nil)
      }
    case "stopLiveAudio":
      DispatchQueue.main.async { [weak self] in
        self?.stopLiveAudio(deactivateSession: true)
        result(nil)
      }
    case "endSession":
      DispatchQueue.main.async { [weak self] in
        self?.stopLiveAudio(deactivateSession: false)
        self?.stopListening()
        self?.synthesizer.stopSpeaking(at: .immediate)
        self?.muted = false
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        result(nil)
      }
    default:
      result(FlutterMethodNotImplemented)
    }
  }

  private func requestPermissions(micOnly: Bool = false, result: @escaping FlutterResult) {
    AVAudioSession.sharedInstance().requestRecordPermission { micGranted in
      guard micGranted else {
        DispatchQueue.main.async { result(false) }
        return
      }
      if micOnly {
        DispatchQueue.main.async { result(true) }
        return
      }
      SFSpeechRecognizer.requestAuthorization { authStatus in
        DispatchQueue.main.async {
          result(authStatus == .authorized)
        }
      }
    }
  }

  private func configureAudioSession(preferredSampleRate: Double? = nil) {
    let session = AVAudioSession.sharedInstance()
    var opts: AVAudioSession.CategoryOptions = [.allowBluetooth, .allowBluetoothA2DP]
    if speakerOn { opts.insert(.defaultToSpeaker) }
    try? session.setCategory(.playAndRecord, mode: .voiceChat, options: opts)
    if let rate = preferredSampleRate, rate > 0 {
      try? session.setPreferredSampleRate(rate)
      try? session.setPreferredIOBufferDuration(0.02)
    }
    try? session.setActive(true, options: .notifyOthersOnDeactivation)
    try? session.overrideOutputAudioPort(speakerOn ? .speaker : .none)
  }

  private func startLiveAudio(inputRate: Int, outputRate: Int) -> Bool {
    stopListening()
    synthesizer.stopSpeaking(at: .immediate)
    stopLiveAudio(deactivateSession: false)

    let inRate = inputRate > 0 ? inputRate : 16000
    let outRate = outputRate > 0 ? outputRate : 24000
    liveOutputRate = outRate
    configureAudioSession(preferredSampleRate: Double(outRate))

    let engine = AVAudioEngine()
    let player = AVAudioPlayerNode()
    let inputNode = engine.inputNode

    do {
      try inputNode.setVoiceProcessingEnabled(true)
    } catch {}

    guard let playFmt = AVAudioFormat(
      commonFormat: .pcmFormatFloat32,
      sampleRate: Double(outRate),
      channels: 1,
      interleaved: false
    ) else {
      return false
    }

    engine.attach(player)
    engine.connect(player, to: engine.mainMixerNode, format: playFmt)

    let hwFormat = inputNode.outputFormat(forBus: 0)
    guard hwFormat.sampleRate > 0, hwFormat.channelCount > 0,
          let targetFormat = AVAudioFormat(
            commonFormat: .pcmFormatInt16,
            sampleRate: Double(inRate),
            channels: 1,
            interleaved: true
          ),
          let converter = AVAudioConverter(from: hwFormat, to: targetFormat) else {
      try? inputNode.setVoiceProcessingEnabled(false)
      return false
    }

    let frameChunkBytes = max(320, (inRate / 25) * 2)
    liveAccumLock.lock()
    livePcmAccum.removeAll(keepingCapacity: true)
    liveAccumLock.unlock()

    inputNode.removeTap(onBus: 0)
    inputNode.installTap(onBus: 0, bufferSize: 1024, format: hwFormat) { [weak self] buffer, _ in
      guard let self = self, self.liveActive, !self.muted else { return }
      let ratio = targetFormat.sampleRate / hwFormat.sampleRate
      let outCapacity = AVAudioFrameCount(ceil(Double(buffer.frameLength) * ratio)) + 16
      guard outCapacity > 0,
            let outBuf = AVAudioPCMBuffer(pcmFormat: targetFormat, frameCapacity: outCapacity) else {
        return
      }
      var provided = false
      var convError: NSError?
      let status = converter.convert(to: outBuf, error: &convError) { _, outStatus in
        if provided {
          outStatus.pointee = .noDataNow
          return nil
        }
        provided = true
        outStatus.pointee = .haveData
        return buffer
      }
      if status == .error || convError != nil || outBuf.frameLength == 0 { return }
      guard let ch0 = outBuf.int16ChannelData?.pointee else { return }

      var chunksToSend: [Data] = []
      self.liveAccumLock.lock()
      self.livePcmAccum.append(UnsafeBufferPointer(start: ch0, count: Int(outBuf.frameLength)))
      while self.livePcmAccum.count >= frameChunkBytes {
        let slice = Data(self.livePcmAccum.prefix(frameChunkBytes))
        self.livePcmAccum.removeFirst(frameChunkBytes)
        chunksToSend.append(slice)
      }
      self.liveAccumLock.unlock()

      for chunk in chunksToSend {
        let rms = Self.computePcm16Rms(chunk)
        DispatchQueue.main.async { [weak self] in
          guard let self = self, self.liveActive, !self.muted else { return }
          self.channel.invokeMethod("onAudioChunk", arguments: [
            "pcm": FlutterStandardTypedData(bytes: chunk),
            "rms": rms,
          ])
        }
      }
    }

    liveEngine = engine
    playerNode = player
    livePlayFormat = playFmt
    liveActive = true
    beginBackgroundTaskIfNeeded()
    engine.prepare()
    do {
      try engine.start()
      player.play()
    } catch {
      stopLiveAudio(deactivateSession: false)
      return false
    }
    return true
  }

  private static func computePcm16Rms(_ data: Data) -> Double {
    let sampleCount = data.count / 2
    guard sampleCount > 0 else { return 0.0 }
    var sumSq: Double = 0.0
    data.withUnsafeBytes { raw in
      let bytes = raw.bindMemory(to: UInt8.self)
      var i = 0
      while i + 1 < data.count {
        let sample = Int16(bitPattern: UInt16(bytes[i]) | (UInt16(bytes[i + 1]) << 8))
        let norm = Double(sample) / 32768.0
        sumSq += norm * norm
        i += 2
      }
    }
    return min(1.0, max(0.0, sqrt(sumSq / Double(sampleCount))))
  }

  private func playPcmChunk(pcm: FlutterStandardTypedData, sampleRate: Int) -> Bool {
    guard liveActive,
          let engine = liveEngine,
          let player = playerNode,
          let playFmt = livePlayFormat else {
      return false
    }
    let rawData = pcm.data
    let inSamples = rawData.count / 2
    guard inSamples > 0 else { return true }

    let srcRate = sampleRate > 0 ? sampleRate : liveOutputRate
    let dstRate = Int(playFmt.sampleRate)
    let outSamples: Int
    if srcRate == dstRate {
      outSamples = inSamples
    } else {
      outSamples = max(1, Int(round(Double(inSamples) * Double(dstRate) / Double(srcRate))))
    }

    guard let buf = AVAudioPCMBuffer(pcmFormat: playFmt, frameCapacity: AVAudioFrameCount(outSamples)),
          let dst = buf.floatChannelData?[0] else {
      return false
    }
    buf.frameLength = AVAudioFrameCount(outSamples)

    rawData.withUnsafeBytes { raw in
      let bytes = raw.bindMemory(to: UInt8.self)
      if srcRate == dstRate {
        for i in 0..<inSamples {
          let lo = UInt16(bytes[i * 2])
          let hi = UInt16(bytes[i * 2 + 1]) << 8
          let s = Int16(bitPattern: lo | hi)
          dst[i] = Float(s) / 32768.0
        }
      } else {
        let step = Double(inSamples - 1) / Double(max(1, outSamples - 1))
        for i in 0..<outSamples {
          let pos = Double(i) * step
          let idx0 = min(inSamples - 1, Int(pos))
          let idx1 = min(inSamples - 1, idx0 + 1)
          let frac = Float(pos - Double(idx0))
          let s0 = Float(Int16(bitPattern: UInt16(bytes[idx0 * 2]) | (UInt16(bytes[idx0 * 2 + 1]) << 8))) / 32768.0
          let s1 = Float(Int16(bitPattern: UInt16(bytes[idx1 * 2]) | (UInt16(bytes[idx1 * 2 + 1]) << 8))) / 32768.0
          dst[i] = s0 + (s1 - s0) * frac
        }
      }
    }

    if !engine.isRunning {
      try? engine.start()
    }
    player.scheduleBuffer(buf, completionHandler: nil)
    if !player.isPlaying {
      player.play()
    }
    return true
  }

  private func flushPlayback() {
    guard let player = playerNode else { return }
    player.stop()
    player.reset()
    if let engine = liveEngine, engine.isRunning {
      player.play()
    }
  }

  private func stopLiveAudio(deactivateSession: Bool) {
    liveActive = false
    liveAccumLock.lock()
    livePcmAccum.removeAll(keepingCapacity: false)
    liveAccumLock.unlock()

    playerNode?.stop()
    playerNode?.reset()
    if let engine = liveEngine {
      engine.inputNode.removeTap(onBus: 0)
      if engine.isRunning {
        engine.stop()
      }
      if let player = playerNode {
        engine.detach(player)
      }
      try? engine.inputNode.setVoiceProcessingEnabled(false)
      engine.reset()
    }
    playerNode = nil
    liveEngine = nil
    livePlayFormat = nil
    if deactivateSession {
      endBackgroundTaskIfNeeded()
      try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
  }

  private func startListening(locale: String) -> Bool {
    stopListening()
    configureAudioSession()
    let rec = SFSpeechRecognizer(locale: Locale(identifier: locale)) ?? SFSpeechRecognizer()
    guard let speechRec = rec, speechRec.isAvailable else { return false }
    recognizer = speechRec
    let req = SFSpeechAudioBufferRecognitionRequest()
    req.shouldReportPartialResults = true
    recognitionRequest = req
    latestTranscript = ""

    let inputNode = audioEngine.inputNode
    let format = inputNode.outputFormat(forBus: 0)
    inputNode.removeTap(onBus: 0)
    inputNode.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak req] buffer, _ in
      req?.append(buffer)
    }
    audioEngine.prepare()
    do {
      try audioEngine.start()
    } catch {
      stopListening()
      return false
    }

    recognitionTask = speechRec.recognitionTask(with: req) { [weak self] speechResult, error in
      guard let self = self else { return }
      if let res = speechResult {
        let text = res.bestTranscription.formattedString.trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.isEmpty {
          self.latestTranscript = text
          DispatchQueue.main.async {
            self.channel.invokeMethod("onPartial", arguments: ["text": text])
            self.scheduleSilenceFinalize()
          }
        }
        if res.isFinal {
          let finalText = self.latestTranscript
          self.stopListening()
          DispatchQueue.main.async {
            self.channel.invokeMethod("onFinal", arguments: ["text": finalText])
          }
        }
      } else if let err = error {
        let fallback = self.latestTranscript
        self.stopListening()
        DispatchQueue.main.async {
          if !fallback.isEmpty {
            self.channel.invokeMethod("onFinal", arguments: ["text": fallback])
          } else {
            self.channel.invokeMethod("onError", arguments: ["message": err.localizedDescription])
          }
        }
      }
    }
    return true
  }

  private func scheduleSilenceFinalize() {
    silenceTimer?.invalidate()
    silenceTimer = Timer.scheduledTimer(withTimeInterval: 1.35, repeats: false) { [weak self] _ in
      guard let self = self else { return }
      let text = self.latestTranscript
      self.stopListening()
      self.channel.invokeMethod("onFinal", arguments: ["text": text])
    }
  }

  private func stopListening() {
    silenceTimer?.invalidate()
    silenceTimer = nil
    if audioEngine.isRunning {
      audioEngine.stop()
      audioEngine.inputNode.removeTap(onBus: 0)
    }
    recognitionRequest?.endAudio()
    recognitionRequest = nil
    recognitionTask?.cancel()
    recognitionTask = nil
    latestTranscript = ""
  }

  private func speak(text: String, locale: String) -> Bool {
    let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !clean.isEmpty else { return false }
    stopListening()
    configureAudioSession()
    synthesizer.stopSpeaking(at: .immediate)
    let utt = AVSpeechUtterance(string: clean)
    utt.voice = AVSpeechSynthesisVoice(language: locale) ?? AVSpeechSynthesisVoice(language: "ko-KR")
    utt.rate = AVSpeechUtteranceDefaultSpeechRate * 1.04
    synthesizer.speak(utt)
    return true
  }

  func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
    DispatchQueue.main.async { [weak self] in
      self?.channel.invokeMethod("onSpeakDone", arguments: nil)
    }
  }

  func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {}
}
