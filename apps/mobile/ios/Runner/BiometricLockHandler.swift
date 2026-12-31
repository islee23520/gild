import Flutter
import Foundation
import LocalAuthentication

final class BiometricLockHandler: NSObject {
  static let channelName = "herdr_chat_mobile/biometric_lock"
  private let channel: FlutterMethodChannel

  init(messenger: FlutterBinaryMessenger) {
    self.channel = FlutterMethodChannel(name: Self.channelName, binaryMessenger: messenger)
    super.init()
    self.channel.setMethodCallHandler { [weak self] call, result in
      self?.handle(call, result: result)
    }
  }

  private func biometryTypeString(_ type: LABiometryType) -> String {
    switch type {
    case .faceID:
      return "faceId"
    case .touchID:
      return "touchId"
    default:
      if #available(iOS 17.0, *), type == .opticID {
        return "opticId"
      }
      return "none"
    }
  }

  private func handle(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
    switch call.method {
    case "isAvailable":
      let ctx = LAContext()
      var bioErr: NSError?
      let bioOk = ctx.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &bioErr)
      var credErr: NSError?
      let credOk = ctx.canEvaluatePolicy(.deviceOwnerAuthentication, error: &credErr)
      let kind = bioOk ? biometryTypeString(ctx.biometryType) : (credOk ? "deviceCredential" : "none")
      result([
        "available": bioOk || credOk,
        "biometric": bioOk,
        "type": kind,
      ])
    case "authenticate":
      let args = call.arguments as? [String: Any]
      let rawReason = (args?["reason"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      let reason = rawReason.isEmpty ? "대화 내용과 세션 정보를 보려면 본인 인증이 필요합니다." : rawReason
      let ctx = LAContext()
      ctx.localizedFallbackTitle = "암호 입력"
      var authErr: NSError?
      guard ctx.canEvaluatePolicy(.deviceOwnerAuthentication, error: &authErr) else {
        result([
          "ok": false,
          "error": authErr?.localizedDescription ?? "이 기기에서 생체 인증 또는 기기 암호가 설정되어 있지 않습니다.",
        ])
        return
      }
      ctx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { success, error in
        DispatchQueue.main.async {
          result([
            "ok": success,
            "error": success ? "" : (error?.localizedDescription ?? "생체 인증에 실패했습니다."),
          ])
        }
      }
    case "setSecureScreen":
      result(true)
    default:
      result(FlutterMethodNotImplemented)
    }
  }
}
