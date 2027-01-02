import Foundation
import Security

enum KeychainStoreError: LocalizedError, Equatable, Sendable {
    case unexpectedStatus(OSStatus, operation: String, key: String)
    case encodingFailed(key: String)
    case corruptData(key: String)

    var errorDescription: String? {
        switch self {
        case let .unexpectedStatus(status, operation, key):
            if let message = SecCopyErrorMessageString(status, nil) as String? {
                return "Keychain \(operation) 실패 (\(key)): \(message) (\(status))"
            }
            return "Keychain \(operation) 실패 (\(key)): OSStatus \(status)"
        case let .encodingFailed(key):
            return "Keychain 직렬화 실패 (\(key))"
        case let .corruptData(key):
            return "Keychain 데이터 손상 (\(key))"
        }
    }
}

enum PinnedHostKeyStore {
    static func pinKey(origin: String, coreId: String) -> String {
        "\(origin)|\(coreId)"
    }

    static func isValidCoreId(_ raw: String) -> Bool {
        let scalars = raw.unicodeScalars
        guard !scalars.isEmpty else { return false }
        return scalars.allSatisfy { scalar in
            scalar.value >= 0x21 && scalar.value <= 0x7E && scalar != "|"
        }
    }

    private static func splitPinKey(_ key: String) -> [String] {
        key.unicodeScalars
            .split(separator: "|", omittingEmptySubsequences: false)
            .map { String(String.UnicodeScalarView($0)) }
    }

    static func encode(_ pins: [String: String]) throws -> String {
        for (key, value) in pins {
            let parts = splitPinKey(key)
            let trimmedValue = value.trimmingCharacters(in: .whitespacesAndNewlines)
            guard parts.count == 2,
                  let canonicalOrigin = GildAppStore.normalizedOrigin(for: parts[0]),
                  canonicalOrigin == parts[0],
                  isValidCoreId(parts[1]),
                  !trimmedValue.isEmpty,
                  trimmedValue == value else {
                throw KeychainStoreError.encodingFailed(key: GildSecretKey.pinnedHostKeys)
            }
        }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        let data = try encoder.encode(pins)
        guard let json = String(data: data, encoding: .utf8) else {
            throw KeychainStoreError.encodingFailed(key: GildSecretKey.pinnedHostKeys)
        }
        return json
    }

    static func decode(raw: String?) throws -> [String: String] {
        guard let raw else {
            return [:]
        }
        guard let data = raw.data(using: .utf8),
              let decoded = try? JSONDecoder().decode([String: String].self, from: data) else {
            throw KeychainStoreError.corruptData(key: GildSecretKey.pinnedHostKeys)
        }
        for (key, value) in decoded {
            let trimmedKey = key.trimmingCharacters(in: .whitespacesAndNewlines)
            let trimmedValue = value.trimmingCharacters(in: .whitespacesAndNewlines)
            let parts = splitPinKey(key)
            guard !trimmedKey.isEmpty,
                  !trimmedValue.isEmpty,
                  trimmedKey == key,
                  trimmedValue == value,
                  parts.count == 2 else {
                throw KeychainStoreError.corruptData(key: GildSecretKey.pinnedHostKeys)
            }
            let originPart = parts[0]
            let coreIdPart = parts[1]
            guard let canonicalOrigin = GildAppStore.normalizedOrigin(for: originPart),
                  canonicalOrigin == originPart,
                  isValidCoreId(coreIdPart) else {
                throw KeychainStoreError.corruptData(key: GildSecretKey.pinnedHostKeys)
            }
        }
        return decoded
    }
}

struct OriginBoundBearerCredential: Codable, Equatable, Sendable {
    let origin: String
    let token: String

    func encodedJSON() throws -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        let data = try encoder.encode(self)
        guard let json = String(data: data, encoding: .utf8) else {
            throw KeychainStoreError.encodingFailed(key: GildSecretKey.bearerToken)
        }
        return json
    }

    static func decodeMatching(raw: String?, expectedOrigin: String?) -> String? {
        guard let raw,
              let expectedOrigin,
              !expectedOrigin.isEmpty,
              let data = raw.data(using: .utf8),
              let record = try? JSONDecoder().decode(OriginBoundBearerCredential.self, from: data),
              record.origin == expectedOrigin else {
            return nil
        }
        let trimmedToken = record.token.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmedToken.isEmpty ? nil : trimmedToken
    }
}

protocol SecretStoring: Sendable {
    func read(key: String) -> String?
    func readStrict(key: String) throws -> String?
    func save(_ value: String, for key: String) throws
    func delete(key: String) throws
}

struct KeychainStore: SecretStoring {
    let service: String

    init(service: String = "dev.gild.app.secrets") {
        self.service = service
    }

    func read(key: String) -> String? {
        try? readStrict(key: key)
    }

    func readStrict(key: String) throws -> String? {
        let query: [CFString: Any] = [
            kSecClass: kSecClassGenericPassword,
            kSecAttrService: service,
            kSecAttrAccount: key,
            kSecReturnData: true,
            kSecMatchLimit: kSecMatchLimitOne,
        ]
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound {
            return nil
        }
        guard status == errSecSuccess else {
            throw KeychainStoreError.unexpectedStatus(status, operation: "read", key: key)
        }
        guard let data = result as? Data, let value = String(data: data, encoding: .utf8) else {
            throw KeychainStoreError.corruptData(key: key)
        }
        return value
    }

    func save(_ value: String, for key: String) throws {
        guard !value.isEmpty else {
            try delete(key: key)
            return
        }
        let baseQuery: [CFString: Any] = [
            kSecClass: kSecClassGenericPassword,
            kSecAttrService: service,
            kSecAttrAccount: key,
        ]
        let encoded = Data(value.utf8)
        let updateAttributes: [CFString: Any] = [
            kSecValueData: encoded,
        ]
        let updateStatus = SecItemUpdate(baseQuery as CFDictionary, updateAttributes as CFDictionary)
        if updateStatus == errSecSuccess {
            return
        }
        if updateStatus != errSecItemNotFound {
            throw KeychainStoreError.unexpectedStatus(updateStatus, operation: "update", key: key)
        }
        var insertQuery = baseQuery
        insertQuery[kSecValueData] = encoded
        insertQuery[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let addStatus = SecItemAdd(insertQuery as CFDictionary, nil)
        guard addStatus == errSecSuccess else {
            throw KeychainStoreError.unexpectedStatus(addStatus, operation: "add", key: key)
        }
    }

    func delete(key: String) throws {
        let baseQuery: [CFString: Any] = [
            kSecClass: kSecClassGenericPassword,
            kSecAttrService: service,
            kSecAttrAccount: key,
        ]
        let status = SecItemDelete(baseQuery as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw KeychainStoreError.unexpectedStatus(status, operation: "delete", key: key)
        }
    }
}

enum GildSecretKey {
    static let bearerToken = "relay.bearerToken"
    static let e2eeSecretKey = "e2ee.v2.secretKeyB64url"
    static let pinnedHostKeys = "gild.pinnedHostKeys"
}
