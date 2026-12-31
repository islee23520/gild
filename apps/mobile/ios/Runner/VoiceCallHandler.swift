import AVFoundation
import CallKit
import Flutter
import Foundation
import MediaPlayer
import Speech
import UIKit

final class VoiceCallHandler: NSObject, AVSpeechSynthesizerDelegate, CXProviderDelegate {
  static let channelName = "herdr_chat_mobile/voice_call"
  private let channel: FlutterMethodChannel
  private let audioEngine = AVAudioEngine()
  private let synthesizer = AVSpeechSynthesizer()
  private var recognizer: SFSpeechRecognizer?
  private var recognitionRequest: SFSpeechAudioBufferRecognitionRequest?
  private var recognitionTask: SFSpeechRecognitionTask?
  private var silenceTimer: Timer?
  private var latestTranscript = ""
  private var speakerOn = false
  private var muted = false
  private var voiceFocus = true
  private var inCallSession = false
  private var bgTaskId: UIBackgroundTaskIdentifier = .invalid

  private let callController = CXCallController()
  private lazy var callProvider: CXProvider = {
    let config = CXProviderConfiguration()
    config.supportsVideo = false
    config.maximumCallGroups = 1
    config.maximumCallsPerCallGroup = 1
    config.supportedHandleTypes = [.generic]
    config.includesCallsInRecents = false
    let p = CXProvider(configuration: config)
    p.setDelegate(self, queue: .main)
    return p
  }()
  private var activeCallUuid: UUID?
  private var endingCallUuid: UUID?
  private var activeCallLabel = "Gild"
  private var remoteCommandsRegistered = false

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
    self.synthesizer.usesApplicationAudioSession = true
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
    unregisterRemoteCommands()
    endCallKitCall()
    updateProximitySensor(active: false)
    endBackgroundTaskIfNeeded()
  }

  private func registerRemoteCommands() {
    if remoteCommandsRegistered { return }
    remoteCommandsRegistered = true
    let center = MPRemoteCommandCenter.shared()
    center.stopCommand.isEnabled = true
    center.stopCommand.addTarget(self, action: #selector(handleRemoteHangupCommand(_:)))
    center.pauseCommand.isEnabled = true
    center.pauseCommand.addTarget(self, action: #selector(handleRemoteHangupCommand(_:)))
    center.togglePlayPauseCommand.isEnabled = true
    center.togglePlayPauseCommand.addTarget(self, action: #selector(handleRemoteHangupCommand(_:)))
  }

  private func unregisterRemoteCommands() {
    if !remoteCommandsRegistered { return }
    remoteCommandsRegistered = false
    let center = MPRemoteCommandCenter.shared()
    center.stopCommand.removeTarget(self)
    center.stopCommand.isEnabled = false
    center.pauseCommand.removeTarget(self)
    center.pauseCommand.isEnabled = false
    center.togglePlayPauseCommand.removeTarget(self)
    center.togglePlayPauseCommand.isEnabled = false
  }

  @objc private func handleRemoteHangupCommand(_ event: MPRemoteCommandEvent) -> MPRemoteCommandHandlerStatus {
    guard inCallSession || liveActive || activeCallUuid != nil else { return .noActionableNowPlayingItem }
    handleExternalHangup(reason: "bluetooth_remote_command")
    return .success
  }

  private func handleExternalHangup(reason: String) {
    DispatchQueue.main.async { [weak self] in
      guard let self = self else { return }
      let wasActive = self.inCallSession || self.liveActive || self.activeCallUuid != nil
      self.beginBackgroundTaskIfNeeded()
      self.inCallSession = false
      self.stopLiveAudio(deactivateSession: false)
      self.stopListening()
      self.synthesizer.stopSpeaking(at: .immediate)
      self.muted = false
      self.speakerOn = false
      self.unregisterRemoteCommands()
      self.endCallKitCall()
      self.updateProximitySensor(active: false)
      try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
      if wasActive {
        self.channel.invokeMethod("onHangupFromNotification", arguments: ["reason": reason])
      }
      DispatchQueue.main.asyncAfter(deadline: .now() + 2.0) { [weak self] in
        self?.endBackgroundTaskIfNeeded()
      }
    }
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

  private func updateProximitySensor(active: Bool) {
    DispatchQueue.main.async { [weak self] in
      guard let self = self else { return }
      UIDevice.current.isProximityMonitoringEnabled = active && !self.speakerOn
    }
  }

  private func startCallKitCall(label: String) {
    let clean = label.trimmingCharacters(in: .whitespacesAndNewlines)
    activeCallLabel = clean.isEmpty ? "Gild" : clean
    registerRemoteCommands()
    if let existing = activeCallUuid {
      let upd = CXCallUpdate()
      upd.localizedCallerName = activeCallLabel
      upd.hasVideo = false
      upd.supportsHolding = false
      upd.supportsDTMF = false
      upd.supportsGrouping = false
      upd.supportsUngrouping = false
      callProvider.reportCall(with: existing, updated: upd)
      return
    }
    let uuid = UUID()
    activeCallUuid = uuid
    endingCallUuid = nil
    let handle = CXHandle(type: .generic, value: activeCallLabel)
    let action = CXStartCallAction(call: uuid, handle: handle)
    action.isVideo = false
    action.contactIdentifier = activeCallLabel
    let tx = CXTransaction(action: action)
    callController.request(tx) { [weak self] error in
      DispatchQueue.main.async {
        guard let self = self else { return }
        if error != nil {
          if self.activeCallUuid == uuid { self.activeCallUuid = nil }
          self.configureAudioSession(preferredSampleRate: Double(self.liveOutputRate))
          return
        }
        let upd = CXCallUpdate()
        upd.remoteHandle = handle
        upd.localizedCallerName = self.activeCallLabel
        upd.hasVideo = false
        upd.supportsHolding = false
        upd.supportsDTMF = false
        upd.supportsGrouping = false
        upd.supportsUngrouping = false
        self.callProvider.reportCall(with: uuid, updated: upd)
        self.callProvider.reportOutgoingCall(with: uuid, startedConnectingAt: Date())
        self.callProvider.reportOutgoingCall(with: uuid, connectedAt: Date())
      }
    }
  }

  private func endCallKitCall() {
    guard let uuid = activeCallUuid else { return }
    activeCallUuid = nil
    endingCallUuid = uuid
    let action = CXEndCallAction(call: uuid)
    callController.request(CXTransaction(action: action)) { [weak self] error in
      if error != nil {
        self?.callProvider.reportCall(with: uuid, endedAt: Date(), reason: .remoteEnded)
      }
    }
  }

  func providerDidReset(_ provider: CXProvider) {
    let wasActive = activeCallUuid != nil || inCallSession || liveActive
    activeCallUuid = nil
    endingCallUuid = nil
    inCallSession = false
    unregisterRemoteCommands()
    stopLiveAudio(deactivateSession: true)
    stopListening()
    synthesizer.stopSpeaking(at: .immediate)
    updateProximitySensor(active: false)
    if wasActive {
      DispatchQueue.main.async { [weak self] in
        self?.channel.invokeMethod("onHangupFromNotification", arguments: ["reason": "callkit_reset"])
      }
    }
  }

  func provider(_ provider: CXProvider, perform action: CXStartCallAction) {
    configureAudioSession(preferredSampleRate: Double(liveOutputRate))
    action.fulfill()
  }

  func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
    let wasAppInitiated = (endingCallUuid == action.callUUID)
    if wasAppInitiated {
      endingCallUuid = nil
      action.fulfill()
      return
    }
    let wasActive = (activeCallUuid == action.callUUID) || inCallSession || liveActive
    if activeCallUuid == action.callUUID {
      activeCallUuid = nil
    }
    action.fulfill()
    if wasActive {
      handleExternalHangup(reason: "callkit_end")
    }
  }

  func provider(_ provider: CXProvider, perform action: CXSetMutedCallAction) {
    muted = action.isMuted
    if liveActive && muted {
      liveAccumLock.lock()
      livePcmAccum.removeAll(keepingCapacity: true)
      liveAccumLock.unlock()
    } else if !liveActive && muted {
      stopListening()
    }
    action.fulfill()
  }

  func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
    applyAudioRoute(on: audioSession, preferredSampleRate: Double(liveOutputRate))
    if liveActive, let engine = liveEngine, !engine.isRunning {
      try? engine.start()
      playerNode?.play()
    }
  }

  func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
    if liveActive, let engine = liveEngine, engine.isRunning {
      engine.pause()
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
        self.inCallSession = true
        self.updateProximitySensor(active: true)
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
        self.inCallSession = true
        self.updateProximitySensor(active: true)
        result(self.speak(text: text, locale: locale))
      }
    case "stopSpeaking":
      DispatchQueue.main.async { [weak self] in
        self?.synthesizer.stopSpeaking(at: .immediate)
        result(nil)
      }
    case "setSpeaker":
      let enabled = (args?["enabled"] as? Bool) ?? false
      DispatchQueue.main.async { [weak self] in
        guard let self = self else { result(enabled); return }
        self.speakerOn = enabled
        self.configureAudioSession(preferredSampleRate: self.liveActive ? Double(self.liveOutputRate) : nil)
        self.updateProximitySensor(active: self.liveActive || self.inCallSession)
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
      let sessionLabel = (args?["sessionLabel"] as? String) ?? "Gild"
      if let vf = args?["voiceFocus"] as? Bool { self.voiceFocus = vf }
      DispatchQueue.main.async { [weak self] in
        guard let self = self else { result(false); return }
        let ok = self.startLiveAudio(inputRate: inputRate, outputRate: outputRate, sessionLabel: sessionLabel)
        result(ok)
      }
    case "setVoiceFocus":
      let enabled = (args?["enabled"] as? Bool) ?? true
      DispatchQueue.main.async { [weak self] in
        self?.voiceFocus = enabled
        result(enabled)
      }
    case "startCallSession":
      let sessionLabel = (args?["sessionLabel"] as? String) ?? "Gild"
      DispatchQueue.main.async { [weak self] in
        guard let self = self else { result(false); return }
        self.inCallSession = true
        self.beginBackgroundTaskIfNeeded()
        self.configureAudioSession(preferredSampleRate: nil)
        self.startCallKitCall(label: sessionLabel)
        self.updateProximitySensor(active: true)
        result(true)
      }
    case "updateCallNotification":
      let sessionLabel = (args?["sessionLabel"] as? String) ?? ""
      DispatchQueue.main.async { [weak self] in
        guard let self = self, !sessionLabel.isEmpty, self.activeCallUuid != nil else {
          result(nil)
          return
        }
        self.startCallKitCall(label: sessionLabel)
        result(nil)
      }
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
        self?.inCallSession = false
        self?.stopLiveAudio(deactivateSession: false)
        self?.stopListening()
        self?.synthesizer.stopSpeaking(at: .immediate)
        self?.muted = false
        self?.speakerOn = false
        self?.unregisterRemoteCommands()
        self?.endCallKitCall()
        self?.updateProximitySensor(active: false)
        self?.endBackgroundTaskIfNeeded()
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

  private func applyAudioRoute(on session: AVAudioSession, preferredSampleRate: Double? = nil) {
    // Route as a genuine phone call (Receiver earpiece / Bluetooth HFP / wired headset).
    // Never default to loudspeaker or A2DP media output unless user explicitly toggles speakerOn.
    var opts: AVAudioSession.CategoryOptions = [.allowBluetooth]
    if speakerOn { opts.insert(.defaultToSpeaker) }
    try? session.setCategory(.playAndRecord, mode: .voiceChat, options: opts)
    if let rate = preferredSampleRate, rate > 0 {
      try? session.setPreferredSampleRate(rate)
      try? session.setPreferredIOBufferDuration(0.02)
    }
    try? session.setActive(true, options: .notifyOthersOnDeactivation)
    if speakerOn {
      try? session.overrideOutputAudioPort(.speaker)
    } else {
      try? session.overrideOutputAudioPort(.none)
    }
  }

  private func configureAudioSession(preferredSampleRate: Double? = nil) {
    applyAudioRoute(on: AVAudioSession.sharedInstance(), preferredSampleRate: preferredSampleRate)
  }

  private func startLiveAudio(inputRate: Int, outputRate: Int, sessionLabel: String = "Gild") -> Bool {
    stopListening()
    synthesizer.stopSpeaking(at: .immediate)
    stopLiveAudio(deactivateSession: false)

    let inRate = inputRate > 0 ? inputRate : 16000
    let outRate = outputRate > 0 ? outputRate : 24000
    liveOutputRate = outRate
    inCallSession = true
    configureAudioSession(preferredSampleRate: Double(outRate))
    if sessionLabel != "목소리 등록" {
      startCallKitCall(label: sessionLabel)
    }
    updateProximitySensor(active: true)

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
      inCallSession = false
      endCallKitCall()
      updateProximitySensor(active: false)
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
