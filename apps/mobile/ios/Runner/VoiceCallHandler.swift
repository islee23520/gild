import AVFoundation
import Flutter
import Foundation
import Speech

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

  init(messenger: FlutterBinaryMessenger) {
    self.channel = FlutterMethodChannel(name: Self.channelName, binaryMessenger: messenger)
    super.init()
    self.synthesizer.delegate = self
    self.channel.setMethodCallHandler { [weak self] call, result in
      self?.handle(call, result: result)
    }
  }

  private func handle(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
    let args = call.arguments as? [String: Any]
    switch call.method {
    case "requestPermission":
      requestPermissions(result: result)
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
        self?.muted = next
        if next { self?.stopListening() }
        result(next)
      }
    case "endSession":
      DispatchQueue.main.async { [weak self] in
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

  private func requestPermissions(result: @escaping FlutterResult) {
    AVAudioSession.sharedInstance().requestRecordPermission { micGranted in
      guard micGranted else {
        DispatchQueue.main.async { result(false) }
        return
      }
      SFSpeechRecognizer.requestAuthorization { authStatus in
        DispatchQueue.main.async {
          result(authStatus == .authorized)
        }
      }
    }
  }

  private func configureAudioSession() {
    let session = AVAudioSession.sharedInstance()
    var opts: AVAudioSession.CategoryOptions = [.allowBluetooth, .allowBluetoothA2DP]
    if speakerOn { opts.insert(.defaultToSpeaker) }
    try? session.setCategory(.playAndRecord, mode: .voiceChat, options: opts)
    try? session.setActive(true, options: .notifyOthersOnDeactivation)
    try? session.overrideOutputAudioPort(speakerOn ? .speaker : .none)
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
