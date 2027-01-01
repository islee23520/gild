import Foundation
import LocalAuthentication
import Security

private let kTagPrefix = "dev.gild.canvas.approval."
private let kP256SpkiHeader: [UInt8] = [
    0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2A, 0x86,
    0x48, 0xCE, 0x3D, 0x02, 0x01, 0x06, 0x08, 0x2A,
    0x86, 0x48, 0xCE, 0x3D, 0x03, 0x01, 0x07, 0x03,
    0x42, 0x00,
]

private func emitJSON(_ object: [String: Any], exitCode: Int32 = 0) -> Never {
    if let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]),
       let text = String(data: data, encoding: .utf8) {
        print(text)
    } else {
        print("{\"ok\":false,\"code\":\"JSON_ERROR\",\"error\":\"Failed to encode JSON output\"}")
        exit(1)
    }
    exit(exitCode)
}

private func fail(_ code: String, _ message: String) -> Never {
    emitJSON(["ok": false, "code": code, "error": message], exitCode: 1)
}

private func validTag(_ raw: String) -> String {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, trimmed.count <= 128,
          trimmed.range(of: "^[A-Za-z0-9._-]+$", options: .regularExpression) != nil,
          trimmed != ".", trimmed != ".." else {
        fail("INVALID_TAG", "Tag must match ^[A-Za-z0-9._-]{1,128}$")
    }
    return trimmed
}

private func tagDataFor(_ tag: String) -> Data {
    Data((kTagPrefix + tag).utf8)
}

private func biometryTypeName(_ context: LAContext) -> String {
    if #available(macOS 14.0, *) {
        switch context.biometryType {
        case .touchID: return "touchID"
        case .faceID: return "faceID"
        case .opticID: return "opticID"
        case .none: return "none"
        @unknown default: return "unknown"
        }
    }
    if context.biometryType == .touchID { return "touchID" }
    if context.biometryType == .faceID { return "faceID" }
    return "none"
}

private func isSecureEnclaveAvailable() -> Bool {
    let attrs: [String: Any] = [
        kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
        kSecAttrKeySizeInBits as String: 256,
        kSecAttrTokenID as String: kSecAttrTokenIDSecureEnclave,
        kSecPrivateKeyAttrs as String: [
            kSecAttrIsPermanent as String: false,
        ],
    ]
    var error: Unmanaged<CFError>?
    let key = SecKeyCreateRandomKey(attrs as CFDictionary, &error)
    return key != nil
}

private func spkiPemFromPublicKey(_ publicKey: SecKey) -> String {
    var err: Unmanaged<CFError>?
    guard let rawX963 = SecKeyCopyExternalRepresentation(publicKey, &err) as Data? else {
        let msg = err?.takeRetainedValue().localizedDescription ?? "Failed to export public key"
        fail("KEY_EXPORT_FAILED", msg)
    }
    guard rawX963.count == 65, rawX963[0] == 0x04 else {
        fail("KEY_EXPORT_FAILED", "Unexpected EC P-256 public key representation length: \(rawX963.count)")
    }
    var spki = Data(kP256SpkiHeader)
    spki.append(rawX963)
    let b64 = spki.base64EncodedString()
    var lines: [String] = []
    var idx = b64.startIndex
    while idx < b64.endIndex {
        let next = b64.index(idx, offsetBy: 64, limitedBy: b64.endIndex) ?? b64.endIndex
        lines.append(String(b64[idx..<next]))
        idx = next
    }
    return "-----BEGIN PUBLIC KEY-----\n" + lines.joined(separator: "\n") + "\n-----END PUBLIC KEY-----"
}

private func existingKeyQuery(_ tag: String, context: LAContext? = nil) -> [String: Any] {
    var query: [String: Any] = [
        kSecClass as String: kSecClassKey,
        kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
        kSecAttrApplicationTag as String: tagDataFor(tag),
        kSecAttrTokenID as String: kSecAttrTokenIDSecureEnclave,
    ]
    if let context = context {
        query[kSecUseAuthenticationContext as String] = context
    }
    return query
}

private func keyExists(_ tag: String) -> Bool {
    var query = existingKeyQuery(tag)
    query[kSecReturnAttributes as String] = true
    var item: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &item)
    return status == errSecSuccess || status == errSecInteractionNotAllowed
}

private func parseFlag(_ args: [String], _ name: String) -> String? {
    guard let idx = args.firstIndex(of: name), idx + 1 < args.count else {
        return nil
    }
    return args[idx + 1]
}

private func cmdStatus() -> Never {
    let context = LAContext()
    var err: NSError?
    let available = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &err)
    let type = biometryTypeName(context)
    let seAvailable = isSecureEnclaveAvailable()
    emitJSON([
        "ok": true,
        "biometryAvailable": available,
        "biometryType": type,
        "secureEnclaveAvailable": seAvailable,
    ])
}

private func cmdEnroll(_ args: [String]) -> Never {
    guard let rawTag = parseFlag(args, "--tag") else {
        fail("INVALID_ARGS", "Usage: GildTouchIdSign enroll --tag <id>")
    }
    let tag = validTag(rawTag)
    if keyExists(tag) {
        fail("CREDENTIAL_EXISTS", "Credential already exists for tag: \(tag)")
    }
    let context = LAContext()
    var authErr: NSError?
    guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &authErr) else {
        fail("BIOMETRY_UNAVAILABLE", authErr?.localizedDescription ?? "Biometry is unavailable")
    }
    guard isSecureEnclaveAvailable() else {
        fail("SECURE_ENCLAVE_UNAVAILABLE", "Secure Enclave hardware is unavailable on this Mac")
    }
    var accessErr: Unmanaged<CFError>?
    guard let access = SecAccessControlCreateWithFlags(
        nil,
        kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
        [.privateKeyUsage, .biometryCurrentSet],
        &accessErr
    ) else {
        let msg = accessErr?.takeRetainedValue().localizedDescription ?? "Failed to create biometric access control"
        fail("ACCESS_CONTROL_FAILED", msg)
    }
    let attrs: [String: Any] = [
        kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
        kSecAttrKeySizeInBits as String: 256,
        kSecAttrTokenID as String: kSecAttrTokenIDSecureEnclave,
        kSecPrivateKeyAttrs as String: [
            kSecAttrIsPermanent as String: true,
            kSecAttrApplicationTag as String: tagDataFor(tag),
            kSecAttrLabel as String: "Gild Canvas Approval (\(tag))",
            kSecAttrAccessControl as String: access,
        ],
    ]
    var keyErr: Unmanaged<CFError>?
    guard let privateKey = SecKeyCreateRandomKey(attrs as CFDictionary, &keyErr) else {
        let msg = keyErr?.takeRetainedValue().localizedDescription ?? "Failed to create Secure Enclave key"
        fail("KEY_CREATE_FAILED", msg)
    }
    guard let publicKey = SecKeyCopyPublicKey(privateKey) else {
        fail("KEY_EXPORT_FAILED", "Failed to read public key from Secure Enclave key")
    }
    let pem = spkiPemFromPublicKey(publicKey)
    emitJSON([
        "ok": true,
        "credentialId": tag,
        "platform": "apple_secure_enclave",
        "biometryAttested": true,
        "publicKeySpkiPem": pem,
    ])
}

private func cmdSign(_ args: [String]) -> Never {
    guard let rawTag = parseFlag(args, "--tag") else {
        fail("INVALID_ARGS", "Usage: GildTouchIdSign sign --tag <id> --reason <text>")
    }
    let tag = validTag(rawTag)
    let reason = (parseFlag(args, "--reason") ?? "Gild Canvas approval").trimmingCharacters(in: .whitespacesAndNewlines)
    let payloadData = FileHandle.standardInput.readDataToEndOfFile()
    guard !payloadData.isEmpty else {
        fail("INVALID_PAYLOAD", "Canonical payload must be provided on stdin")
    }
    let context = LAContext()
    context.localizedFallbackTitle = ""
    context.localizedReason = reason.isEmpty ? "Gild Canvas approval" : reason
    var policyErr: NSError?
    guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &policyErr) else {
        fail("BIOMETRY_UNAVAILABLE", policyErr?.localizedDescription ?? "Biometry is unavailable")
    }
    let sem = DispatchSemaphore(value: 0)
    var authOk = false
    var evalErr: Error?
    context.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: context.localizedReason) { ok, err in
        authOk = ok
        evalErr = err
        sem.signal()
    }
    sem.wait()
    guard authOk else {
        fail("BIOMETRY_FAILED", evalErr?.localizedDescription ?? "Biometric verification was rejected or cancelled")
    }
    var query = existingKeyQuery(tag, context: context)
    query[kSecReturnRef as String] = true
    var item: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &item)
    guard status == errSecSuccess, let keyRef = item else {
        let code = status == errSecItemNotFound ? "CREDENTIAL_NOT_FOUND" : "KEYCHAIN_ERROR"
        fail(code, "Secure Enclave key lookup failed (OSStatus \(status))")
    }
    let privateKey = keyRef as! SecKey
    var signErr: Unmanaged<CFError>?
    guard let signature = SecKeyCreateSignature(
        privateKey,
        .ecdsaSignatureMessageX962SHA256,
        payloadData as CFData,
        &signErr
    ) as Data? else {
        let msg = signErr?.takeRetainedValue().localizedDescription ?? "Secure Enclave signature failed"
        fail("SIGN_FAILED", msg)
    }
    emitJSON([
        "ok": true,
        "credentialId": tag,
        "platform": "apple_secure_enclave",
        "signatureB64": signature.base64EncodedString(),
    ])
}

private func cmdRevoke(_ args: [String]) -> Never {
    guard let rawTag = parseFlag(args, "--tag") else {
        fail("INVALID_ARGS", "Usage: GildTouchIdSign revoke --tag <id>")
    }
    let tag = validTag(rawTag)
    let status = SecItemDelete(existingKeyQuery(tag) as CFDictionary)
    if status == errSecSuccess {
        emitJSON(["ok": true, "revoked": true])
    } else if status == errSecItemNotFound {
        emitJSON(["ok": true, "revoked": false])
    } else {
        fail("KEYCHAIN_ERROR", "Failed to delete Secure Enclave key (OSStatus \(status))")
    }
}

let argv = Array(CommandLine.arguments.dropFirst())
guard let subcmd = argv.first else {
    fail("INVALID_ARGS", "Usage: GildTouchIdSign <status|enroll|sign|revoke> [options]")
}
let rest = Array(argv.dropFirst())
switch subcmd {
case "status":
    cmdStatus()
case "enroll":
    cmdEnroll(rest)
case "sign":
    cmdSign(rest)
case "revoke":
    cmdRevoke(rest)
default:
    fail("INVALID_ARGS", "Unknown command: \(subcmd)")
}
