import Flutter
import Foundation
import LocalAuthentication
import Security
#if canImport(CryptoKit)
import CryptoKit
#endif
#if canImport(DeviceCheck)
import DeviceCheck
#endif

final class BiometricLockHandler: NSObject {
  static let channelName = "herdr_chat_mobile/biometric_lock"
  private static let approvalPlatform = "apple_secure_enclave"
  private static let p256SpkiPrefix: [UInt8] = [
    0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86,
    0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a,
    0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03,
    0x42, 0x00,
  ]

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

  private func isValidCredentialId(_ raw: String) -> Bool {
    guard !raw.isEmpty, raw.count <= 128, raw != ".", raw != ".." else {
      return false
    }
    return raw.unicodeScalars.allSatisfy { scalar in
      let v = scalar.value
      return (v >= 0x30 && v <= 0x39)
        || (v >= 0x41 && v <= 0x5a)
        || (v >= 0x61 && v <= 0x7a)
        || v == 0x2e || v == 0x5f || v == 0x2d
    }
  }

  private func formatSpkiPem(rawUncompressedP256: Data) -> String {
    var der = Data(Self.p256SpkiPrefix)
    der.append(rawUncompressedP256)
    let b64 = der.base64EncodedString()
    var lines: [String] = []
    var idx = b64.startIndex
    while idx < b64.endIndex {
      let end = b64.index(idx, offsetBy: 64, limitedBy: b64.endIndex) ?? b64.endIndex
      lines.append(String(b64[idx..<end]))
      idx = end
    }
    return "-----BEGIN PUBLIC KEY-----\n\(lines.joined(separator: "\n"))\n-----END PUBLIC KEY-----\n"
  }

  private func jsonEscapeString(_ value: String) -> String {
    var out = "\""
    for scalar in value.unicodeScalars {
      switch scalar.value {
      case 0x22: out += "\\\""
      case 0x5c: out += "\\\\"
      case 0x08: out += "\\b"
      case 0x0c: out += "\\f"
      case 0x0a: out += "\\n"
      case 0x0d: out += "\\r"
      case 0x09: out += "\\t"
      case 0x00..<0x20:
        out += String(format: "\\u%04x", scalar.value)
      default:
        out.unicodeScalars.append(scalar)
      }
    }
    out += "\""
    return out
  }

  private func buildCanonicalEnrollPayload(
    challenge: String,
    credentialId: String,
    platform: String,
    principalId: String
  ) -> String {
    return "{"
      + "\"challenge\":\(jsonEscapeString(challenge)),"
      + "\"credentialId\":\(jsonEscapeString(credentialId)),"
      + "\"platform\":\(jsonEscapeString(platform)),"
      + "\"principalId\":\(jsonEscapeString(principalId)),"
      + "\"schema\":\"gild-enroll-v1\""
      + "}"
  }

  private func buildCanonicalAppAttestPayload(
    challenge: String,
    credentialId: String,
    publicKeySpkiPem: String,
    biometryCurrentSet: Bool,
    passcodeFallbackDisabled: Bool
  ) -> String {
    let trimmedPem = publicKeySpkiPem.trimmingCharacters(in: .whitespacesAndNewlines)
    return "{"
      + "\"biometryCurrentSet\":\(biometryCurrentSet ? "true" : "false"),"
      + "\"challenge\":\(jsonEscapeString(challenge)),"
      + "\"credentialId\":\(jsonEscapeString(credentialId)),"
      + "\"passcodeFallbackDisabled\":\(passcodeFallbackDisabled ? "true" : "false"),"
      + "\"publicKeySpkiPem\":\(jsonEscapeString(trimmedPem))"
      + "}"
  }

  private func enrollApprovalKey(args: [String: Any]?, result: @escaping FlutterResult) {
    let challenge = (args?["challenge"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    if challenge.isEmpty {
      result([
        "ok": false,
        "code": "MISSING_CHALLENGE",
        "error": "enrollment challenge is required",
      ])
      return
    }
    let rawTag = (args?["keyTag"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let principalId = (args?["principalId"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let rawReason = (args?["reason"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let reason = rawReason.isEmpty ? "고위험 워크플로 승인용 하드웨어 생체 서명 키를 등록합니다." : rawReason
    let credentialId: String
    if rawTag.isEmpty {
      credentialId = "gild-se-\(UUID().uuidString.lowercased())"
    } else if isValidCredentialId(rawTag) {
      credentialId = rawTag
    } else {
      result(["ok": false, "error": "유효하지 않은 credentialId 형식입니다."])
      return
    }

    let checkCtx = LAContext()
    var bioErr: NSError?
    guard checkCtx.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &bioErr) else {
      result([
        "ok": false,
        "error": bioErr?.localizedDescription ?? "이 기기에서 하드웨어 생체 인증을 사용할 수 없습니다.",
      ])
      return
    }

    DispatchQueue.global(qos: .userInitiated).async {
      var acErr: Unmanaged<CFError>?
      guard let accessControl = SecAccessControlCreateWithFlags(
        kCFAllocatorDefault,
        kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
        [.privateKeyUsage, .biometryCurrentSet],
        &acErr
      ) else {
        let msg = acErr?.takeRetainedValue().localizedDescription ?? "Secure Enclave 접근 제어 생성에 실패했습니다."
        DispatchQueue.main.async { result(["ok": false, "error": msg]) }
        return
      }

      let tagData = Data(credentialId.utf8)
      let deleteQuery: [String: Any] = [
        kSecClass as String: kSecClassKey,
        kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
        kSecAttrKeyClass as String: kSecAttrKeyClassPrivate,
        kSecAttrApplicationTag as String: tagData,
      ]
      SecItemDelete(deleteQuery as CFDictionary)

      let keyAttrs: [String: Any] = [
        kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
        kSecAttrKeySizeInBits as String: 256,
        kSecAttrTokenID as String: kSecAttrTokenIDSecureEnclave,
        kSecPrivateKeyAttrs as String: [
          kSecAttrIsPermanent as String: true,
          kSecAttrApplicationTag as String: tagData,
          kSecAttrAccessControl as String: accessControl,
        ],
      ]

      var keyErr: Unmanaged<CFError>?
      guard let privKey = SecKeyCreateRandomKey(keyAttrs as CFDictionary, &keyErr) else {
        let msg = keyErr?.takeRetainedValue().localizedDescription ?? "Secure Enclave 키 생성에 실패했습니다."
        DispatchQueue.main.async { result(["ok": false, "error": msg]) }
        return
      }

      guard let pubKey = SecKeyCopyPublicKey(privKey) else {
        SecItemDelete(deleteQuery as CFDictionary)
        DispatchQueue.main.async { result(["ok": false, "error": "공개키 추출에 실패했습니다."]) }
        return
      }

      var pubErr: Unmanaged<CFError>?
      guard let rawPubData = SecKeyCopyExternalRepresentation(pubKey, &pubErr) as Data?,
            rawPubData.count == 65,
            rawPubData.first == 0x04 else {
        SecItemDelete(deleteQuery as CFDictionary)
        let msg = pubErr?.takeRetainedValue().localizedDescription ?? "P-256 공개키 직렬화에 실패했습니다."
        DispatchQueue.main.async { result(["ok": false, "error": msg]) }
        return
      }

      let pem = self.formatSpkiPem(rawUncompressedP256: rawPubData)

      let signCtx = LAContext()
      signCtx.localizedReason = reason
      signCtx.localizedFallbackTitle = ""
      let query: [String: Any] = [
        kSecClass as String: kSecClassKey,
        kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
        kSecAttrKeyClass as String: kSecAttrKeyClassPrivate,
        kSecAttrTokenID as String: kSecAttrTokenIDSecureEnclave,
        kSecAttrApplicationTag as String: tagData,
        kSecReturnRef as String: true,
        kSecUseAuthenticationContext as String: signCtx,
      ]
      var item: CFTypeRef?
      let status = SecItemCopyMatching(query as CFDictionary, &item)
      guard status == errSecSuccess,
            let ref = item,
            CFGetTypeID(ref) == SecKeyGetTypeID() else {
        SecItemDelete(deleteQuery as CFDictionary)
        DispatchQueue.main.async {
          result([
            "ok": false,
            "credentialId": credentialId,
            "platform": Self.approvalPlatform,
            "error": "Secure Enclave 등록 키 서명 핸들 조회에 실패했습니다 (\(status)).",
          ])
        }
        return
      }

      let signingKey = unsafeBitCast(ref, to: SecKey.self)
      guard SecKeyIsAlgorithmSupported(signingKey, .sign, .ecdsaSignatureMessageX962SHA256) else {
        SecItemDelete(deleteQuery as CFDictionary)
        DispatchQueue.main.async {
          result([
            "ok": false,
            "credentialId": credentialId,
            "platform": Self.approvalPlatform,
            "error": "ECDSA SHA-256 서명 알고리즘을 지원하지 않는 키입니다.",
          ])
        }
        return
      }

      let canonicalPayload = self.buildCanonicalEnrollPayload(
        challenge: challenge,
        credentialId: credentialId,
        platform: Self.approvalPlatform,
        principalId: principalId
      )
      let payloadData = Data(canonicalPayload.utf8)
      var signErr: Unmanaged<CFError>?
      guard let sigData = SecKeyCreateSignature(
        signingKey,
        .ecdsaSignatureMessageX962SHA256,
        payloadData as CFData,
        &signErr
      ) as Data?, !sigData.isEmpty else {
        SecItemDelete(deleteQuery as CFDictionary)
        let msg = signErr?.takeRetainedValue().localizedDescription ?? "Secure Enclave 등록 챌린지 서명에 실패했습니다."
        DispatchQueue.main.async {
          result([
            "ok": false,
            "credentialId": credentialId,
            "platform": Self.approvalPlatform,
            "error": msg,
          ])
        }
        return
      }
      let enrollmentSignature = sigData.base64EncodedString()

      let baseResponse: [String: Any] = [
        "ok": true,
        "credentialId": credentialId,
        "platform": Self.approvalPlatform,
        "biometryAttested": true,
        "publicKeySpkiPem": pem,
        "enrollmentSignature": enrollmentSignature,
      ]

      #if canImport(DeviceCheck) && canImport(CryptoKit)
      if #available(iOS 14.0, *), DCAppAttestService.shared.isSupported {
        // Bind the Secure Enclave key and biometry-only policy into App Attest clientDataHash.
        let appAttestPayload = self.buildCanonicalAppAttestPayload(
          challenge: challenge,
          credentialId: credentialId,
          publicKeySpkiPem: pem,
          biometryCurrentSet: true,
          passcodeFallbackDisabled: true
        )
        let appAttestPayloadData = Data(appAttestPayload.utf8)
        var popErr: Unmanaged<CFError>?
        guard let popSigData = SecKeyCreateSignature(
          signingKey,
          .ecdsaSignatureMessageX962SHA256,
          appAttestPayloadData as CFData,
          &popErr
        ) as Data?, !popSigData.isEmpty else {
          DispatchQueue.main.async { result(baseResponse) }
          return
        }
        let popSignatureB64 = popSigData.base64EncodedString()
        let clientDataHash = Data(SHA256.hash(data: appAttestPayloadData))
        DCAppAttestService.shared.generateKey { keyId, genErr in
          guard genErr == nil, let keyId = keyId, !keyId.isEmpty else {
            DispatchQueue.main.async { result(baseResponse) }
            return
          }
          DCAppAttestService.shared.attestKey(keyId, clientDataHash: clientDataHash) { attestData, attestErr in
            var finalResponse = baseResponse
            if attestErr == nil, let attestData = attestData, !attestData.isEmpty {
              finalResponse["attestation"] = [
                "format": "apple-appattest",
                "keyId": keyId,
                "attestationObjectB64": attestData.base64EncodedString(),
                "clientDataHashB64": clientDataHash.base64EncodedString(),
                "biometryCurrentSet": true,
                "passcodeFallbackDisabled": true,
                "popSignatureB64": popSignatureB64,
              ]
            }
            DispatchQueue.main.async { result(finalResponse) }
          }
        }
        return
      }
      #endif

      DispatchQueue.main.async {
        result(baseResponse)
      }
    }
  }

  private func signApprovalChallenge(args: [String: Any]?, result: @escaping FlutterResult) {
    let credentialId = (args?["credentialId"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let payloadCanonical = (args?["payloadCanonical"] as? String) ?? ""
    guard isValidCredentialId(credentialId), !payloadCanonical.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
      result([
        "ok": false,
        "credentialId": credentialId,
        "platform": Self.approvalPlatform,
        "error": "credentialId and payloadCanonical are required",
      ])
      return
    }
    let rawReason = (args?["reason"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let reason = rawReason.isEmpty ? "워크플로 승인 요청에 하드웨어 생체 서명합니다." : rawReason

    DispatchQueue.global(qos: .userInitiated).async {
      let ctx = LAContext()
      ctx.localizedReason = reason
      ctx.localizedFallbackTitle = ""
      var bioErr: NSError?
      guard ctx.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &bioErr) else {
        let msg = bioErr?.localizedDescription ?? "이 기기에서 하드웨어 생체 인증을 사용할 수 없습니다."
        DispatchQueue.main.async {
          result([
            "ok": false,
            "credentialId": credentialId,
            "platform": Self.approvalPlatform,
            "error": msg,
          ])
        }
        return
      }

      let tagData = Data(credentialId.utf8)
      let query: [String: Any] = [
        kSecClass as String: kSecClassKey,
        kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
        kSecAttrKeyClass as String: kSecAttrKeyClassPrivate,
        kSecAttrTokenID as String: kSecAttrTokenIDSecureEnclave,
        kSecAttrApplicationTag as String: tagData,
        kSecReturnRef as String: true,
        kSecUseAuthenticationContext as String: ctx,
      ]

      var item: CFTypeRef?
      let status = SecItemCopyMatching(query as CFDictionary, &item)
      guard status == errSecSuccess,
            let ref = item,
            CFGetTypeID(ref) == SecKeyGetTypeID() else {
        let msg = status == errSecItemNotFound
          ? "등록된 Secure Enclave 승인 키를 찾을 수 없습니다."
          : "Secure Enclave 키 조회에 실패했습니다 (\(status))."
        DispatchQueue.main.async {
          result([
            "ok": false,
            "credentialId": credentialId,
            "platform": Self.approvalPlatform,
            "error": msg,
          ])
        }
        return
      }

      let privKey = unsafeBitCast(ref, to: SecKey.self)
      guard SecKeyIsAlgorithmSupported(privKey, .sign, .ecdsaSignatureMessageX962SHA256) else {
        DispatchQueue.main.async {
          result([
            "ok": false,
            "credentialId": credentialId,
            "platform": Self.approvalPlatform,
            "error": "ECDSA SHA-256 서명 알고리즘을 지원하지 않는 키입니다.",
          ])
        }
        return
      }

      let payloadData = Data(payloadCanonical.utf8)
      var signErr: Unmanaged<CFError>?
      guard let sigData = SecKeyCreateSignature(
        privKey,
        .ecdsaSignatureMessageX962SHA256,
        payloadData as CFData,
        &signErr
      ) as Data?, !sigData.isEmpty else {
        let msg = signErr?.takeRetainedValue().localizedDescription ?? "Secure Enclave 생체 서명에 실패했습니다."
        DispatchQueue.main.async {
          result([
            "ok": false,
            "credentialId": credentialId,
            "platform": Self.approvalPlatform,
            "error": msg,
          ])
        }
        return
      }

      let sigB64 = sigData.base64EncodedString()
      DispatchQueue.main.async {
        result([
          "ok": true,
          "credentialId": credentialId,
          "platform": Self.approvalPlatform,
          "signatureB64": sigB64,
        ])
      }
    }
  }

  private func revokeApprovalKey(args: [String: Any]?, result: @escaping FlutterResult) {
    let credentialId = (args?["credentialId"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    guard isValidCredentialId(credentialId) else {
      result(["ok": false, "error": "유효하지 않은 credentialId 형식입니다."])
      return
    }
    let tagData = Data(credentialId.utf8)
    let query: [String: Any] = [
      kSecClass as String: kSecClassKey,
      kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
      kSecAttrKeyClass as String: kSecAttrKeyClassPrivate,
      kSecAttrApplicationTag as String: tagData,
    ]
    let status = SecItemDelete(query as CFDictionary)
    let ok = (status == errSecSuccess || status == errSecItemNotFound)
    result([
      "ok": ok,
      "error": ok ? "" : "Keychain 승인 키 삭제에 실패했습니다 (\(status)).",
    ])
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
    case "enrollApprovalKey":
      enrollApprovalKey(args: call.arguments as? [String: Any], result: result)
    case "signApprovalChallenge":
      signApprovalChallenge(args: call.arguments as? [String: Any], result: result)
    case "revokeApprovalKey":
      revokeApprovalKey(args: call.arguments as? [String: Any], result: result)
    default:
      result(FlutterMethodNotImplemented)
    }
  }
}
