import Flutter
import UIKit

@main
@objc class AppDelegate: FlutterAppDelegate, FlutterImplicitEngineDelegate {
  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  func didInitializeImplicitFlutterEngine(_ engineBridge: FlutterImplicitEngineBridge) {
    GeneratedPluginRegistrant.register(with: engineBridge.pluginRegistry)
    let channel = FlutterMethodChannel(
      name: "herdr_chat_mobile/launcher",
      binaryMessenger: engineBridge.applicationRegistrar.messenger()
    )
    channel.setMethodCallHandler { call, result in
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
  }
}
