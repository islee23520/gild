import AppIntents
import Flutter
import Foundation

final class VoiceTriggerBus {
  static let shared = VoiceTriggerBus()
  static let channelName = "herdr_chat_mobile/voice_trigger"

  private var channel: FlutterMethodChannel?
  private var pendingTrigger: [String: Any]?

  func attach(messenger: FlutterBinaryMessenger) {
    let ch = FlutterMethodChannel(name: Self.channelName, binaryMessenger: messenger)
    channel = ch
    ch.setMethodCallHandler { [weak self] call, result in
      if call.method == "consumePendingTrigger" {
        let payload = self?.pendingTrigger
        self?.pendingTrigger = nil
        result(payload)
      } else {
        result(FlutterMethodNotImplemented)
      }
    }
  }

  func dispatchVoiceCall(session: String? = nil, source: String = "siri") {
    var payload: [String: Any] = ["action": "start_voice_call", "source": source]
    if let s = session?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty {
      payload["session"] = s
    }
    DispatchQueue.main.async {
      if let ch = self.channel {
        ch.invokeMethod("onVoiceCallTrigger", arguments: payload)
      } else {
        self.pendingTrigger = payload
      }
    }
  }

  @discardableResult
  func handleIncomingUrl(_ url: URL) -> Bool {
    guard url.scheme?.lowercased() == "gild" else { return false }
    let host = (url.host ?? "").lowercased()
    if host == "call" || host == "voice-call" || host == "voice" {
      let comps = URLComponents(url: url, resolvingAgainstBaseURL: false)
      let session = comps?.queryItems?.first(where: { $0.name == "session" })?.value
      dispatchVoiceCall(session: session, source: "url")
      return true
    }
    return false
  }
}

@available(iOS 16.0, *)
struct StartGildVoiceCallIntent: AppIntent {
  static var title: LocalizedStringResource = "Gild 음성 통화 걸기"
  static var description = IntentDescription("Gild 앱에서 에이전트 실시간 음성 통화를 바로 시작합니다.")
  static var openAppWhenRun: Bool = true

  @Parameter(title: "세션 이름")
  var sessionName: String?

  func perform() async throws -> some IntentResult {
    VoiceTriggerBus.shared.dispatchVoiceCall(session: sessionName, source: "siri")
    return .result()
  }
}

@available(iOS 16.0, *)
struct GildAppShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: StartGildVoiceCallIntent(),
      phrases: [
        "\(.applicationName)에 전화 걸어 줘",
        "\(.applicationName)에다 전화 걸어 줘",
        "\(.applicationName) 음성 통화 시작",
        "\(.applicationName) 통화 걸어 줘",
        "Call \(.applicationName)",
        "Start voice call in \(.applicationName)",
      ],
      shortTitle: "Gild 전화 걸기",
      systemImageName: "phone.fill"
    )
  }
}
