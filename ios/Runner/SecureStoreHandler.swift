import Flutter
import Foundation
import Security

final class SecureStoreHandler {
  static let channelName = "herdr_chat_mobile/secure_store"
  private let service = "gonow.secure.vault"
  private let channel: FlutterMethodChannel

  init(messenger: FlutterBinaryMessenger) {
    self.channel = FlutterMethodChannel(name: Self.channelName, binaryMessenger: messenger)
    self.channel.setMethodCallHandler { [weak self] call, result in
      self?.handle(call, result: result)
    }
  }

  private func handle(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
    let args = call.arguments as? [String: Any]
    let key = (args?["key"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    guard !key.isEmpty else {
      result(nil)
      return
    }
    switch call.method {
    case "read":
      result(readKey(key))
    case "write":
      let value = (args?["value"] as? String) ?? ""
      if value.isEmpty {
        result(deleteKey(key))
      } else {
        result(writeKey(key, value: value))
      }
    case "delete":
      result(deleteKey(key))
    default:
      result(FlutterMethodNotImplemented)
    }
  }

  private func baseQuery(_ key: String) -> [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: key,
    ]
  }

  private func readKey(_ key: String) -> String? {
    var query = baseQuery(key)
    query[kSecReturnData as String] = true
    query[kSecMatchLimit as String] = kSecMatchLimitOne
    var out: AnyObject?
    let status = SecItemCopyMatching(query as CFDictionary, &out)
    guard status == errSecSuccess, let data = out as? Data else { return nil }
    return String(data: data, encoding: .utf8)
  }

  private func writeKey(_ key: String, value: String) -> Bool {
    guard let data = value.data(using: .utf8) else { return false }
    _ = deleteKey(key)
    var query = baseQuery(key)
    query[kSecValueData as String] = data
    query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    return SecItemAdd(query as CFDictionary, nil) == errSecSuccess
  }

  private func deleteKey(_ key: String) -> Bool {
    let status = SecItemDelete(baseQuery(key) as CFDictionary)
    return status == errSecSuccess || status == errSecItemNotFound
  }
}
