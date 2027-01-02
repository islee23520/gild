import Foundation
import LocalAuthentication
import Observation

enum BiometricAuthError: LocalizedError, Sendable {
    case unavailable(String)

    var errorDescription: String? {
        switch self {
        case let .unavailable(message):
            return message
        }
    }
}

private enum GildStoreError: LocalizedError, Sendable {
    case invalidServerURL(String)
    case incompleteHostE2eeMetadata
    case hostKeyMismatch(origin: String, coreId: String)
    case e2eeDowngradeRejected
    case e2eeSessionInactive
    case keychainWriteFailed(String)

    var errorDescription: String? {
        switch self {
        case let .invalidServerURL(message):
            return message
        case .incompleteHostE2eeMetadata:
            return "서버가 E2EE v2를 요구하지만 호스트 키 정보가 불완전합니다."
        case let .hostKeyMismatch(origin, coreId):
            return "호스트 공개키가 기존 신뢰 핀과 일치하지 않습니다 (\(origin), \(coreId)). 재페어링이 필요하면 기존 호스트 핀을 초기화해 주세요."
        case .e2eeDowngradeRejected:
            return "신뢰된 E2EE 호스트의 평문 다운그레이드가 차단되었습니다."
        case .e2eeSessionInactive:
            return "E2EE v2 세션이 활성화되지 않아 요청을 중단했습니다."
        case let .keychainWriteFailed(message):
            return message
        }
    }
}

protocol BiometricAuthenticating: Sendable {
    func authenticate(reason: String) async throws -> Bool
}

struct LocalBiometricAuthenticator: BiometricAuthenticating {
    func authenticate(reason: String) async throws -> Bool {
        let context = LAContext()
        var authError: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &authError) else {
            throw BiometricAuthError.unavailable(
                authError?.localizedDescription ?? "이 기기에서 Face ID/Touch ID를 사용할 수 없습니다."
            )
        }
        return try await context.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: reason)
    }
}

@Observable
@MainActor
final class GildAppStore {
    private enum DefaultsKey {
        static let serverURL = "gild.serverURL"
        static let deviceId = "gild.deviceId"
        static let hotlBiometricEnabled = "gild.hotlBiometricEnabled"
        static let e2eeSuite = "gild.e2ee.suite"
        static let e2eePublicKey = "gild.e2ee.publicKey"
        static let e2eeSafetyCode = "gild.e2ee.safetyCode"
    }

    static let directBotDefaultAddress = "dori://directbot"

    private let service: GildClientServiceProtocol
    private let defaults: UserDefaults
    private let secrets: SecretStoring
    private let biometrics: BiometricAuthenticating

    // Retained per connection generation so e2ee_required and negotiated E2EE keys persist across RPCs.
    private var activeClient: (
        generation: UInt64,
        baseURL: String,
        bearerToken: String?,
        client: any GildClientSessionProtocol
    )?
    private var readyConnectionGeneration: UInt64? = nil
    private var inFlightReadinessTask: (generation: UInt64, task: Task<Void, Error>)? = nil

    // Monotonic tokens drop stale async completions across server/session switches.
    private(set) var connectionGeneration: UInt64 = 0
    private(set) var sessionGeneration: UInt64 = 0
    private var chatRequestId: UInt64 = 0

    // Connection & security settings
    private(set) var serverURL: String
    private(set) var bearerToken: String
    private(set) var hotlBiometricEnabled: Bool
    var e2eeSummary: E2eeKeySummary?
    var lastBiometricStatus: String?

    // Live RPC state
    var health: GildHealth?
    var snapshot: GildStateSnapshot?
    var spaceGroups: [GildSpaceGroup] = []
    var sessions: [GildSession] = []
    var selectedSessionAddress: String?
    var chatTurns: [GildChatTurn] = []
    var dagRuns: [GildDagRun] = []

    // Inspector & Factory state: board is always default; node detail requires explicit tap.
    var inspectorTab: InspectorTab = .factory
    var factorySubTab: FactorySubTab = .board
    var selectedRunKey: String?
    var selectedNodeId: String?

    // Navigation, composer & terminal state
    var compactTab: CompactTab = .sessions
    var composerText: String = ""
    var terminalLogs: [TerminalLogEntry] = []

    // Loading & feedback
    var isRefreshing: Bool = false
    var isLoadingChat: Bool = false
    var isSending: Bool = false
    var errorMessage: String?
    var statusNotice: String?

    init(
        service: GildClientServiceProtocol = LiveGildClientService(),
        defaults: UserDefaults = .standard,
        secrets: SecretStoring = KeychainStore(),
        biometrics: BiometricAuthenticating = LocalBiometricAuthenticator()
    ) {
        self.service = service
        self.defaults = defaults
        self.secrets = secrets
        self.biometrics = biometrics
        let storedServerURL = defaults.string(forKey: DefaultsKey.serverURL) ?? ""
        self.serverURL = storedServerURL
        let expectedOrigin = Self.normalizedOrigin(for: storedServerURL)
        // Reject missing, malformed, legacy raw, or cross-origin Keychain records on startup.
        self.bearerToken = OriginBoundBearerCredential.decodeMatching(
            raw: secrets.read(key: GildSecretKey.bearerToken),
            expectedOrigin: expectedOrigin
        ) ?? ""
        self.hotlBiometricEnabled = defaults.bool(forKey: DefaultsKey.hotlBiometricEnabled)
        if let pub = defaults.string(forKey: DefaultsKey.e2eePublicKey), !pub.isEmpty {
            self.e2eeSummary = E2eeKeySummary(
                suite: defaults.string(forKey: DefaultsKey.e2eeSuite) ?? "gild-e2ee-v2",
                publicKeyB64url: pub,
                safetyCode: defaults.string(forKey: DefaultsKey.e2eeSafetyCode) ?? "",
                hasSecretKey: secrets.read(key: GildSecretKey.e2eeSecretKey) != nil
            )
        }
    }

    var isConfigured: Bool {
        !trimmedServerURL.isEmpty
    }

    var trimmedServerURL: String {
        serverURL.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var trimmedBearerToken: String? {
        let trimmed = bearerToken.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    var hasStoredBearerToken: Bool {
        trimmedBearerToken != nil
    }

    func serverOriginChanged(for candidateURL: String) -> Bool {
        let currentOrigin = Self.normalizedOrigin(for: serverURL)
        let nextOrigin = candidateURL.isEmpty ? nil : Self.normalizedOrigin(for: candidateURL)
        guard candidateURL.isEmpty || nextOrigin != nil else {
            return false
        }
        return currentOrigin != nextOrigin
    }

    private nonisolated static func parseIpv4Tail(_ part: String) -> (Int, Int)? {
        let octets = part.split(separator: ".", omittingEmptySubsequences: false)
        guard octets.count == 4 else { return nil }
        var nums = [Int](repeating: 0, count: 4)
        for i in 0..<4 {
            let s = octets[i]
            guard !s.isEmpty,
                  s.count <= 3,
                  s.unicodeScalars.allSatisfy({ $0.value >= 0x30 && $0.value <= 0x39 }) else {
                return nil
            }
            if s.count > 1 && s.first == "0" { return nil }
            guard let v = Int(s), (0...255).contains(v) else { return nil }
            nums[i] = v
        }
        return ((nums[0] << 8) | nums[1], (nums[2] << 8) | nums[3])
    }

    private nonisolated static func parseIpv6Half(_ half: String, allowIpv4Tail: Bool) -> [Int]? {
        if half.isEmpty { return [] }
        let tokens = half.split(separator: ":", omittingEmptySubsequences: false)
        var out: [Int] = []
        out.reserveCapacity(8)
        for (idx, tok) in tokens.enumerated() {
            guard !tok.isEmpty else { return nil }
            if allowIpv4Tail && idx == tokens.count - 1 && tok.contains(".") {
                guard let pair = parseIpv4Tail(String(tok)) else { return nil }
                out.append(pair.0)
                out.append(pair.1)
            } else {
                guard tok.count <= 4,
                      tok.unicodeScalars.allSatisfy({
                          ($0.value >= 0x30 && $0.value <= 0x39)
                              || ($0.value >= 0x61 && $0.value <= 0x66)
                              || ($0.value >= 0x41 && $0.value <= 0x46)
                      }),
                      let v = Int(tok, radix: 16) else {
                    return nil
                }
                out.append(v)
            }
        }
        return out
    }

    nonisolated static func canonicalizeIpv6Literal(_ literal: String) -> String? {
        guard !literal.isEmpty,
              !literal.contains("%"),
              !literal.unicodeScalars.contains(where: {
                  CharacterSet.whitespacesAndNewlines.contains($0) || CharacterSet.controlCharacters.contains($0)
              }) else {
            return nil
        }
        var groups = [Int](repeating: 0, count: 8)
        if let range = literal.range(of: "::", options: .literal) {
            if literal[range.upperBound...].range(of: "::", options: .literal) != nil {
                return nil
            }
            let leftStr = String(literal[..<range.lowerBound])
            let rightStr = String(literal[range.upperBound...])
            guard let left = parseIpv6Half(leftStr, allowIpv4Tail: false),
                  let right = parseIpv6Half(rightStr, allowIpv4Tail: true),
                  left.count + right.count < 8 else {
                return nil
            }
            for i in 0..<left.count { groups[i] = left[i] }
            let rightStart = 8 - right.count
            for i in 0..<right.count { groups[rightStart + i] = right[i] }
        } else {
            guard let all = parseIpv6Half(literal, allowIpv4Tail: true), all.count == 8 else {
                return nil
            }
            for i in 0..<8 { groups[i] = all[i] }
        }
        // RFC 5952 IPv4-mapped IPv6 (::ffff:a.b.c.d)
        if groups[0] == 0 && groups[1] == 0 && groups[2] == 0 && groups[3] == 0 && groups[4] == 0 && groups[5] == 0xffff {
            let a = (groups[6] >> 8) & 0xff
            let b = groups[6] & 0xff
            let c = (groups[7] >> 8) & 0xff
            let d = groups[7] & 0xff
            return "::ffff:\(a).\(b).\(c).\(d)"
        }
        var bestStart = -1
        var bestLen = 0
        var curStart = -1
        var curLen = 0
        for i in 0..<8 {
            if groups[i] == 0 {
                if curStart < 0 { curStart = i }
                curLen += 1
                if curLen > bestLen {
                    bestStart = curStart
                    bestLen = curLen
                }
            } else {
                curStart = -1
                curLen = 0
            }
        }
        if bestLen < 2 {
            bestStart = -1
            bestLen = 0
        }
        var out = ""
        var i = 0
        while i < 8 {
            if i == bestStart {
                out += "::"
                i += bestLen
                continue
            }
            if !out.isEmpty && !out.hasSuffix(":") {
                out += ":"
            }
            out += String(groups[i], radix: 16)
            i += 1
        }
        return out
    }

    private nonisolated static func validateNonIpv6Host(_ host: String) -> String? {
        guard !host.isEmpty, host.count <= 253 else { return nil }
        let labels = host.split(separator: ".", omittingEmptySubsequences: false)
        guard !labels.contains(where: { $0.isEmpty }), let last = labels.last else { return nil }
        let isAllDigits = last.unicodeScalars.allSatisfy({ $0.value >= 0x30 && $0.value <= 0x39 })
        let isHexPrefixed = last.hasPrefix("0x")
            && last.dropFirst(2).unicodeScalars.allSatisfy({
                ($0.value >= 0x30 && $0.value <= 0x39) || ($0.value >= 0x61 && $0.value <= 0x66)
            })
        if isAllDigits || isHexPrefixed {
            guard labels.count == 4 else { return nil }
            for label in labels {
                guard label.count <= 3,
                      label.unicodeScalars.allSatisfy({ $0.value >= 0x30 && $0.value <= 0x39 }) else {
                    return nil
                }
                if label.count > 1 && label.first == "0" { return nil }
                guard let v = Int(label), (0...255).contains(v) else { return nil }
            }
            return host
        }
        for label in labels {
            guard label.count <= 63,
                  label.first != "-",
                  label.last != "-",
                  label.unicodeScalars.allSatisfy({
                      ($0.value >= 0x61 && $0.value <= 0x7A)
                          || ($0.value >= 0x30 && $0.value <= 0x39)
                          || $0.value == 0x2D
                  }) else {
                return nil
            }
        }
        return host
    }

    nonisolated static func normalizedOrigin(for rawURL: String) -> String? {
        let scalars = rawURL.unicodeScalars
        guard !scalars.isEmpty,
              !scalars.contains(where: {
                  CharacterSet.whitespacesAndNewlines.contains($0) || CharacterSet.controlCharacters.contains($0)
              }),
              let schemeRange = rawURL.range(of: "://", options: .literal) else {
            return nil
        }
        let rawScheme = rawURL[..<schemeRange.lowerBound].lowercased()
        guard rawScheme == "http" || rawScheme == "https" else {
            return nil
        }
        let restScalars = rawURL[schemeRange.upperBound...].unicodeScalars
        let authEnd = restScalars.firstIndex(where: { $0 == "/" || $0 == "?" || $0 == "#" }) ?? restScalars.endIndex
        let authSlice = restScalars[..<authEnd]
        guard !authSlice.isEmpty,
              authSlice.allSatisfy({ $0.value >= 0x21 && $0.value <= 0x7E && $0 != "@" && $0 != "%" }) else {
            return nil
        }
        let rawAuthority = String(String.UnicodeScalarView(authSlice))
        var canonicalIPv6: String? = nil
        var rawNonIpv6Host: String? = nil
        let explicitPortStr: String?
        if rawAuthority.hasPrefix("[") {
            guard let closeIdx = rawAuthority.firstIndex(of: "]") else { return nil }
            let ipv6Literal = String(rawAuthority[rawAuthority.index(after: rawAuthority.startIndex)..<closeIdx])
            guard let canonical = canonicalizeIpv6Literal(ipv6Literal) else {
                return nil
            }
            canonicalIPv6 = canonical
            let after = rawAuthority[rawAuthority.index(after: closeIdx)...]
            if after.isEmpty {
                explicitPortStr = nil
            } else if after.hasPrefix(":") {
                explicitPortStr = String(after.dropFirst())
            } else {
                return nil
            }
        } else if let colonIdx = rawAuthority.firstIndex(of: ":") {
            let after = rawAuthority[rawAuthority.index(after: colonIdx)...]
            if after.contains(":") { return nil }
            rawNonIpv6Host = String(rawAuthority[..<colonIdx])
            explicitPortStr = String(after)
        } else {
            rawNonIpv6Host = rawAuthority
            explicitPortStr = nil
        }
        let parsedExplicitPort: Int?
        if let portStr = explicitPortStr {
            guard !portStr.isEmpty,
                  portStr.count <= 5,
                  portStr.allSatisfy({ $0 >= "0" && $0 <= "9" }),
                  let parsed = Int(portStr),
                  (1...65535).contains(parsed) else {
                return nil
            }
            parsedExplicitPort = parsed
        } else {
            parsedExplicitPort = nil
        }
        guard let components = URLComponents(string: rawURL),
              components.host != nil,
              components.user == nil,
              components.password == nil,
              let scheme = components.scheme?.lowercased(),
              scheme == rawScheme else {
            return nil
        }
        let defaultPort = (scheme == "https") ? 443 : 80
        let port = parsedExplicitPort ?? defaultPort
        if let compPort = components.port, compPort != port {
            return nil
        }
        let formattedHost: String
        if let canonicalIPv6 {
            formattedHost = "[\(canonicalIPv6)]"
        } else {
            guard let validatedHost = validateNonIpv6Host((rawNonIpv6Host ?? "").lowercased()) else {
                return nil
            }
            formattedHost = validatedHost
        }
        return "\(scheme)://\(formattedHost):\(port)"
    }

    var directBotSession: GildSession? {
        sessions.first(where: \.isDirectBot)
    }

    var selectedSession: GildSession? {
        guard let address = selectedSessionAddress else { return nil }
        if let match = sessions.first(where: { $0.address == address }) {
            return match
        }
        if address == Self.directBotDefaultAddress {
            return GildSession(
                address: Self.directBotDefaultAddress,
                machine: nil,
                name: "DirectBot",
                workspace: "DirectBot",
                tabLabel: "DirectBot",
                displayName: "DirectBot",
                sessionTitle: "DirectBot",
                title: "DirectBot",
                cwd: "",
                provider: "directbot",
                status: (health?.directBotDetected ?? false) ? "idle" : "pending",
                parent: nil,
                isAgent: true,
                isSubAgent: false,
                isDirectBot: true,
                isPinned: true,
                fgPid: 0,
                createdMs: 0
            )
        }
        return nil
    }

    var selectedRun: GildDagRun? {
        guard !dagRuns.isEmpty else { return nil }
        if let key = selectedRunKey, let match = dagRuns.first(where: { $0.id == key }) {
            return match
        }
        return dagRuns.first
    }

    var selectedNode: GildDagNode? {
        guard let nodeId = selectedNodeId, let run = selectedRun else { return nil }
        return run.nodes.first(where: { $0.id == nodeId })
    }

    var canSendMessage: Bool {
        isConfigured
            && selectedSessionAddress != nil
            && !composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !isSending
    }

    @discardableResult
    func saveSettings(
        serverURL newServerURL: String,
        bearerToken newBearerToken: String?,
        clearBearerToken: Bool = false
    ) -> Bool {
        let trimmedURL = newServerURL
        let trimmedToken: String? = {
            guard let raw = newBearerToken?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
                return nil
            }
            return raw
        }()

        let previousOrigin = Self.normalizedOrigin(for: serverURL)
        let nextOrigin: String?
        if trimmedURL.isEmpty {
            nextOrigin = nil
        } else {
            guard let origin = Self.normalizedOrigin(for: trimmedURL) else {
                errorMessage = "올바른 http:// 또는 https:// 서버 URL을 입력해 주세요."
                statusNotice = nil
                return false
            }
            nextOrigin = origin
        }
        let originChanged = previousOrigin != nextOrigin

        // Persist or clear Keychain atomically as an origin-bound record BEFORE committing URL.
        let resolvedToken: String
        do {
            if trimmedURL.isEmpty {
                try secrets.delete(key: GildSecretKey.bearerToken)
                resolvedToken = ""
            } else if let trimmedToken, let nextOrigin {
                let record = OriginBoundBearerCredential(origin: nextOrigin, token: trimmedToken)
                try secrets.save(try record.encodedJSON(), for: GildSecretKey.bearerToken)
                resolvedToken = trimmedToken
            } else if clearBearerToken || originChanged {
                try secrets.delete(key: GildSecretKey.bearerToken)
                resolvedToken = ""
            } else {
                resolvedToken = bearerToken
            }
        } catch {
            errorMessage = "Keychain에 Bearer 토큰을 저장하지 못해 설정 변경을 취소했습니다: \(error.localizedDescription)"
            statusNotice = nil
            return false
        }

        defaults.set(trimmedURL, forKey: DefaultsKey.serverURL)
        let urlChanged = trimmedServerURL != trimmedURL
        let tokenChanged = bearerToken != resolvedToken
        serverURL = trimmedURL
        bearerToken = resolvedToken

        if originChanged || urlChanged || tokenChanged {
            resetConnectionState()
        }
        errorMessage = nil
        statusNotice = trimmedURL.isEmpty ? "서버 연결 설정을 초기화했습니다." : "설정을 저장했습니다."
        return true
    }

    private func resetConnectionState() {
        connectionGeneration &+= 1
        sessionGeneration &+= 1
        chatRequestId &+= 1
        readyConnectionGeneration = nil
        inFlightReadinessTask?.task.cancel()
        inFlightReadinessTask = nil
        activeClient = nil
        health = nil
        snapshot = nil
        spaceGroups = []
        sessions = []
        dagRuns = []
        selectedRunKey = nil
        selectedNodeId = nil
        factorySubTab = .board
        selectedSessionAddress = nil
        chatTurns = []
        composerText = ""
        terminalLogs = []
        isRefreshing = false
        isLoadingChat = false
        isSending = false
    }

    func setHotlBiometricEnabled(_ enabled: Bool) async {
        if !enabled {
            guard hotlBiometricEnabled else {
                defaults.set(false, forKey: DefaultsKey.hotlBiometricEnabled)
                lastBiometricStatus = "생체 인증 HotL 보호를 껐습니다."
                return
            }
            let ok = await authenticateBiometric(reason: "Gild HotL 생체 인증을 끕니다.")
            guard ok else {
                errorMessage = lastBiometricStatus ?? "생체 인증에 실패하여 보호 설정을 유지합니다."
                return
            }
            hotlBiometricEnabled = false
            defaults.set(false, forKey: DefaultsKey.hotlBiometricEnabled)
            lastBiometricStatus = "생체 인증 HotL 보호를 껐습니다."
            errorMessage = nil
            return
        }
        guard !hotlBiometricEnabled else { return }
        let ok = await authenticateBiometric(reason: "Gild HotL 생체 인증을 활성화합니다.")
        if ok {
            hotlBiometricEnabled = true
            defaults.set(true, forKey: DefaultsKey.hotlBiometricEnabled)
            errorMessage = nil
        } else {
            hotlBiometricEnabled = false
            defaults.set(false, forKey: DefaultsKey.hotlBiometricEnabled)
            errorMessage = lastBiometricStatus ?? "생체 인증에 실패했습니다."
        }
    }

    func authenticateBiometric(reason: String) async -> Bool {
        do {
            let success = try await biometrics.authenticate(reason: reason)
            lastBiometricStatus = success ? "생체 인증이 완료되었습니다." : "생체 인증이 취소되었습니다."
            return success
        } catch let error as BiometricAuthError {
            lastBiometricStatus = error.errorDescription
            return false
        } catch {
            lastBiometricStatus = "생체 인증 실패: \(error.localizedDescription)"
            return false
        }
    }

    private func clientForCurrentConnection() throws -> any GildClientSessionProtocol {
        let baseURL = serverURL
        let token = trimmedBearerToken
        let connGen = connectionGeneration
        if let existing = activeClient,
           existing.generation == connGen,
           existing.baseURL == baseURL,
           existing.bearerToken == token {
            return existing.client
        }
        let created = try service.makeClient(baseURL: baseURL, bearerToken: token)
        activeClient = (generation: connGen, baseURL: baseURL, bearerToken: token, client: created)
        return created
    }

    private func persistentDeviceId() -> String {
        if let existing = defaults.string(forKey: DefaultsKey.deviceId)?
            .trimmingCharacters(in: .whitespacesAndNewlines),
           !existing.isEmpty {
            return existing
        }
        let generated = "ios-\(UUID().uuidString.lowercased())"
        defaults.set(generated, forKey: DefaultsKey.deviceId)
        return generated
    }

    @discardableResult
    private func createAndPersistE2eeKeypair() throws -> GildKeypair {
        let keypair = try service.generateE2eeKeypair()
        // Write secret key to Keychain before persisting public metadata to defaults.
        do {
            try secrets.save(keypair.secretKeyB64url, for: GildSecretKey.e2eeSecretKey)
        } catch {
            throw GildStoreError.keychainWriteFailed(
                "E2EE 비밀키를 Keychain에 저장하지 못했습니다: \(error.localizedDescription)"
            )
        }
        defaults.set(keypair.suite, forKey: DefaultsKey.e2eeSuite)
        defaults.set(keypair.publicKeyB64url, forKey: DefaultsKey.e2eePublicKey)
        defaults.set(keypair.safetyCode, forKey: DefaultsKey.e2eeSafetyCode)
        e2eeSummary = E2eeKeySummary(
            suite: keypair.suite,
            publicKeyB64url: keypair.publicKeyB64url,
            safetyCode: keypair.safetyCode,
            hasSecretKey: true
        )
        return keypair
    }

    private func ensureE2eeIdentitySecret() throws -> String {
        if let existing = secrets.read(key: GildSecretKey.e2eeSecretKey)?
            .trimmingCharacters(in: .whitespacesAndNewlines),
           !existing.isEmpty {
            return existing
        }
        return try createAndPersistE2eeKeypair().secretKeyB64url
    }

    func generateE2eeKeypair() {
        do {
            _ = try createAndPersistE2eeKeypair()
            statusNotice = "새 E2EE v2 키페어를 생성했습니다."
            errorMessage = nil
        } catch {
            errorMessage = GildErrorFormatter.describe(error)
            statusNotice = nil
        }
    }

    func revealE2eeSecretKeyIfAuthorized() async -> String? {
        let authorized = await authenticateBiometric(reason: "E2EE 비밀키를 확인합니다.")
        guard authorized else {
            errorMessage = lastBiometricStatus ?? "생체 인증에 실패하여 비밀키를 표시하지 않았습니다."
            return nil
        }
        errorMessage = nil
        return secrets.read(key: GildSecretKey.e2eeSecretKey)
    }

    func handleIncomingURL(_ url: URL) {
        let raw = url.absoluteString
        if let _ = service.parseDirectBotUri(raw) {
            selectDirectBot()
            compactTab = .chat
            return
        }
        if url.scheme?.lowercased() == "gild" {
            if let host = url.host?.lowercased(), host == "directbot" {
                selectDirectBot()
                compactTab = .chat
            } else if hostMatches(url, "settings") {
                compactTab = .settings
            }
        }
    }

    private func hostMatches(_ url: URL, _ target: String) -> Bool {
        url.host?.lowercased() == target
    }

    @discardableResult
    func clearPinnedHostKey(origin: String, coreId: String) -> Bool {
        guard let canonicalOrigin = Self.normalizedOrigin(for: origin),
              PinnedHostKeyStore.isValidCoreId(coreId) else {
            errorMessage = "호스트 핀을 초기화할 origin 또는 coreId가 올바르지 않습니다."
            statusNotice = nil
            return false
        }
        do {
            var pins = try PinnedHostKeyStore.decode(raw: secrets.readStrict(key: GildSecretKey.pinnedHostKeys))
            let pinKey = PinnedHostKeyStore.pinKey(origin: canonicalOrigin, coreId: coreId)
            if pins.removeValue(forKey: pinKey) != nil {
                if pins.isEmpty {
                    try secrets.delete(key: GildSecretKey.pinnedHostKeys)
                } else {
                    try secrets.save(try PinnedHostKeyStore.encode(pins), for: GildSecretKey.pinnedHostKeys)
                }
            }
            let currentOrigin = Self.normalizedOrigin(for: serverURL)
            let currentCoreId = health?.coreId
            if currentOrigin == canonicalOrigin && (currentCoreId == nil || currentCoreId == coreId) {
                resetConnectionState()
            }
            errorMessage = nil
            statusNotice = "호스트 신뢰 핀을 초기화했습니다. 다음 연결에서 다시 검증합니다."
            return true
        } catch {
            if let active = activeClient?.client, active.isE2eeActive() {
                active.clearE2eeSession()
            }
            connectionGeneration &+= 1
            sessionGeneration &+= 1
            activeClient = nil
            readyConnectionGeneration = nil
            inFlightReadinessTask?.task.cancel()
            inFlightReadinessTask = nil
            isRefreshing = false
            isLoadingChat = false
            isSending = false
            errorMessage = "호스트 신뢰 핀을 초기화하지 못했습니다: \(error.localizedDescription)"
            statusNotice = nil
            return false
        }
    }

    private func ensureConnectionReady() async throws -> (any GildClientSessionProtocol, UInt64) {
        try Task.checkCancellation()
        let expectedGeneration = connectionGeneration
        if readyConnectionGeneration == expectedGeneration {
            return (try clientForCurrentConnection(), expectedGeneration)
        }

        let sharedTask: Task<Void, Error>
        if let existing = inFlightReadinessTask, existing.generation == expectedGeneration {
            sharedTask = existing.task
        } else {
            let task = Task<Void, Error> { [weak self] in
                guard let self else { throw CancellationError() }
                try await self.prepareConnection(for: expectedGeneration)
            }
            inFlightReadinessTask = (generation: expectedGeneration, task: task)
            sharedTask = task
        }

        try await sharedTask.value
        guard !Task.isCancelled,
              connectionGeneration == expectedGeneration,
              readyConnectionGeneration == expectedGeneration else {
            throw CancellationError()
        }
        return (try clientForCurrentConnection(), expectedGeneration)
    }

    private func prepareConnection(for expectedGeneration: UInt64) async throws {
        defer {
            if inFlightReadinessTask?.generation == expectedGeneration {
                inFlightReadinessTask = nil
            }
        }
        try Task.checkCancellation()
        guard connectionGeneration == expectedGeneration else {
            throw CancellationError()
        }
        let baseURL = serverURL
        guard let canonicalOrigin = Self.normalizedOrigin(for: baseURL) else {
            throw GildStoreError.invalidServerURL("올바른 http:// 또는 https:// 서버 URL을 입력해 주세요.")
        }

        let client = try clientForCurrentConnection()
        let fetchedHealth = try await Task.detached(priority: .userInitiated) {
            try client.health()
        }.value
        try Task.checkCancellation()
        guard connectionGeneration == expectedGeneration else {
            throw CancellationError()
        }

        let rawPins: String?
        let pins: [String: String]
        do {
            rawPins = try secrets.readStrict(key: GildSecretKey.pinnedHostKeys)
            pins = try PinnedHostKeyStore.decode(raw: rawPins)
        } catch {
            if client.isE2eeActive() {
                client.clearE2eeSession()
            }
            if connectionGeneration == expectedGeneration {
                activeClient = nil
            }
            throw error
        }

        let originPrefix = "\(canonicalOrigin)|"
        let hasPinForOrigin = pins.keys.contains(where: { $0.unicodeScalars.starts(with: originPrefix.unicodeScalars) })
        if hasPinForOrigin && !fetchedHealth.requireE2ee {
            if client.isE2eeActive() {
                client.clearE2eeSession()
            }
            if connectionGeneration == expectedGeneration {
                activeClient = nil
            }
            throw GildStoreError.e2eeDowngradeRejected
        }

        if fetchedHealth.requireE2ee {
            let hostCoreId = fetchedHealth.coreId
            let advertisedHostPub = fetchedHealth.e2eePubKey.trimmingCharacters(in: .whitespacesAndNewlines)
            guard PinnedHostKeyStore.isValidCoreId(hostCoreId), !advertisedHostPub.isEmpty else {
                throw GildStoreError.incompleteHostE2eeMetadata
            }

            let pinKey = PinnedHostKeyStore.pinKey(origin: canonicalOrigin, coreId: hostCoreId)
            let existingPin = pins[pinKey]
            if let existingPin, existingPin != advertisedHostPub {
                if client.isE2eeActive() {
                    client.clearE2eeSession()
                }
                if connectionGeneration == expectedGeneration {
                    activeClient = nil
                }
                throw GildStoreError.hostKeyMismatch(origin: canonicalOrigin, coreId: hostCoreId)
            }

            if !client.isE2eeActive() {
                let trustedHostPub = existingPin ?? advertisedHostPub
                let clientSecret = try ensureE2eeIdentitySecret()
                let deviceId = persistentDeviceId()
                _ = try await Task.detached(priority: .userInitiated) {
                    try client.establishE2eeSession(
                        clientSecretB64url: clientSecret,
                        deviceId: deviceId,
                        hostCoreId: hostCoreId,
                        pinnedHostPubB64url: trustedHostPub
                    )
                }.value
                if Task.isCancelled || connectionGeneration != expectedGeneration {
                    if existingPin == nil {
                        client.clearE2eeSession()
                        if connectionGeneration == expectedGeneration {
                            activeClient = nil
                        }
                    }
                    throw CancellationError()
                }
                guard client.isE2eeActive() else {
                    throw GildStoreError.e2eeSessionInactive
                }

                if existingPin == nil {
                    // Re-read strictly after handshake so unrelated pins stay intact and concurrent mismatches fail closed.
                    var updatedPins: [String: String]
                    do {
                        let latestRawPins = try secrets.readStrict(key: GildSecretKey.pinnedHostKeys)
                        updatedPins = try PinnedHostKeyStore.decode(raw: latestRawPins)
                    } catch {
                        client.clearE2eeSession()
                        if connectionGeneration == expectedGeneration {
                            activeClient = nil
                        }
                        throw error
                    }
                    if let concurrentPin = updatedPins[pinKey], concurrentPin != advertisedHostPub {
                        client.clearE2eeSession()
                        if connectionGeneration == expectedGeneration {
                            activeClient = nil
                        }
                        throw GildStoreError.hostKeyMismatch(origin: canonicalOrigin, coreId: hostCoreId)
                    }
                    updatedPins[pinKey] = advertisedHostPub
                    do {
                        try secrets.save(try PinnedHostKeyStore.encode(updatedPins), for: GildSecretKey.pinnedHostKeys)
                    } catch {
                        client.clearE2eeSession()
                        if connectionGeneration == expectedGeneration {
                            activeClient = nil
                        }
                        throw GildStoreError.keychainWriteFailed(
                            "호스트 신뢰 핀을 Keychain에 저장하지 못했습니다: \(error.localizedDescription)"
                        )
                    }
                }
            } else if existingPin == nil {
                // Never persist an unconfirmed TOFU pin for an already-active E2EE client.
                client.clearE2eeSession()
                if connectionGeneration == expectedGeneration {
                    activeClient = nil
                }
                throw GildStoreError.hostKeyMismatch(origin: canonicalOrigin, coreId: hostCoreId)
            }
        }

        try Task.checkCancellation()
        guard connectionGeneration == expectedGeneration else {
            throw CancellationError()
        }
        health = fetchedHealth
        readyConnectionGeneration = expectedGeneration
    }

    func refreshAll() async {
        guard isConfigured else {
            errorMessage = "설정 탭에서 Gild 서버 URL을 입력해 주세요."
            return
        }
        let clientService = service
        let connGen = connectionGeneration
        isRefreshing = true
        errorMessage = nil
        defer {
            if connectionGeneration == connGen {
                isRefreshing = false
            }
        }

        do {
            let (client, readyGen) = try await ensureConnectionReady()
            guard !Task.isCancelled, connectionGeneration == connGen, readyGen == connGen else { return }

            let fetchedState = try await Task.detached(priority: .userInitiated) {
                try client.fetchState()
            }.value
            guard !Task.isCancelled, connectionGeneration == connGen else { return }

            let fetchedDags: [GildDagRun]
            do {
                fetchedDags = try await Task.detached(priority: .userInitiated) {
                    try client.fetchDags()
                }.value
            } catch {
                if error is CancellationError {
                    throw error
                }
                if case GildClientError.E2eeRequired = error {
                    throw error
                }
                guard !Task.isCancelled, connectionGeneration == connGen else {
                    throw CancellationError()
                }
                fetchedDags = []
            }
            guard !Task.isCancelled, connectionGeneration == connGen else { return }

            let grouped = await Task.detached(priority: .userInitiated) {
                clientService.groupSessionsBySpace(fetchedState.sessions)
            }.value
            guard !Task.isCancelled, connectionGeneration == connGen else { return }

            snapshot = fetchedState
            sessions = fetchedState.sessions
            spaceGroups = grouped.isEmpty ? fetchedState.spaces : grouped
            applyDagRuns(fetchedDags)

            if let current = selectedSessionAddress,
               !sessions.contains(where: { $0.address == current }) && current != Self.directBotDefaultAddress {
                sessionGeneration &+= 1
                chatRequestId &+= 1
                selectedSessionAddress = nil
                chatTurns = []
                isLoadingChat = false
                isSending = false
            }
            if selectedSessionAddress == nil, let first = sessions.first {
                sessionGeneration &+= 1
                chatRequestId &+= 1
                selectedSessionAddress = first.address
                chatTurns = []
            }
            if let activeAddress = selectedSessionAddress {
                await loadChat(for: activeAddress)
            }
        } catch {
            guard connectionGeneration == connGen else { return }
            if error is CancellationError { return }
            if case GildClientError.E2eeRequired = error, readyConnectionGeneration == connGen {
                readyConnectionGeneration = nil
            }
            errorMessage = GildErrorFormatter.describe(error)
        }
    }

    func selectSession(_ address: String) {
        activateSession(address)
    }

    func selectDirectBot() {
        let target = directBotSession?.address ?? Self.directBotDefaultAddress
        activateSession(target)
    }

    private func activateSession(_ address: String) {
        if selectedSessionAddress != address {
            sessionGeneration &+= 1
            chatRequestId &+= 1
            selectedSessionAddress = address
            chatTurns = []
            isLoadingChat = false
            isSending = false
            errorMessage = nil
        }
        compactTab = .chat
        guard isConfigured else { return }
        let connGen = connectionGeneration
        let sessGen = sessionGeneration
        Task {
            guard self.connectionGeneration == connGen,
                  self.sessionGeneration == sessGen,
                  self.selectedSessionAddress == address else { return }
            await self.loadChat(for: address)
        }
    }

    func loadChat(for sessionId: String, limit: UInt32 = 80) async {
        guard isConfigured, selectedSessionAddress == sessionId else { return }
        let connGen = connectionGeneration
        let sessGen = sessionGeneration
        chatRequestId &+= 1
        let reqId = chatRequestId
        isLoadingChat = true
        defer {
            if connectionGeneration == connGen && sessionGeneration == sessGen && chatRequestId == reqId {
                isLoadingChat = false
            }
        }
        do {
            let (client, readyGen) = try await ensureConnectionReady()
            guard connectionGeneration == connGen,
                  readyGen == connGen,
                  sessionGeneration == sessGen,
                  chatRequestId == reqId,
                  selectedSessionAddress == sessionId else { return }
            let turns = try await Task.detached(priority: .userInitiated) {
                try client.fetchChat(sessionId: sessionId, limit: limit)
            }.value
            guard connectionGeneration == connGen,
                  sessionGeneration == sessGen,
                  chatRequestId == reqId,
                  selectedSessionAddress == sessionId else { return }
            chatTurns = turns
        } catch {
            guard connectionGeneration == connGen,
                  sessionGeneration == sessGen,
                  chatRequestId == reqId,
                  selectedSessionAddress == sessionId else { return }
            if error is CancellationError { return }
            if case GildClientError.E2eeRequired = error, readyConnectionGeneration == connGen {
                readyConnectionGeneration = nil
            }
            errorMessage = GildErrorFormatter.describe(error)
        }
    }

    func sendCurrentMessage() async {
        let text = composerText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, let sessionId = selectedSessionAddress, isConfigured else { return }
        let connGen = connectionGeneration
        let sessGen = sessionGeneration
        isSending = true
        errorMessage = nil
        defer {
            if connectionGeneration == connGen && sessionGeneration == sessGen {
                isSending = false
            }
        }

        do {
            let (client, readyGen) = try await ensureConnectionReady()
            guard connectionGeneration == connGen,
                  readyGen == connGen,
                  sessionGeneration == sessGen,
                  selectedSessionAddress == sessionId else { return }
            let ok = try await Task.detached(priority: .userInitiated) {
                try client.sendMessage(sessionId: sessionId, text: text)
            }.value
            guard connectionGeneration == connGen,
                  sessionGeneration == sessGen,
                  selectedSessionAddress == sessionId else { return }
            if ok {
                composerText = ""
                statusNotice = "전송 완료"
                await loadChat(for: sessionId)
            } else {
                errorMessage = "메시지 전송이 거부되었습니다."
            }
        } catch {
            guard connectionGeneration == connGen,
                  sessionGeneration == sessGen,
                  selectedSessionAddress == sessionId else { return }
            if error is CancellationError { return }
            if case GildClientError.E2eeRequired = error, readyConnectionGeneration == connGen {
                readyConnectionGeneration = nil
            }
            errorMessage = GildErrorFormatter.describe(error)
        }
    }

    func sendQuickKey(_ quickKey: TerminalQuickKey) async {
        guard let sessionId = selectedSessionAddress, isConfigured else {
            errorMessage = "먼저 세션을 선택하고 서버 URL을 설정해 주세요."
            return
        }
        await sendRawKey(quickKey.wireKey, displayLabel: quickKey.label, sessionId: sessionId)
    }

    func sendRawKey(_ key: String, displayLabel: String? = nil, sessionId: String? = nil) async {
        guard let targetSession = sessionId ?? selectedSessionAddress, isConfigured else { return }
        let trimmedKey = key.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedKey.isEmpty else { return }
        let label = displayLabel ?? trimmedKey
        let connGen = connectionGeneration
        let sessGen = sessionGeneration

        do {
            let (client, readyGen) = try await ensureConnectionReady()
            guard connectionGeneration == connGen,
                  readyGen == connGen,
                  sessionGeneration == sessGen,
                  selectedSessionAddress == targetSession else { return }
            let ok = try await Task.detached(priority: .userInitiated) {
                try client.sendKeys(sessionId: targetSession, keys: trimmedKey)
            }.value
            guard connectionGeneration == connGen,
                  sessionGeneration == sessGen,
                  selectedSessionAddress == targetSession else { return }
            terminalLogs.append(
                TerminalLogEntry(
                    tag: ok ? "KEY" : "ERR",
                    message: ok ? "\(label) → \(targetSession)" : "\(label) 전송 거부됨",
                    isError: !ok
                )
            )
            if !ok {
                errorMessage = "\(label) 키 전송이 거부되었습니다."
            }
        } catch {
            guard connectionGeneration == connGen,
                  sessionGeneration == sessGen,
                  selectedSessionAddress == targetSession else { return }
            if error is CancellationError { return }
            if case GildClientError.E2eeRequired = error, readyConnectionGeneration == connGen {
                readyConnectionGeneration = nil
            }
            let msg = GildErrorFormatter.describe(error)
            terminalLogs.append(TerminalLogEntry(tag: "ERR", message: "\(label): \(msg)", isError: true))
            errorMessage = msg
        }
    }

    func applyDagRuns(_ runs: [GildDagRun]) {
        dagRuns = runs
        guard let currentKey = selectedRunKey else {
            selectedRunKey = runs.first?.id
            selectedNodeId = nil
            factorySubTab = .board
            return
        }
        guard let matchedRun = runs.first(where: { $0.id == currentKey }) else {
            selectedRunKey = runs.first?.id
            selectedNodeId = nil
            factorySubTab = .board
            return
        }
        if let nodeId = selectedNodeId, !matchedRun.nodes.contains(where: { $0.id == nodeId }) {
            selectedNodeId = nil
            factorySubTab = .board
        }
    }

    func selectRun(_ runKey: String) {
        guard selectedRunKey != runKey else { return }
        selectedRunKey = runKey
        selectedNodeId = nil
        factorySubTab = .board
    }

    func selectNode(_ nodeId: String) {
        guard let run = selectedRun, run.nodes.contains(where: { $0.id == nodeId }) else {
            return
        }
        selectedNodeId = nodeId
        factorySubTab = .node
    }

    func clearNodeSelection() {
        selectedNodeId = nil
        factorySubTab = .board
    }

    func dismissAlerts() {
        errorMessage = nil
        statusNotice = nil
    }
}
