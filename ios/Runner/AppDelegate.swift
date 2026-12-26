import Flutter
import UIKit
import UserNotifications

@main
@objc class AppDelegate: FlutterAppDelegate, FlutterImplicitEngineDelegate {
  private var voiceCallHandler: VoiceCallHandler?
  private var secureStoreHandler: SecureStoreHandler?
  private static let presetToIconName: [String: String?] = [
    "default": nil,
    "agy": "AppIconAgy",
    "codex": "AppIconCodex",
    "claude": "AppIconClaude",
    "omo": "AppIconOmo",
  ]

  private static let iconNameToPreset: [String: String] = [
    "AppIconAgy": "agy",
    "AppIconCodex": "codex",
    "AppIconClaude": "claude",
    "AppIconOmo": "omo",
  ]

  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  func didInitializeImplicitFlutterEngine(_ engineBridge: FlutterImplicitEngineBridge) {
    GeneratedPluginRegistrant.register(with: engineBridge.pluginRegistry)
    let messenger = engineBridge.applicationRegistrar.messenger()
    voiceCallHandler = VoiceCallHandler(messenger: messenger)
    secureStoreHandler = SecureStoreHandler(messenger: messenger)

    let launcherChannel = FlutterMethodChannel(
      name: "herdr_chat_mobile/launcher",
      binaryMessenger: messenger
    )
    launcherChannel.setMethodCallHandler { call, result in
      if call.method == "openUrl",
         let args = call.arguments as? [String: Any],
         let raw = args["url"] as? String,
         let url = URL(string: raw) {
        DispatchQueue.main.async {
          UIApplication.shared.open(url, options: [:]) { ok in result(ok) }
        }
      } else if call.method == "openUrl" {
        result(false)
      } else {
        result(FlutterMethodNotImplemented)
      }
    }

    let iconChannel = FlutterMethodChannel(
      name: "herdr_chat_mobile/app_icon",
      binaryMessenger: messenger
    )
    iconChannel.setMethodCallHandler { [weak self] call, result in
      self?.handleAppIconCall(call, result: result)
    }

    let notifChannel = FlutterMethodChannel(
      name: "herdr_chat_mobile/notifications",
      binaryMessenger: messenger
    )
    notifChannel.setMethodCallHandler { [weak self] call, result in
      self?.handleNotifCall(call, result: result)
    }
  }

  private func handleNotifCall(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
    let center = UNUserNotificationCenter.current()
    switch call.method {
    case "requestPermission":
      center.requestAuthorization(options: [.alert, .sound, .badge]) { granted, _ in
        DispatchQueue.main.async { result(granted) }
      }
    case "notify":
      let args = call.arguments as? [String: Any]
      let id = "\(args?["id"] ?? 1)"
      let content = UNMutableNotificationContent()
      content.title = (args?["title"] as? String) ?? "gonow"
      content.body = (args?["body"] as? String) ?? ""
      content.sound = .default
      let req = UNNotificationRequest(identifier: "gonow-\(id)", content: content, trigger: nil)
      center.add(req) { err in DispatchQueue.main.async { result(err == nil) } }
    default:
      result(FlutterMethodNotImplemented)
    }
  }

  private func handleAppIconCall(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
    switch call.method {
    case "isSupported":
      DispatchQueue.main.async {
        result(UIApplication.shared.supportsAlternateIcons)
      }
    case "getCurrentIcon":
      DispatchQueue.main.async {
        let currentName = UIApplication.shared.alternateIconName
        let preset = currentName.flatMap { Self.iconNameToPreset[$0] } ?? "default"
        result(preset)
      }
    case "setIcon":
      let args = call.arguments as? [String: Any]
      let rawPreset = (args?["preset"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
      guard let targetIconName = Self.presetToIconName[rawPreset] else {
        result([
          "ok": false,
          "supported": true,
          "applied": false,
          "deferred": false,
          "preset": "default",
          "error": "invalid_preset",
        ])
        return
      }
      DispatchQueue.main.async {
        guard UIApplication.shared.supportsAlternateIcons else {
          result([
            "ok": false,
            "supported": false,
            "applied": false,
            "deferred": false,
            "preset": rawPreset,
            "error": "unsupported",
          ])
          return
        }
        if UIApplication.shared.alternateIconName == targetIconName {
          result([
            "ok": true,
            "supported": true,
            "applied": true,
            "deferred": false,
            "preset": rawPreset,
          ])
          return
        }
        UIApplication.shared.setAlternateIconName(targetIconName) { error in
          DispatchQueue.main.async {
            if let error = error {
              result([
                "ok": false,
                "supported": true,
                "applied": false,
                "deferred": false,
                "preset": rawPreset,
                "error": error.localizedDescription,
              ])
            } else {
              result([
                "ok": true,
                "supported": true,
                "applied": true,
                "deferred": false,
                "preset": rawPreset,
              ])
            }
          }
        }
      }
    default:
      result(FlutterMethodNotImplemented)
    }
  }
}
