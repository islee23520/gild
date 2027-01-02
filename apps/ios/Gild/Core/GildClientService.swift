import Foundation

// UniFFI GildClient wraps Arc<GildClient> over a thread-safe ureq::Agent pool.
extension GildClient: @unchecked Sendable {}

protocol GildClientSessionProtocol: AnyObject, Sendable {
    func health() throws -> GildHealth
    func establishE2eeSession(
        clientSecretB64url: String,
        deviceId: String,
        hostCoreId: String,
        pinnedHostPubB64url: String
    ) throws -> String
    func isE2eeActive() -> Bool
    func clearE2eeSession()
    func fetchState() throws -> GildStateSnapshot
    func fetchChat(sessionId: String, limit: UInt32) throws -> [GildChatTurn]
    func sendMessage(sessionId: String, text: String) throws -> Bool
    func sendKeys(sessionId: String, keys: String) throws -> Bool
    func fetchDags() throws -> [GildDagRun]
}

extension GildClient: GildClientSessionProtocol {}

protocol GildClientServiceProtocol: Sendable {
    func makeClient(baseURL: String, bearerToken: String?) throws -> any GildClientSessionProtocol
    func groupSessionsBySpace(_ sessions: [GildSession]) -> [GildSpaceGroup]
    func generateE2eeKeypair() throws -> GildKeypair
    func parseDirectBotUri(_ uri: String) -> String?
}

enum GildClientServiceError: LocalizedError, Sendable {
    case storageUnavailable(String)

    var errorDescription: String? {
        switch self {
        case let .storageUnavailable(message):
            return message
        }
    }
}

struct LiveGildClientService: GildClientServiceProtocol {
    // Pure local helper instance; never performs network I/O.
    private static let localFallbackURL = "http://127.0.0.1:8787"

    static func defaultRegistryURL() throws -> URL {
        guard let appSupport = FileManager.default.urls(
            for: .applicationSupportDirectory,
            in: .userDomainMask
        ).first else {
            throw GildClientServiceError.storageUnavailable("Application Support 디렉터리를 찾을 수 없습니다.")
        }
        let directory = appSupport.appendingPathComponent("gild", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        return directory.appendingPathComponent("e2ee-registry.json", isDirectory: false)
    }

    func makeClient(baseURL: String, bearerToken: String?) throws -> any GildClientSessionProtocol {
        let normalizedToken = bearerToken?.trimmingCharacters(in: .whitespacesAndNewlines)
        let token = (normalizedToken?.isEmpty ?? true) ? nil : normalizedToken
        let registryURL = try Self.defaultRegistryURL()
        return try GildClient.newWithStorage(
            baseUrl: baseURL,
            bearerToken: token,
            registryPath: registryURL.path
        )
    }

    private func makeLocalClient() throws -> GildClient {
        try GildClient(baseUrl: Self.localFallbackURL, bearerToken: nil)
    }

    func groupSessionsBySpace(_ sessions: [GildSession]) -> [GildSpaceGroup] {
        guard let client = try? makeLocalClient() else {
            return []
        }
        return client.groupSessionsBySpace(sessions: sessions)
    }

    func generateE2eeKeypair() throws -> GildKeypair {
        try makeLocalClient().generateE2eeKeypair()
    }

    func parseDirectBotUri(_ uri: String) -> String? {
        guard let client = try? makeLocalClient() else {
            return nil
        }
        return client.parseDirectBotUri(uri: uri)
    }
}
